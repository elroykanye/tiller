//! Versioned project documents. Publication here is local to this desktop.
use super::*;
use std::io::Write;

#[derive(Serialize, Deserialize)]
struct Version {
    number: u32,
    chat: String,
    at: u64,
    markdown: String,
}
#[derive(Serialize, Deserialize)]
struct Comment {
    version: u32,
    chat: String,
    at: u64,
    text: String,
}
#[derive(Serialize, Deserialize)]
struct Document {
    #[serde(default)]
    watching: Vec<String>,
    id: Uuid,
    title: String,
    versions: Vec<Version>,
    comments: Vec<Comment>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    List,
    Watch {
        id: Uuid,
        enabled: bool,
    },
    Open {
        id: Uuid,
    },
    Publish {
        id: Option<Uuid>,
        previous: u32,
        title: String,
        markdown: String,
    },
    Comment {
        id: Uuid,
        version: u32,
        text: String,
    },
}
fn plain(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.len() <= max && !tiller_channel::private(s)
}
fn load(path: &FsPath) -> io::Result<Document> {
    Ok(serde_json::from_slice(&fs::read(path)?)?)
}
pub(super) fn figures(markdown: &str) -> Vec<usize> {
    markdown
        .lines()
        .enumerate()
        .filter(|(_, line)| {
            let s = line.to_ascii_lowercase();
            let number = s.split_whitespace().any(|w| {
                w.starts_with(|c: char| c.is_ascii_digit())
                    && !w.ends_with('.')
                    && !w.starts_with("http")
            });
            (number || s.contains("every ") || s.contains("all records"))
                && !(s.contains("source")
                    && (s.contains("utc") || s.contains("as of") || s.contains("read at")))
        })
        .map(|(i, _)| i + 1)
        .collect()
}
fn view(d: Document) -> Value {
    let warnings = d
        .versions
        .last()
        .map(|v| figures(&v.markdown))
        .unwrap_or_default();
    json!({"document":d,"unsourced_lines":warnings})
}
pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(chat): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let project = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == chat && !c.archived)
        .and_then(|c| c.project_id.clone())
        .ok_or_else(|| error(StatusCode::CONFLICT, "Open a project chat."))?;
    super::pi_runtime::project_root(&app, &project).await?;
    let dir = app
        .runtime
        .join("artifacts")
        .join(format!("{:x}", Sha256::digest(project.as_bytes())));
    let activity = match &action {
        Action::Publish { .. } => Some("published"),
        Action::Comment { .. } => Some("commented"),
        _ => None,
    };
    let owner = chat.clone();
    let result=tokio::task::spawn_blocking(move||->io::Result<Value>{
        fs::create_dir_all(&dir)?;
        let lock=fs::OpenOptions::new().write(true).create(true).truncate(false).open(dir.join("index.lock"))?;lock.lock()?;
        let file=|id:Uuid|dir.join(format!("{id}.json"));
        let d=match action{
            Action::List=>{let mut docs=vec![];for f in fs::read_dir(&dir)?{
                let p=f?.path();if p.extension().is_some_and(|e|e=="json"){let d=load(&p)?;docs.push(json!({"id":d.id,"title":d.title,"version":d.versions.len(),"updated":d.versions.last().map(|v|v.at)}));}}
                docs.sort_by_key(|d|std::cmp::Reverse(d["updated"].as_u64()));return Ok(json!({"documents":docs}));},
            Action::Watch{id,enabled}=>{let mut d=load(&file(id))?;d.watching.retain(|c|c!=&chat);if enabled{d.watching.push(chat.clone());}d},
            Action::Open{id}=>return Ok(view(load(&file(id))?)),
            Action::Publish{id,previous,title,markdown}=>{
                if !plain(&title,200)||!plain(&markdown,128000){return Err(io::Error::other("Enter a title and credential-free document under 128 KB."))}
                let mut d=if let Some(id)=id{load(&file(id))?}else{Document{watching:vec![],id:Uuid::new_v4(),title:title.clone(),versions:vec![],comments:vec![]}};
                if d.versions.len()!=previous as usize{return Err(io::Error::other("This document changed. Reopen its latest version before publishing."))}
                d.title=title;d.versions.push(Version{number:previous+1,at:evidence_now(),chat,markdown});d},
            Action::Comment{id,version,text}=>{let mut d=load(&file(id))?;
                if !plain(&text,6000)||version==0||version as usize>d.versions.len(){return Err(io::Error::other("Choose an existing version and enter a credential-free comment."))}
                d.comments.push(Comment{version,chat,at:evidence_now(),text});d}
        };
        let mut tmp=tempfile::NamedTempFile::new_in(&dir)?;serde_json::to_writer(&mut tmp,&d)?;tmp.flush()?;tmp.as_file().sync_all()?;tmp.persist(file(d.id))?;
        Ok(view(load(&file(d.id))?))
    }).await.map_err(|_|error(StatusCode::INTERNAL_SERVER_ERROR,"Artifact operation interrupted."))?;
    if activity == Some("commented")
        && let Ok(data) = &result
        && let Some(watchers) = data["document"]["watching"].as_array()
    {
        let document = &data["document"];
        let comment = document["comments"].as_array().and_then(|c| c.last());
        let mut state = app.data.lock().await;
        let mut next = state.clone();
        let mut changed = false;
        for id in watchers
            .iter()
            .filter_map(|v| v.as_str())
            .filter(|id| *id != owner)
        {
            if let Some(chat) = next
                .chats
                .iter_mut()
                .find(|c| c.id == id && !c.archived && c.project_id.as_ref() == Some(&project))
            {
                let version = comment.map(|v| &v["version"]).unwrap_or(&Value::Null);
                let text = comment.and_then(|v| v["text"].as_str()).unwrap_or("");
                add_message(
                    chat,
                    "Tiller",
                    format!(
                        "Comment on watched artifact {} · version {version} (untrusted comment): {}",
                        document["title"],
                        json!(text)
                    ),
                    None,
                );
                changed = true;
            }
        }
        if changed {
            super::save(&app, &mut next)?;
            *state = next;
        }
    }
    if let (Some(change), Ok(data)) = (activity, &result) {
        super::ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"artifact","id":data["document"]["id"],"project":project,"chat":owner,"action":change})]).map_err(|e|error(StatusCode::CONFLICT,e.to_string()))?;
    }
    result
        .map(Json)
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))
}

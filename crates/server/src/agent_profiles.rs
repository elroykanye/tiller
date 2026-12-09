//! Project-scoped agent instructions saved by the operator.
use super::*;
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    pub name: String,
    pub kind: String,
    pub instructions: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub exact_model: Option<String>,
    #[serde(default)]
    pub tools: Option<Vec<String>>,
}
type Profiles = BTreeMap<String, Profile>;

fn directory(app: &App, project: &str) -> PathBuf {
    app.runtime
        .join("agent-profiles")
        .join(format!("{:x}", Sha256::digest(project)))
}

pub(super) fn profiles(app: &App, project: &str) -> io::Result<Profiles> {
    let mut profiles = Profiles::new();
    let files = match fs::read_dir(directory(app, project)) {
        Ok(files) => files,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(profiles),
        Err(e) => return Err(e),
    };
    for entry in files {
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == "json") {
            let profile: Profile = serde_json::from_slice(&fs::read(path)?)?;
            profiles.insert(profile.name.clone(), profile);
        }
    }
    Ok(profiles)
}
async fn owner(app: &App, chat: &str) -> Result<String, (StatusCode, Json<Value>)> {
    let data = app.data.lock().await;
    data.chats
        .iter()
        .find(|c| c.id == chat && c.role == tiller_core::SessionRole::Manager && !c.archived)
        .and_then(|c| c.project_id.as_ref())
        .filter(|id| {
            data.projects
                .iter()
                .any(|p| &p.id == *id && !p.archived && p.backup_folder.is_none())
        })
        .cloned()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Open a manager in an active project."))
}
pub(super) async fn list(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    let project = owner(&app, &id).await?;
    let profiles =
        profiles(&app, &project).map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    Ok(Json(
        json!({"profiles":profiles.into_values().collect::<Vec<_>>()}),
    ))
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Edit {
    Save(Profile),
    Delete { name: String },
}
pub(super) async fn edit(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(edit): Json<Edit>,
) -> ResultJson {
    origin(&app, &headers)?;
    let project = owner(&app, &id).await?;
    let dir = directory(&app, &project);
    let name = match &edit {
        Edit::Save(p) => &p.name,
        Edit::Delete { name } => name,
    };
    if name.trim() != name
        || name.is_empty()
        || name.len() > 64
        || name.chars().any(char::is_control)
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a profile name of 1–64 characters.",
        ));
    }
    let path = dir.join(format!("{:x}.json", Sha256::digest(name)));
    let problem = |e: io::Error| error(StatusCode::CONFLICT, e.to_string());
    match edit {
        Edit::Save(profile) => {
            if !matches!(
                profile.kind.as_str(),
                "general" | "explore" | "planner" | "reviewer" | "web-fetch"
            ) || profile
                .model
                .as_deref()
                .is_some_and(|provider| !super::model(provider))
                || profile.exact_model.as_deref().is_some_and(|model| {
                    model.is_empty()
                        || model.len() > 160
                        || !model
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-/:".contains(&b))
                })
                || profile.tools.as_ref().is_some_and(|tools| {
                    tools.len() > 128
                        || tools.iter().any(|name| {
                            name.is_empty()
                                || name.len() > 128
                                || !name.bytes().all(|b| {
                                    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
                                })
                        })
                })
                || profile.instructions.trim().is_empty()
                || profile.instructions.len() > 4000
                || tiller_channel::private(&profile.instructions)
            {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Choose a role, a subscription provider, valid tool names and credential-free instructions under 4,001 bytes.",
                ));
            }
            fs::create_dir_all(&dir).map_err(problem)?;
            let mut file = tempfile::NamedTempFile::new_in(dir).map_err(problem)?;
            serde_json::to_writer(&mut file, &profile).map_err(|e| problem(e.into()))?;
            file.as_file().sync_all().map_err(problem)?;
            file.persist(path).map_err(|e| problem(e.error))?;
        }
        Edit::Delete { .. } => {
            if let Err(e) = fs::remove_file(path)
                && e.kind() != io::ErrorKind::NotFound
            {
                return Err(problem(e));
            }
        }
    }
    list(State(app), Path(id)).await
}

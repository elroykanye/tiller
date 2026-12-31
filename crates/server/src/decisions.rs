use super::*;
use std::io::Write;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Question {
    header: String,
    question: String,
    options: Vec<String>,
    #[serde(default)]
    multiple: bool,
    preview: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Answer {
    selected: Vec<usize>,
    other: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Decision {
    id: Uuid,
    chat: String,
    entry: Option<String>,
    created: u64,
    questions: Vec<Question>,
    answered: Option<u64>,
    answers: Option<Vec<Answer>>,
    delivered: bool,
}
fn clean(s: &str, limit: usize) -> bool {
    !s.trim().is_empty() && s.len() <= limit && !tiller_channel::private(s)
}
fn load_queue(app: &App) -> io::Result<Vec<Decision>> {
    match fs::read(app.runtime.join("decisions.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e),
    }
}
pub(super) fn project_records(app: &App, chats: &HashSet<String>) -> io::Result<Vec<Value>> {
    load_queue(app)?
        .into_iter()
        .filter(|decision| chats.contains(&decision.chat))
        .map(serde_json::to_value)
        .collect::<Result<Vec<_>, _>>()
        .map_err(io::Error::other)
}
pub(super) fn pending_for_ledger(
    app: &App,
    chats: &BTreeMap<String, String>,
) -> io::Result<Vec<Value>> {
    Ok(load_queue(app)?.into_iter().filter(|d| d.answered.is_none() && chats.contains_key(&d.chat)).map(|d| json!({"chat":d.chat,"title":chats[&d.chat],"at":d.created,"question":d.questions.first().map(|q|&q.header)})).collect())
}
fn store_queue(app: &App, all: &[Decision]) -> io::Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(&app.runtime)?;
    serde_json::to_writer(&mut f, all)?;
    f.flush()?;
    f.as_file().sync_all()?;
    f.persist(app.runtime.join("decisions.json"))?;
    Ok(())
}
fn storage(e: io::Error) -> (StatusCode, Json<Value>) {
    error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}
pub(super) async fn ask(app: &App, chat: &str, questions: Vec<Question>) -> Result<Value, String> {
    ask_at(app, chat, None, questions).await
}
pub(super) async fn ask_at(
    app: &App,
    chat: &str,
    entry: Option<&str>,
    questions: Vec<Question>,
) -> Result<Value, String> {
    if !app.private_connector_host {
        return Err("Decisions require the desktop host.".into());
    }
    if !(1..=4).contains(&questions.len())
        || questions.iter().any(|q| {
            !clean(&q.header, 60)
                || !clean(&q.question, 1200)
                || !(2..=4).contains(&q.options.len())
                || q.options.iter().any(|s| !clean(s, 300))
                || q.preview.as_ref().is_some_and(|s| !clean(s, 6000))
        })
    {
        return Err(
            "Provide 1–4 questions with a header, 2–4 options and the recommendation first.".into(),
        );
    }
    let _guard = app.decision_update.lock().await;
    let mut all = load_queue(app).map_err(|e| e.to_string())?;
    if let Some(d) = all.iter().find(|d| d.chat == chat && d.answered.is_none()) {
        return Ok(json!({"status":"pending","decision_id":d.id}));
    }
    let id = Uuid::new_v4();
    let project = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == chat)
        .and_then(|c| c.project_id.clone());
    all.push(Decision {
        id,
        chat: chat.into(),
        entry: entry.map(str::to_owned),
        created: evidence_now(),
        questions,
        answered: None,
        answers: None,
        delivered: false,
    });
    store_queue(app, &all).map_err(|e| e.to_string())?;
    super::operations::alert(app, "A chat is waiting for your decision.");
    super::ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"decision","id":id,"action":"requested","chat":chat,"project":project})]).map_err(|e|e.to_string())?;
    Ok(
        json!({"status":"pending","decision_id":id,"message":"Your chat will receive the human answer. End this turn."}),
    )
}
pub(super) async fn list(State(app): State<Arc<App>>) -> ResultJson {
    let all = load_queue(&app).map_err(storage)?;
    Ok(Json(json!({"decisions":all})))
}
#[derive(Deserialize)]
pub(super) struct Reply {
    id: Uuid,
    answers: Vec<Answer>,
}
pub(super) async fn answer(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(reply): Json<Reply>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.decision_update.lock().await;
    let mut all = load_queue(&app).map_err(storage)?;
    let d = all
        .iter_mut()
        .find(|d| d.id == reply.id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Decision not found."))?;
    if d.answered.is_some() {
        return Err(error(
            StatusCode::CONFLICT,
            "This decision was already answered.",
        ));
    }
    if reply.answers.len() != d.questions.len()
        || reply.answers.iter().zip(&d.questions).any(|(a, q)| {
            let count = a.selected.len() + usize::from(a.other.is_some());
            count == 0
                || !q.multiple && count > 1
                || a.selected.iter().any(|i| *i >= q.options.len())
                || a.selected.iter().collect::<HashSet<_>>().len() != a.selected.len()
                || a.other.as_ref().is_some_and(|s| !clean(s, 2000))
        })
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Answer each question with a valid option or Other.",
        ));
    }
    d.answered = Some(evidence_now());
    d.answers = Some(reply.answers);
    let chat = d.chat.clone();
    let project = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == chat)
        .and_then(|c| c.project_id.clone());
    store_queue(&app, &all).map_err(storage)?;
    super::ledger::append(
        &app.runtime,
        &[json!({"at":evidence_now(),"entity":"decision","id":reply.id,"action":"answered","chat":chat,"project":project})],
    )
    .map_err(storage)?;
    Ok(Json(json!({"saved":true})))
}
pub(super) async fn deliver(app: &Arc<App>) {
    let Ok(queue) = load_queue(app) else { return };
    for d in queue
        .into_iter()
        .filter(|d| d.answers.is_some() && !d.delivered)
    {
        let answers = d
            .questions
            .iter()
            .zip(d.answers.as_ref().unwrap())
            .map(|(q, a)| {
                let mut values: Vec<_> = a
                    .selected
                    .iter()
                    .filter_map(|i| q.options.get(*i))
                    .collect();
                values.extend(a.other.as_ref());
                json!({"question":q.question,"answer":values})
            })
            .collect::<Vec<_>>();
        let text = format!(
            "The user answered decision {}: {}. Continue within the existing task permissions.",
            d.id,
            json!(answers)
        );
        if text.len() > 8000 {
            // Keep the complete record in the queue and fit the turn's input limit.
            let concise = format!(
                "User decision {} was answered. {}",
                d.id,
                text.chars().take(1750).collect::<String>()
            );
            if !notify(app, &d, concise).await {
                continue;
            }
        } else if !notify(app, &d, text).await {
            continue;
        }
        let _guard = app.decision_update.lock().await;
        if let Ok(mut all) = load_queue(app)
            && let Some(record) = all.iter_mut().find(|r| r.id == d.id)
        {
            record.delivered = true;
            let _ = store_queue(app, &all);
        }
        drop(_guard);
        if app.engine.native_registry().get(&d.chat).is_ok() {
            super::native_sessions::wake_addressed(app, &d.chat).await;
        }
    }
}
async fn notify(app: &Arc<App>, d: &Decision, text: String) -> bool {
    deliver_message(
        app.clone(),
        d.chat.clone(),
        Input {
            text,
            chat_model: "GPT".into(),
            run_model: "GPT".into(),
            auto: false,
            manual: false,
            mode: None,
            review_model: None,
            references: vec![],
            request_id: Some(format!("decision:{}", d.id)),
            resume_live_input: false,
            delivery: None,
            context_version: None,
            recovery_run_id: None,
        },
        true,
    )
    .await
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiller_providers::PiRuntime;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    async fn answered_decision_wakes_its_unattended_native_session() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let chat = new_chat(session.id.clone(), Some("p".into()));
        let project_record: Project = serde_json::from_value(
            json!({"id":"p","name":"fixture","root":project.path(),"check":""}),
        )
        .unwrap();
        store(
            &runtime.path().join("state.json"),
            &Workbench {
                chats: vec![chat],
                projects: vec![project_record],
                ..Workbench::default()
            },
        )
        .unwrap();
        let fake_pi = runtime.path().join("record-pi.sh");
        fs::write(
            &fake_pi,
            super::super::fake_model_and_wake_script("decision-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        let id = Uuid::new_v4();
        let decision = Decision {
            id,
            chat: session.id.clone(),
            entry: None,
            created: 1,
            questions: vec![Question {
                header: "Choose".into(),
                question: "Proceed?".into(),
                options: vec!["Yes".into(), "No".into()],
                multiple: false,
                preview: None,
            }],
            answered: Some(2),
            answers: Some(vec![Answer {
                selected: vec![0],
                other: None,
            }]),
            delivered: false,
        };
        store_queue(&runner.app, &[decision]).unwrap();
        deliver(&runner.app).await;
        assert!(load_queue(&runner.app).unwrap()[0].delivered);
        assert!(
            registry
                .directory(&session.id)
                .unwrap()
                .join("mail")
                .join(tiller_native_sessions::mail_filename::envelope(format!(
                    "decision:{id}"
                )))
                .is_file()
        );
        let started = project.path().join("decision-started");
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the answered decision should wake the session");
        assert_eq!(fs::read_to_string(started).unwrap(), "headless");
    }
}

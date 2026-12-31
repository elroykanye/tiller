use super::{
    App, Chat, ProjectReference, ResultJson, chat_run_context, error, origin, read_chat_references,
    runs_on, save,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{path::PathBuf, sync::Arc};
use tiller_providers::ToolAccess;
use uuid::Uuid;

pub(super) struct Resolved {
    pub cwd: PathBuf,
    pub access: ToolAccess,
    pub text: String,
    pub project: Option<String>,
    pub sources: [u8; 32],
}

pub(super) fn sources<'a>(
    data: &'a tiller_core::Workbench,
    chat_id: &str,
) -> (
    Option<&'a tiller_core::Project>,
    Option<&'a tiller_core::Run>,
) {
    let project = data
        .chats
        .iter()
        .find(|chat| chat.id == chat_id)
        .and_then(|chat| chat.project_id.as_deref())
        .and_then(|id| {
            data.projects
                .iter()
                .find(|project| project.id == id && !project.archived)
        });
    let latest = data.runs.iter().rev().find(|run| run.chat_id == chat_id);
    (project, latest)
}

pub(super) fn source_stamp(
    project: Option<&tiller_core::Project>,
    run: Option<&tiller_core::Run>,
) -> [u8; 32] {
    let binding = json!({
        "project": project.map(|project| (&project.id, &project.root)),
        "version_board": super::reservation_context(project),
        "run": run.map(|run| json!({
            "id":run.id, "mode":run.mode, "status":run.status, "goal":run.goal,
            "checks":run.checks.lines().next(), "review":run.model_review, "fixture_output":!run.after.is_empty(),
            "delivery_files":run.delivery_files.keys().collect::<Vec<_>>(), "verified":run.verified_files,
        })),
    });
    Sha256::digest(binding.to_string().as_bytes()).into()
}

impl Resolved {
    pub(super) fn check_sources(
        &self,
        data: &tiller_core::Workbench,
        id: &str,
    ) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
        let (project, run) = sources(data, id);
        if self.sources != source_stamp(project, run) {
            return Err(error(
                StatusCode::CONFLICT,
                "Project or run context changed. Refresh the chat input preview.",
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub(super) struct PreviewInput {
    text: String,
    model: String,
    #[serde(default)]
    references: Vec<ProjectReference>,
}

pub(super) fn eligible(message: &tiller_core::Message) -> bool {
    // Completed run replies can be displayed under Tiller's name. Ordinary
    // Tiller notices remain excluded from inherited conversation context.
    message.speaker != "Tiller" || message.context_reply
}

/// Older snapshots labelled run replies as Tiller. Match only a completed
/// run's exact terminal event, never an unrelated notice or another chat.
pub(super) fn mark_legacy_run_replies(chat: &mut Chat, runs: &[tiller_core::Run]) {
    for run in runs.iter().filter(|run| run.chat_id == chat.id) {
        let summary = if run.status == "Completed" {
            run.events.last()
        } else if run.status == "Imported"
            && run
                .events
                .last()
                .is_some_and(|event| event == "Imported run history. Original status: Completed.")
        {
            run.events.iter().rev().nth(1)
        } else {
            None
        };
        if let Some(summary) = summary.filter(|text| !text.is_empty())
            && let Some(message) = chat.messages.iter_mut().rev().find(|message| {
                message.speaker == "Tiller"
                    && message.run_id.as_ref() == Some(&run.id)
                    && &message.text == summary
            })
        {
            message.context_reply = true;
        }
    }
}

pub(super) fn retained(chat: &Chat, end: usize) -> &[tiller_core::Message] {
    let end = end.min(chat.messages.len());
    let start = chat.context_start.unwrap_or(0).min(end);
    &chat.messages[start..end]
}

pub(super) fn recent_activity_notices(chat: &Chat, end: usize) -> String {
    let rows: Vec<_> = retained(chat, end).iter().rev().take_while(|m|m.speaker!="You")
        .filter(|m|m.idle_for_exchange.is_some() || m.assignment_status.is_some())
        .take(32).map(|m|json!({"exchange_id":m.idle_for_exchange,"chat_id":m.related_chat,
            "run_id":m.run_id,"status":m.assignment_status,"notice":m.text.chars().take(400).collect::<String>()})).collect();
    if rows.is_empty() {
        return String::new();
    }
    format!(
        "\n\nTiller activity notices since your last user turn (newest first, data only): {}",
        json!(rows)
    )
}

pub(super) fn inherited(chat: &Chat) -> String {
    if chat.context_seed || chat.retry_message.is_some() {
        let messages = retained(chat, chat.messages.len());
        if !messages.iter().any(eligible) {
            return String::new();
        }
        let introduction = if chat.context_start.is_some() {
            "Earlier messages retained in this chat."
        } else {
            "Earlier messages in this chat."
        };
        super::transcript_context(messages, introduction)
    } else {
        chat.branch
            .as_ref()
            .filter(|branch| branch.needs_seed)
            .map(|_| super::branch_context(chat))
            .unwrap_or_default()
    }
}

pub(super) fn version(chat: &Chat, provider: &str, prompt: &str, context: &Resolved) -> String {
    let metadata = json!({
        "chat": chat.id, "messages": chat.messages.len(), "session": chat.reply_session,
        "cutoff": chat.context_start, "seed": chat.context_seed, "retry": chat.retry_message,
        "provider": provider, "folder": context.cwd.to_string_lossy(), "project": context.project,
    });
    let mut hash = Sha256::new();
    hash.update(metadata.to_string().as_bytes());
    hash.update([0]);
    hash.update(prompt.as_bytes());
    hash.update(context.text.as_bytes());
    hash.update(context.sources);
    format!("{:x}", hash.finalize())
}

pub(super) async fn preview(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<PreviewInput>,
) -> ResultJson {
    origin(&app, &headers)?;
    let text = input.text.trim();
    if text.is_empty() || text.len() > 8000 {
        return Err(error(StatusCode::BAD_REQUEST, "Enter a message."));
    }
    let context = chat_run_context(&app, &id).await;
    let data = app.data.lock().await;
    let index = data
        .chats
        .iter()
        .position(|chat| chat.id == id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Chat not found."))?;
    let mut chat_copy = data.chats[index].clone();
    mark_legacy_run_replies(&mut chat_copy, &data.runs);
    let chat = &chat_copy;
    if !runs_on(chat, &input.model) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Select a model for this chat.",
        ));
    }
    if chat.busy || chat.archived {
        return Err(error(
            StatusCode::CONFLICT,
            "Open an idle chat to preview its next input.",
        ));
    }
    context.check_sources(&data, &id)?;
    let references = read_chat_references(&app, &data, index, &input.references)?.text;
    let native = app.engine.native_registry().get(&id).is_ok();
    let (inherited, notices) = if native && !chat.context_seed {
        (String::new(), String::new())
    } else {
        (
            inherited(chat),
            recent_activity_notices(chat, chat.messages.len()),
        )
    };
    let prompt = format!("{text}{references}{inherited}{notices}");
    let fresh = chat.context_seed
        || chat.retry_message.is_some()
        || chat.branch.as_ref().is_some_and(|branch| branch.needs_seed);
    Ok(Json(json!({
        "version": version(chat, &input.model, &prompt, &context),
        "text": if native {prompt}else{prompt + &context.text},
        "native":native,
        "fresh": fresh,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TrimInput {
    keep: usize,
}

pub(super) async fn trim(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<TrimInput>,
) -> ResultJson {
    origin(&app, &headers)?;
    if app.engine.native_registry().get(&id).is_ok() {
        return Err(error(
            StatusCode::CONFLICT,
            "Use Compact now on this Pi session, or create a new chat for fresh history.",
        ));
    }
    if input.keep > 16 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Keep up to 16 recent chat messages.",
        ));
    }
    let _jobs = app.chat_jobs.lock().await;
    let mut data = app.data.lock().await;
    let index = data
        .chats
        .iter()
        .position(|chat| chat.id == id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Chat not found."))?;
    let chat = &mut data.chats[index];
    if chat.busy || chat.archived {
        return Err(error(
            StatusCode::CONFLICT,
            "Open an idle chat before changing its context.",
        ));
    }
    let saved = chat.clone();
    let start = chat.context_start.unwrap_or(0).min(chat.messages.len());
    let eligible = chat.messages[start..]
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, message)| self::eligible(message));
    let kept: Vec<_> = eligible.take(input.keep).collect();
    let floor = kept
        .last()
        .map_or(chat.messages.len(), |(index, _)| start + index);
    let count = kept.len();
    chat.context_start = Some(floor);
    chat.context_seed = true;
    chat.reply_session = Some(Uuid::new_v4().to_string());
    chat.retry_message = None;
    if let Some(branch) = &mut chat.branch {
        branch.needs_seed = false;
    }
    if let Err(problem) = save(&app, &mut data) {
        data.chats[index] = saved;
        return Err(problem);
    }
    Ok(Json(json!({"kept":count})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Input, MessageAction, ReplyAction, Runner, Workbench, add_message, message_action,
        new_chat, reply_action, send, store,
    };

    const ORIGIN: &str = "http://127.0.0.1:8790";
    const CHAT: &str = "preview-test";

    fn headers() -> HeaderMap {
        HeaderMap::from_iter([(
            axum::http::header::ORIGIN,
            axum::http::HeaderValue::from_static(ORIGIN),
        )])
    }

    fn setup() -> (tempfile::TempDir, Runner) {
        let temp = tempfile::tempdir().unwrap();
        let mut chat = new_chat(CHAT.into(), None);
        chat.reply_session = Some("original-session".into());
        add_message(&mut chat, "You", "hidden historical marker", None);
        add_message(&mut chat, "GPT", "recent retained marker", None);
        add_message(&mut chat, "Tiller", "operational event", None);
        store(
            &temp.path().join("state.json"),
            &Workbench {
                chats: vec![chat],
                ..Workbench::default()
            },
        )
        .unwrap();
        let runner = Runner::open(temp.path(), ORIGIN.into()).unwrap();
        (temp, runner)
    }

    async fn assemble(runner: &Runner) -> serde_json::Value {
        let Json(result) = preview(
            State(runner.app.clone()),
            Path(CHAT.into()),
            headers(),
            Json(PreviewInput {
                text: "  next draft  ".into(),
                model: "GPT".into(),
                references: vec![],
            }),
        )
        .await
        .unwrap();
        result
    }

    #[tokio::test]
    async fn a_chat_on_another_provider_can_preview_save_and_retry_its_replies() {
        let (_temp, runner) = setup();
        {
            let mut data = runner.app.data.lock().await;
            let chat = &mut data.chats[0];
            chat.model = "openrouter".into();
            chat.model_id = Some("vendor/large".into());
            chat.messages[1].speaker = "openrouter".into();
            chat.retry_message = Some(0);
        }
        let ask = |model: &str| {
            preview(
                State(runner.app.clone()),
                Path(CHAT.into()),
                headers(),
                Json(PreviewInput {
                    text: "next".into(),
                    model: model.into(),
                    references: vec![],
                }),
            )
        };
        // Nothing can be previewed on a provider whose model was never chosen.
        assert_eq!(ask("groq").await.unwrap_err().0, StatusCode::BAD_REQUEST);
        let Json(shown) = ask("openrouter").await.expect("its own provider previews");
        assert!(
            shown["text"]
                .as_str()
                .unwrap()
                .contains("recent retained marker")
        );
        let _ = message_action(
            State(runner.app.clone()),
            Path((CHAT.into(), 1)),
            headers(),
            Json(MessageAction::Save { saved: true }),
        )
        .await
        .expect("a reply from any provider can be saved");
        let retry = |model: &str| {
            reply_action(
                State(runner.app.clone()),
                Path(CHAT.into()),
                headers(),
                Json(ReplyAction::Retry {
                    model: model.into(),
                    expected_retry_identity: None,
                    stop_nonce: None,
                    escalation: None,
                }),
            )
        };
        // A provider without its own model id would run the wrong model, so it is refused.
        for other in ["groq", "GPT"] {
            assert!(retry(other).await.is_err(), "{other}");
        }
        assert_eq!(runner.app.data.lock().await.chats[0].model, "openrouter");
        let _ = retry("openrouter").await.expect("its own provider retries");
    }

    #[tokio::test]
    async fn trims_history_and_rejects_the_stale_prompt_without_adding_a_message() {
        let (_temp, runner) = setup();
        let prior = assemble(&runner).await;
        let Json(trimmed) = trim(
            State(runner.app.clone()),
            Path(CHAT.into()),
            headers(),
            Json(TrimInput { keep: 1 }),
        )
        .await
        .unwrap();
        assert_eq!(trimmed["kept"], 1);
        let current = assemble(&runner).await;
        assert_eq!(current["fresh"], true);
        assert_ne!(current["version"], prior["version"]);
        let preview = current["text"].as_str().unwrap();
        assert!(preview.starts_with("next draft"));
        assert!(preview.contains("recent retained marker"));
        assert!(!preview.contains("hidden historical marker"));
        assert!(!preview.contains("operational event"));
        let error = send(
            State(runner.app.clone()),
            Path(CHAT.into()),
            headers(),
            Json(Input {
                text: "next draft".into(),
                chat_model: "GPT".into(),
                run_model: "GPT".into(),
                auto: false,
                manual: false,
                references: vec![],
                request_id: None,
                resume_live_input: false,
                mode: None,
                review_model: None,
                delivery: None,
                context_version: Some(prior["version"].as_str().unwrap().into()),
                recovery_run_id: None,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(error.0, StatusCode::CONFLICT);
        let data = runner.app.data.lock().await;
        let chat = &data.chats[0];
        assert_eq!(chat.messages.len(), 3);
        assert_ne!(chat.reply_session.as_deref(), Some("original-session"));
        assert_eq!(retained(chat, 3)[0].text, "recent retained marker");
        drop(data);
        let Json(branch) = message_action(
            State(runner.app.clone()),
            Path((CHAT.into(), 1)),
            headers(),
            Json(MessageAction::Branch),
        )
        .await
        .unwrap();
        let branch: Chat = serde_json::from_value(branch["chat"].clone()).unwrap();
        assert_eq!(branch.messages.len(), 2);
        let branch_seed = inherited(&branch);
        assert!(branch_seed.contains("recent retained marker"));
        assert!(!branch_seed.contains("hidden historical marker"));
        let Json(_) = trim(
            State(runner.app.clone()),
            Path(CHAT.into()),
            headers(),
            Json(TrimInput { keep: 0 }),
        )
        .await
        .unwrap();
        assert_eq!(assemble(&runner).await["text"], "next draft");
    }

    #[test]
    fn restored_run_reply_is_inherited_without_status_notices_or_cross_chat_matches() {
        let mut chat: Chat = serde_json::from_value(json!({
            "id":"chat-a", "title":"restored", "model":"Claude", "busy":false, "context_seed":true,
            "messages":[
                {"speaker":"You","text":"original request"},
                {"speaker":"Tiller","text":"Queued a run on Claude.","run_id":"run-a"},
                {"speaker":"Tiller","text":"previous assistant reply","run_id":"run-a"},
                {"speaker":"Tiller","text":"unrelated notice","run_id":"run-b"}
            ]
        }))
        .unwrap();
        let mut run = tiller_core::Run {
            id: "run-a".into(),
            chat_id: "chat-a".into(),
            status: "Imported".into(),
            events: vec![
                "previous assistant reply".into(),
                "Imported run history. Original status: Completed.".into(),
            ],
            ..Default::default()
        };
        mark_legacy_run_replies(&mut chat, &[run.clone()]);
        let context = inherited(&chat);
        assert!(context.contains("original request"));
        assert!(context.contains("previous assistant reply"));
        assert!(!context.contains("Queued a run"));
        assert!(!context.contains("unrelated notice"));
        chat.messages[2].context_reply = false;
        run.status = "Completed".into();
        run.events = vec!["previous assistant reply".into()];
        mark_legacy_run_replies(&mut chat, &[run.clone()]);
        assert!(inherited(&chat).contains("previous assistant reply"));
        chat.messages[2].context_reply = false;
        run.events = vec!["a different terminal event".into()];
        mark_legacy_run_replies(&mut chat, &[run.clone()]);
        assert!(!inherited(&chat).contains("previous assistant reply"));
        run.events = vec!["previous assistant reply".into()];
        run.status = "Blocked".into();
        mark_legacy_run_replies(&mut chat, &[run.clone()]);
        assert!(!inherited(&chat).contains("previous assistant reply"));
        run.status = "Completed".into();
        run.chat_id = "other-chat".into();
        mark_legacy_run_replies(&mut chat, &[run]);
        assert!(!inherited(&chat).contains("previous assistant reply"));
    }

    #[tokio::test]
    async fn prepared_native_session_keeps_unconsumed_import_context() {
        let (temp, runner) = setup();
        let id = Uuid::new_v4().to_string();
        runner
            .app
            .engine
            .native_registry()
            .ensure_session(&id, temp.path())
            .unwrap();
        {
            let mut data = runner.app.data.lock().await;
            data.chats[0].id = id.clone();
            data.chats[0].reply_session = None;
            data.chats[0].context_seed = true;
        }
        let Json(result) = preview(
            State(runner.app.clone()),
            Path(id),
            headers(),
            Json(PreviewInput {
                text: "next".into(),
                model: "GPT".into(),
                references: vec![],
            }),
        )
        .await
        .unwrap();
        assert_eq!(result["native"], true);
        assert!(
            result["text"]
                .as_str()
                .unwrap()
                .contains("recent retained marker")
        );
        assert!(
            !result["text"]
                .as_str()
                .unwrap()
                .contains("operational event")
        );
    }

    #[tokio::test]
    async fn restored_session_preparation_persists_seed_and_binds_the_exact_project() {
        let (temp, runner) = setup();
        let project_dir = tempfile::tempdir().unwrap();
        let id = Uuid::new_v4().to_string();
        let project: tiller_core::Project = serde_json::from_value(json!({
            "id":"project-a", "name":"Project", "root":project_dir.path(), "check":""
        }))
        .unwrap();
        {
            let mut data = runner.app.data.lock().await;
            data.chats[0].id = id.clone();
            data.chats[0].reply_session = None;
            data.chats[0].context_seed = false;
            super::super::prepare_restored_project_session(&runner.app, &mut data, 0, &project)
                .unwrap();
            super::super::prepare_restored_project_session(&runner.app, &mut data, 0, &project)
                .unwrap();
        }
        let saved = tiller_core::load(&temp.path().join("state.json")).unwrap();
        assert!(saved.chats[0].context_seed);
        let registry = runner.app.engine.native_registry();
        assert_eq!(
            registry.get(&id).unwrap().cwd,
            project_dir.path().canonicalize().unwrap()
        );
        assert_eq!(
            std::fs::read_to_string(registry.directory(&id).unwrap().join("project-id")).unwrap(),
            "project-a"
        );
        let other_dir = tempfile::tempdir().unwrap();
        let mut other = project.clone();
        other.root = other_dir.path().to_string_lossy().into_owned();
        let mut data = runner.app.data.lock().await;
        assert!(
            super::super::prepare_restored_project_session(&runner.app, &mut data, 0, &other)
                .is_err()
        );
        assert!(data.chats[0].context_seed);
    }

    #[tokio::test]
    async fn imported_unknown_work_requires_an_exact_explicit_decision_without_replay() {
        let (_temp, runner) = setup();
        let id = Uuid::new_v4().to_string();
        {
            let mut data = runner.app.data.lock().await;
            data.chats[0].id = id.clone();
            data.chats[0].reply_session = None;
            data.chats[0].imported_interruption = Some("choice-a".into());
            save(&runner.app, &mut data).unwrap();
        }
        let input: Input = serde_json::from_value(json!({"text":"continue", "chat_model":"GPT", "run_model":"GPT", "auto":false, "manual":false})).unwrap();
        let problem = send(
            State(runner.app.clone()),
            Path(id.clone()),
            headers(),
            Json(input),
        )
        .await
        .unwrap_err();
        assert_eq!(problem.0, StatusCode::CONFLICT);
        let decision = |expected: &str| ReplyAction::AcknowledgeImportedInterruption {
            expected_id: expected.into(),
        };
        assert_eq!(
            reply_action(
                State(runner.app.clone()),
                Path(id.clone()),
                headers(),
                Json(decision("stale"))
            )
            .await
            .unwrap_err()
            .0,
            StatusCode::CONFLICT
        );
        for _ in 0..2 {
            let Json(result) = reply_action(
                State(runner.app.clone()),
                Path(id.clone()),
                headers(),
                Json(decision("choice-a")),
            )
            .await
            .unwrap();
            assert_eq!(result["accepted"], true);
        }
        let data = runner.app.data.lock().await;
        assert!(data.chats[0].imported_interruption.is_none());
        assert_eq!(
            data.chats[0]
                .messages
                .iter()
                .filter(|message| message.text.contains("previous request was not replayed"))
                .count(),
            1
        );
    }

    #[tokio::test]
    async fn source_stamp_detects_a_run_changing_after_resolution() {
        let (_temp, runner) = setup();
        let context = chat_run_context(&runner.app, CHAT).await;
        let mut data = runner.app.data.lock().await;
        data.runs.push(tiller_core::Run {
            chat_id: CHAT.into(),
            status: "Queued".into(),
            ..tiller_core::Run::default()
        });
        assert!(context.check_sources(&data, CHAT).is_err());
    }
}

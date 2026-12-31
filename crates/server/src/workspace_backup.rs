use super::{App, ResultJson, error, origin, save};
use axum::{
    Json,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, sync::Arc};
use tiller_core::{Workbench, workspace_backup};
use uuid::Uuid;

pub(super) struct Pending {
    token: Uuid,
    workspace: Option<Workbench>,
    completed: Option<usize>,
}

/// Describe the portable v1 envelope, independently of the desktop UI.
pub(super) async fn coverage() -> Json<serde_json::Value> {
    Json(json!({
        "format": "tiller-workspace", "version": 1,
        "included": [
            "Portable project records and their original paths",
            "Chat messages and run history, including saved patches and recorded checks",
            "Recorded summary model usage when available"
        ],
        "excluded": [
            "project files and additional filesystem grants",
            "Pi native session histories, leases and session mail",
            "study and research notebooks, cards, claims and citations",
            "schedules, watchers, background tasks and their output",
            "MCP servers, connector configuration, grants and account credentials",
            "team boards, decisions, activity ledger, hooks and workspace settings",
            "image attachments, terminal sessions and shell history",
            "executable verification commands, routing settings and live request captures",
            "resumable queue state and live runtime links"
        ],
        "maximumBytes": workspace_backup::MAX_BACKUP_BYTES
    }))
}

pub(super) async fn export(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, Json<serde_json::Value>)> {
    origin(&app, &headers)?;
    let mut workspace = app.data.lock().await.clone();
    for project in &mut workspace.projects {
        crate::project_roots::clear_copy(&mut project.extra_roots);
    }
    let bytes = workspace_backup::encode(&workspace)
        .map_err(|problem| error(StatusCode::UNPROCESSABLE_ENTITY, problem.to_string()))?;
    Ok(([(header::CONTENT_TYPE, "application/json")], bytes))
}

pub(super) async fn preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    bytes: Bytes,
) -> ResultJson {
    origin(&app, &headers)?;
    let mut pending = app.workspace_import.lock().await;
    *pending = None;
    let workspace = workspace_backup::decode(&bytes)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    let token = Uuid::new_v4();
    let summary = json!({
        "token": token.to_string(),
        "projects": workspace.projects.len(),
        "chats": workspace.chats.len(),
        "runs": workspace.runs.len(),
    });
    *pending = Some(Pending {
        token,
        workspace: Some(workspace),
        completed: None,
    });
    Ok(Json(summary))
}

#[derive(Deserialize)]
pub(super) struct Confirmation {
    token: String,
}

pub(super) async fn confirm(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<Confirmation>,
) -> ResultJson {
    origin(&app, &headers)?;
    let mut pending = app.workspace_import.lock().await;
    let token = Uuid::parse_str(&input.token).ok();
    let approved = pending
        .as_mut()
        .filter(|preview| Some(preview.token) == token)
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "This backup preview is no longer available. If an import was interrupted, check your chats and runs before choosing the backup again.",
            )
        })?;
    if let Some(unlocated) = approved.completed {
        return Ok(Json(json!({"imported":true,"unlocated":unlocated})));
    }
    let mut data = app.data.lock().await;
    let mut next = data.clone();
    let unlocated = merge(
        &mut next,
        approved
            .workspace
            .as_ref()
            .expect("pending import has a workspace")
            .clone(),
    );
    check_workspace_size(&next)?;
    save(&app, &mut next)?;
    *data = next;
    approved.workspace = None;
    approved.completed = Some(unlocated);
    Ok(Json(json!({"imported":true,"unlocated":unlocated})))
}

fn check_workspace_size(data: &Workbench) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    // Leave room for the export envelope and the change feed's snapshot cursor.
    let bytes = serde_json::to_vec(data).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not prepare the workspace import.",
        )
    })?;
    if bytes.len() > workspace_backup::MAX_BACKUP_BYTES - 256 {
        return Err(error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Import would exceed the 12 MiB workspace backup limit.",
        ));
    }
    Ok(())
}

fn merge(data: &mut Workbench, mut incoming: Workbench) -> usize {
    fn ids<'a>(values: impl Iterator<Item = &'a String>) -> HashMap<String, String> {
        values
            .map(|id| (id.clone(), Uuid::new_v4().to_string()))
            .collect()
    }
    for chat in &mut incoming.chats {
        super::chat_context::mark_legacy_run_replies(chat, &incoming.runs);
    }
    let chat_ids = ids(incoming.chats.iter().map(|chat| &chat.id));
    let run_ids = ids(incoming.runs.iter().map(|run| &run.id));
    let mut exchange_ids = HashMap::new();
    let mut project_ids = HashMap::new();
    let mut unlocated = 0;
    for mut project in incoming.projects {
        crate::project_roots::clear_copy(&mut project.extra_roots);
        let destination = if project.backup_folder.is_none() && !project.root.is_empty() {
            data.projects
                .iter()
                .find(|known| known.root == project.root)
        } else {
            None
        };
        if let Some(known) = destination {
            project_ids.insert(project.id, known.id.clone());
        } else {
            let id = Uuid::new_v4().to_string();
            project_ids.insert(std::mem::replace(&mut project.id, id), project.id.clone());
            let original = std::mem::take(&mut project.root);
            project.backup_folder = Some(project.backup_folder.unwrap_or(original));
            project.archived = true;
            project.run_limit = project.run_limit.clamp(1, super::run_queue::MAX_WORKERS);
            data.projects.push(project);
            unlocated += 1;
        }
    }
    for chat in &mut incoming.chats {
        chat.id = chat_ids[&chat.id].clone();
        if chat.imported_interruption.is_some() {
            chat.imported_interruption = Some(Uuid::new_v4().to_string());
        }
        chat.project_id = chat.project_id.take().map(|id| project_ids[&id].clone());
        chat.context_start = chat
            .context_start
            .map(|start| start.min(chat.messages.len()));
        chat.context_seed = true;
        if let Some(branch) = &mut chat.branch {
            branch.chat_id = chat_ids[&branch.chat_id].clone();
        }
        for message in &mut chat.messages {
            // Imported chats receive new identities. Their readable portable snapshot
            // carries no authority or references into the exporting profile.
            message.native_entry = None;
            message.native_text_bytes = None;
            message.turn_permissions = None;
            message.run_id = message.run_id.take().map(|id| run_ids[&id].clone());
            message.related_chat = message
                .related_chat
                .take()
                .and_then(|id| chat_ids.get(&id).cloned());
            if let Some(id) = message.idle_for_exchange.take() {
                message.idle_for_exchange = Some(
                    exchange_ids
                        .entry(id)
                        .or_insert_with(|| Uuid::new_v4().to_string())
                        .clone(),
                );
            }
            if let Some(exchange) = &mut message.exchange {
                exchange.run_id = exchange
                    .run_id
                    .take()
                    .and_then(|id| run_ids.get(&id).cloned());
                exchange.id = exchange_ids
                    .entry(exchange.id.clone())
                    .or_insert_with(|| Uuid::new_v4().to_string())
                    .clone();
            }
        }
    }
    for run in &mut incoming.runs {
        run.id = run_ids[&run.id].clone();
        run.chat_id = chat_ids[&run.chat_id].clone();
        run.assigned_by = run
            .assigned_by
            .take()
            .and_then(|id| chat_ids.get(&id).cloned());
        run.project_id = run.project_id.take().map(|id| project_ids[&id].clone());
        run.source_plan = run.source_plan.take().map(|id| run_ids[&id].clone());
        if run.status != "Imported" {
            run.events.push(format!(
                "Imported run history. Original status: {}.",
                run.status
            ));
        }
        run.status = "Imported".into();
        run.verified_files.clear();
    }
    data.chats.extend(incoming.chats);
    data.runs.extend(incoming.runs);
    unlocated
}

/// Older imports retained process references even though Pi history was not
/// included. Convert only foreign, unowned import state into an explicit
/// unknown outcome; never reinterpret a current local pending attempt.
pub(super) fn recover_older_imports(
    data: &mut Workbench,
    registry: &tiller_native_sessions::Registry,
) {
    for chat in &mut data.chats {
        if chat.reply_session.is_some()
            || !matches!(registry.get(&chat.id), Err(ref problem) if problem.kind() == std::io::ErrorKind::NotFound)
            || chat
                .pending_attempt
                .as_ref()
                .is_some_and(|attempt| attempt.transcript_id == chat.id)
        {
            continue;
        }
        let chat_id = chat.id.clone();
        if !data.runs.iter().any(|run| {
            run.chat_id == chat_id
                && (run.status == "Imported"
                    || run
                        .events
                        .iter()
                        .any(|event| event.starts_with("Imported run history. Original status: ")))
        }) {
            continue;
        }
        let stale_pending = chat.pending_attempt.as_ref().is_some_and(|attempt| {
            chat.messages
                .get(attempt.message_index)
                .and_then(|message| message.request_id.as_deref())
                != Some(attempt.request_id.as_str())
        });
        if chat.pending_attempt.is_some() && !stale_pending {
            continue;
        }
        let imported = |run: &&mut tiller_core::Run| {
            run.chat_id == chat_id
                && (run.status == "Imported"
                    || run
                        .events
                        .iter()
                        .any(|event| event.starts_with("Imported run history. Original status: ")))
        };
        let stale_run = data.runs.iter_mut().filter(imported).any(|run| {
            run.stop_intent.is_some()
                || run.initial_retry_stop.is_some()
                || run.cleanup_unknown
                || run.supervised_inflight
        });
        if !stale_pending && !stale_run {
            continue;
        }
        chat.imported_interruption
            .get_or_insert_with(|| Uuid::new_v4().to_string());
        chat.pending_attempt = None;
        chat.retry_message = None;
        chat.attempt_settlements.clear();
        chat.completed_attempts.clear();
        for run in data.runs.iter_mut().filter(imported) {
            run.status = "Imported".into();
            run.stop_intent = None;
            run.initial_retry_stop = None;
            run.initial_retry_claim = None;
            run.cleanup_unknown = false;
            run.supervised_inflight = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_import_recovery_does_not_clear_a_current_pending_attempt() {
        let temp = tempfile::tempdir().unwrap();
        let old_id = Uuid::new_v4().to_string();
        let live_id = Uuid::new_v4().to_string();
        let mut data: Workbench = serde_json::from_value(json!({
            "chats":[
                {"id":old_id,"title":"old","model":"GPT","busy":false,"messages":[{"speaker":"You","text":"old work"}],
                 "pending_attempt":{"dispatch_id":"old","request_id":"removed-on-import","message_index":0,"transcript_id":"foreign"}},
                {"id":live_id,"title":"live","model":"GPT","busy":false,"messages":[{"speaker":"You","text":"new work","request_id":"live-request"}],
                 "pending_attempt":{"dispatch_id":"live","request_id":"live-request","message_index":0,"transcript_id":"foreign"}}
            ],
            "runs":[
                {"id":"old-run","chat_id":old_id,"goal":"old","model":"GPT","status":"Imported","checks":"","before":"","after":"","events":[],"cleanup_unknown":true},
                {"id":"live-run","chat_id":live_id,"goal":"live","model":"GPT","status":"Imported","checks":"","before":"","after":"","events":[],"cleanup_unknown":true}
            ]
        })).unwrap();
        recover_older_imports(
            &mut data,
            &tiller_native_sessions::Registry::at(temp.path()),
        );
        assert!(data.chats[0].pending_attempt.is_none());
        assert!(data.chats[0].imported_interruption.is_some());
        assert!(!data.runs[0].cleanup_unknown);
        assert!(data.chats[1].pending_attempt.is_some());
        assert!(data.chats[1].imported_interruption.is_none());
        assert!(data.runs[1].cleanup_unknown);
    }

    #[test]
    fn import_bounds_the_combined_workspace() {
        let mut live = Workbench {
            runs: vec![tiller_core::Run {
                after: "a".repeat(7 * 1024 * 1024),
                ..Default::default()
            }],
            ..Workbench::default()
        };
        let extra = live.runs[0].clone();
        assert!(check_workspace_size(&live).is_ok());
        live.runs.push(extra);
        assert_eq!(
            check_workspace_size(&live).unwrap_err().0,
            StatusCode::PAYLOAD_TOO_LARGE
        );
    }

    #[test]
    fn import_keeps_known_projects_and_remaps_history_to_inactive_records() {
        let known = serde_json::from_value(json!({
            "id":"known","name":"Current","root":"/valid/repo","check":"local script"
        }))
        .unwrap();
        let mut live = Workbench {
            projects: vec![known],
            ..Workbench::default()
        };
        let import = json!({
            "projects":[
                {"id":"source","name":"Other name","root":"/valid/repo"},
                {"id":"missing","name":"Other machine","root":"/some/other/repo","check":"untrusted script"}
            ],
            "chats":[
                {"id":"one","title":"Main","project_id":"source","model":"GPT","busy":false,
                "messages":[{"speaker":"Tiller","text":"Plan","run_id":"plan"}]},
                {"id":"two","title":"Branch","project_id":"missing","model":"Claude","busy":true,
                "branch":{"chat_id":"one","message_count":1,"needs_seed":true},"messages":[]}
            ],
            "runs":[
                {"id":"plan","goal":"Plan","chat_id":"one","project_id":"source","model":"GPT",
                "status":"Completed","checks":"","before":"","after":"","events":[]},
                {"id":"child","goal":"Implement","chat_id":"two","project_id":"missing","model":"Claude",
                "status":"Queued","queue_order":1,"source_plan":"plan","verified_files":["index.html"],
                "checks":"","before":"","after":"","events":[]}
            ]
        });
        let decoded = workspace_backup::decode(&serde_json::to_vec(&import).unwrap()).unwrap();
        assert_eq!(merge(&mut live, decoded), 1);
        assert_eq!(live.projects[0].name, "Current");
        assert_eq!(live.projects[0].check, "local script");
        let project = &live.projects[1];
        assert!(project.archived && project.root.is_empty() && project.check.is_empty());
        assert_eq!(project.backup_folder.as_deref(), Some("/some/other/repo"));
        let parent = &live.chats[0];
        let child = &live.chats[1];
        assert_ne!(parent.id, "one");
        assert_eq!(parent.project_id.as_deref(), Some("known"));
        assert_eq!(child.project_id.as_ref(), Some(&project.id));
        assert_eq!(child.branch.as_ref().unwrap().chat_id, parent.id);
        assert!(child.context_seed && !child.busy);
        assert_eq!(parent.messages[0].run_id.as_ref(), Some(&live.runs[0].id));
        assert_eq!(live.runs[1].chat_id, child.id);
        assert_eq!(live.runs[1].source_plan.as_ref(), Some(&live.runs[0].id));
        assert_eq!(live.runs[1].project_id.as_ref(), Some(&project.id));
        assert!(
            live.runs
                .iter()
                .all(|run| run.status == "Imported" && run.queue_order.is_none())
        );
        assert!(live.runs[1].verified_files.is_empty());
        assert!(live.runs[1].events[0].contains("Original status: Queued"));
    }
}

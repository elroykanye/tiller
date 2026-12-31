//! Portable workspace history. The JSON envelope is separate from the on-disk live state.
use crate::{ExchangeStatus, Workbench};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, io};

pub const MAX_BACKUP_BYTES: usize = 12 * 1024 * 1024;
const FORMAT: &str = "tiller-workspace";
const VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {
    format: String,
    version: u32,
    workspace: Workbench,
}

pub fn encode(workspace: &Workbench) -> io::Result<Vec<u8>> {
    validate(workspace).map_err(io::Error::other)?;
    let mut workspace = workspace.clone();
    strip_runtime_links(&mut workspace);
    let bytes = serde_json::to_vec(&Backup {
        format: FORMAT.into(),
        version: VERSION,
        workspace,
    })?;
    if bytes.len() > MAX_BACKUP_BYTES {
        return Err(io::Error::other(
            "Workspace history exceeds the backup size limit.",
        ));
    }
    Ok(bytes)
}

pub fn decode(bytes: &[u8]) -> Result<Workbench, &'static str> {
    if bytes.len() > MAX_BACKUP_BYTES {
        return Err("Workspace backups must be at most 12 MiB.");
    }
    let document: Value =
        serde_json::from_slice(bytes).map_err(|_| "The backup is not valid JSON.")?;
    let object = document
        .as_object()
        .ok_or("Choose a Tiller workspace backup.")?;
    let mut workspace = if object.contains_key("format") || object.contains_key("version") {
        if document["format"] != FORMAT {
            return Err("Choose a Tiller workspace backup.");
        }
        if document["version"].as_u64() != Some(u64::from(VERSION)) {
            return Err("This Tiller backup version is unsupported.");
        }
        let backup: Backup =
            serde_json::from_value(document).map_err(|_| "The backup contents are invalid.")?;
        backup.workspace
    } else {
        if object
            .keys()
            .any(|key| !matches!(key.as_str(), "projects" | "chats" | "runs"))
        {
            return Err("Choose a Tiller workspace backup.");
        }
        // Unversioned state files are the first format. Workbench defaults fill fields introduced since.
        serde_json::from_value(document)
            .map_err(|_| "The older workspace file has invalid contents.")?
    };
    validate(&workspace)?;
    strip_runtime_links(&mut workspace);
    Ok(workspace)
}

fn unique<'a>(ids: impl Iterator<Item = &'a str>) -> Result<HashSet<&'a str>, &'static str> {
    let mut result = HashSet::new();
    for id in ids {
        if id.is_empty() || id.len() > 128 || id.chars().any(char::is_control) || !result.insert(id)
        {
            return Err("The backup has an invalid or repeated record ID.");
        }
    }
    Ok(result)
}

fn validate(data: &Workbench) -> Result<(), &'static str> {
    let projects = unique(data.projects.iter().map(|project| project.id.as_str()))?;
    let chats = unique(data.chats.iter().map(|chat| chat.id.as_str()))?;
    let runs = unique(data.runs.iter().map(|run| run.id.as_str()))?;
    let missing = |id: Option<&str>, all: &HashSet<&str>| id.is_some_and(|id| !all.contains(id));
    if data.chats.iter().any(|chat| {
        missing(chat.project_id.as_deref(), &projects)
            || missing(
                chat.branch.as_ref().map(|branch| branch.chat_id.as_str()),
                &chats,
            )
            || chat
                .messages
                .iter()
                .any(|message| missing(message.run_id.as_deref(), &runs))
    }) || data.runs.iter().any(|run| {
        !chats.contains(run.chat_id.as_str())
            || missing(run.project_id.as_deref(), &projects)
            || missing(run.source_plan.as_deref(), &runs)
    }) {
        return Err("A project, chat, or run link is missing from the backup.");
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
struct HistoryUsage {
    model: String,
    provider: String,
    context_window: Option<u64>,
    context_tokens: Option<u64>,
    resumed: bool,
    #[serde(default)]
    compactions: u64,
    #[serde(default)]
    turn_usage: Option<TurnUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct TurnUsage {
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

fn history_usage(sample: Value) -> Option<Value> {
    let safe: HistoryUsage = serde_json::from_value(sample).ok()?;
    serde_json::to_value(safe).ok()
}

fn strip_runtime_links(data: &mut Workbench) {
    let uncertain: HashSet<String> = data
        .runs
        .iter()
        .filter(|run| {
            matches!(
                run.status.as_str(),
                "Queued" | "Running" | "Checking" | "Delivering"
            ) || run.stop_intent.is_some()
                || run.initial_retry_stop.is_some()
                || run.cleanup_unknown
                || run.supervised_inflight
        })
        .map(|run| run.chat_id.clone())
        .collect();
    for project in &mut data.projects {
        // Filesystem grants are local authority, not portable workspace history.
        project.extra_roots.clear();
        project.check.clear();
        project.verification_setup.clear();
        project.verification_runtimes.clear();
        project.routing = Default::default();
    }
    for chat in &mut data.chats {
        if chat.busy
            || chat.pending_attempt.is_some()
            || chat.imported_interruption.is_some()
            || uncertain.contains(&chat.id)
        {
            // Do not export a live session's identifiers or claim its work stopped.
            chat.imported_interruption = Some("unresolved".into());
        }
        chat.busy = false;
        chat.reply_session = None;
        chat.retry_message = None;
        chat.pending_attempt = None;
        chat.imported_interruption_ack = None;
        chat.attempt_settlements.clear();
        chat.completed_attempts.clear();
        for message in &mut chat.messages {
            message.attempt_id = None;
            message.native_entry = None;
            message.native_text_bytes = None;
            message.turn_permissions = None;
            message.recovery_of_run = None;
            message.recovery_run_event_count = None;
            message.request_id = None;
            message.task_offer = None;
            message
                .references
                .retain(|reference| reference.reviewed_image().is_none());
            message.context_usage = message.context_usage.take().and_then(history_usage);
            if let Some(exchange) = &mut message.exchange
                && matches!(
                    exchange.status,
                    ExchangeStatus::Queued | ExchangeStatus::Pending | ExchangeStatus::Held
                )
            {
                exchange.status = ExchangeStatus::Failed;
                exchange.reply = Some(
                    "The question was still pending when this workspace was backed up.".into(),
                );
                exchange.answered_at_ms = None;
            }
        }
    }
    for run in &mut data.runs {
        run.cleanup_unknown = false;
        run.supervised_inflight = false;
        run.initial_generation = None;
        run.initial_dispatched = false;
        run.initial_prompt_digest = None;
        run.initial_terminal = None;
        run.initial_retry_claim = None;
        run.initial_retry_stop = None;
        run.stop_intent = None;
        run.stop_receipts.clear();
        run.queue_order = None;
        run.references
            .retain(|reference| reference.reviewed_image().is_none());
        run.test_command = None;
        run.verification_plan = None;
        run.reviewed_input = None;
        run.instructions.clear();
        run.accepting_input = false;
        run.review_pending = false;
        run.delivery_files.clear();
        run.context_usage = std::mem::take(&mut run.context_usage)
            .into_iter()
            .filter_map(history_usage)
            .collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn portable_backups_never_export_or_restore_filesystem_grants() {
        let state: Workbench = serde_json::from_value(json!({
            "projects": [{"id":"p", "name":"Project", "root":"/project", "extra_roots":[{"id":"r", "path":"/private", "device":"1", "inode":"2", "read":true, "edit":true, "command":true}]}],
            "chats": [], "runs": []
        })).unwrap();
        let encoded = encode(&state).unwrap();
        let document: Value = serde_json::from_slice(&encoded).unwrap();
        assert!(
            document["workspace"]["projects"][0]
                .get("extra_roots")
                .is_none()
        );
        assert_eq!(
            state.projects[0].extra_roots.len(),
            1,
            "export must not mutate the live workspace"
        );
        let untrusted = serde_json::to_vec(
            &json!({"format":"tiller-workspace", "version":1, "workspace":state}),
        )
        .unwrap();
        let restored = decode(&untrusted).unwrap();
        assert!(restored.projects[0].extra_roots.is_empty());
    }

    #[test]
    fn backup_keeps_uncertainty_but_not_old_process_authority() {
        let live: Workbench = serde_json::from_value(json!({
            "chats":[{"id":"c","title":"Work","model":"GPT","busy":true,
                "pending_attempt":{"dispatch_id":"old-dispatch","request_id":"old-request","message_index":0,"transcript_id":"old-session"},
                "completed_attempts":[{"dispatch_id":"done","request_id":"done-request"}],
                "messages":[{"speaker":"You","text":"Please edit the file","request_id":"old-request","native_entry":"old-entry","native_text_bytes":20,"attempt_id":"old-dispatch"}]}],
            "runs":[{"id":"r","chat_id":"c","goal":"Edit","model":"GPT","status":"Running","checks":"","before":"","after":"","events":[],
                "cleanup_unknown":true,"supervised_inflight":true,"stop_intent":{"generation":"old-generation","operation_id":"old-operation","transcript_id":"old-session"}}]
        })).unwrap();
        let bytes = encode(&live).unwrap();
        let state = decode(&bytes).unwrap();
        let chat = &state.chats[0];
        assert_eq!(chat.imported_interruption.as_deref(), Some("unresolved"));
        assert!(chat.pending_attempt.is_none() && chat.completed_attempts.is_empty());
        assert_eq!(chat.messages[0].text, "Please edit the file");
        assert!(chat.messages[0].native_entry.is_none() && chat.messages[0].attempt_id.is_none());
        assert!(
            state.runs[0].stop_intent.is_none()
                && !state.runs[0].cleanup_unknown
                && !state.runs[0].supervised_inflight
        );
        assert!(
            live.chats[0].pending_attempt.is_some(),
            "export must not change the active workspace"
        );
        assert!(!String::from_utf8(bytes).unwrap().contains("old-session"));
    }

    #[test]
    fn migrates_unversioned_workspaces_with_missing_optional_fields() {
        let state = decode(
            br#"{
            "projects":[{"id":"p","name":"Older project","root":"/old/repo"}],
            "chats":[{"id":"c","title":"Old chat","model":"GPT","busy":true,"messages":[]}],
            "runs":[]
        }"#,
        )
        .unwrap();
        assert_eq!(
            state.projects[0].run_limit,
            crate::default_project_run_limit()
        );
        assert_eq!(state.projects[0].root, "/old/repo");
        assert!(!state.chats[0].busy);
        let updated: Value = serde_json::from_slice(&encode(&state).unwrap()).unwrap();
        assert_eq!(updated["version"], VERSION);
        assert_eq!(updated["workspace"]["chats"][0]["title"], "Old chat");
    }

    #[test]
    fn keeps_history_while_stripping_live_runtime_links() {
        let raw = json!({
            "projects":[{"id":"p","name":"Project","root":"/old/repo","check":"old script","verification_setup":"old setup","verification_runtimes":{"node":"v24"}}],
            "chats":[{"id":"c","title":"Chat","project_id":"p","model":"GPT","busy":true,
                "retry_message":0,"reply_session":"old reply session","messages":[{
                    "speaker":"You","text":"Ship the patch","run_id":"r","request_id":"old request","references":["notes.md",{"path":"old.png","image":true,"version":"image version"}],
                    "context_usage":{"capture_id":"old capture","context_tokens":23,"model":"fixture","provider":"example","resumed":false}
                }]}],
            "runs":[{"id":"r","goal":"Ship the patch","chat_id":"c","project_id":"p","model":"GPT",
                "status":"Queued","checks":"Review pending","before":"","after":"","events":[],
                "queue_order":3,"test_command":"old script","verification_plan":{"setup":"old setup","test":"old script"},"instructions":["old instruction"],"accepting_input":true,
                "review_pending":true,"reviewed_input":"old digest","delivery_files":{"file.txt":"old digest"},
                "context_usage":[{"capture_id":"old capture","context_tokens":42,"model":"fixture","provider":"example","resumed":false},{"model":{"label":"bad"}},null],"patch":"saved patch"}]
        });
        let live = serde_json::from_value(raw.clone()).unwrap();
        let exported = encode(&live).unwrap();
        let decoded = decode(&exported).unwrap();
        let migrated = decode(&serde_json::to_vec(&raw).unwrap()).unwrap();
        for state in [decoded, migrated] {
            assert!(state.projects[0].check.is_empty());
            assert!(state.projects[0].verification_setup.is_empty());
            assert!(state.projects[0].verification_runtimes.is_empty());
            let chat = &state.chats[0];
            assert!(!chat.busy && chat.retry_message.is_none() && chat.reply_session.is_none());
            let message = &chat.messages[0];
            assert_eq!(message.text, "Ship the patch");
            assert!(message.request_id.is_none());
            assert_eq!(message.references.len(), 1);
            assert_eq!(message.references[0].path(), "notes.md");
            let usage = message.context_usage.as_ref().unwrap();
            assert_eq!(usage["context_tokens"], 23);
            assert!(usage.get("capture_id").is_none());
            let run = &state.runs[0];
            assert!(run.queue_order.is_none() && run.reviewed_input.is_none());
            assert!(!run.review_pending && !run.accepting_input);
            assert!(run.instructions.is_empty() && run.delivery_files.is_empty());
            assert!(run.test_command.is_none());
            assert!(run.verification_plan.is_none());
            assert_eq!(run.context_usage.len(), 1);
            assert_eq!(run.context_usage[0]["context_tokens"], 42);
            assert!(run.context_usage[0].get("capture_id").is_none());
            assert_eq!(run.patch, "saved patch");
        }
    }

    #[test]
    fn rejects_an_unknown_envelope_and_broken_relationships() {
        assert!(
            decode(
                br#"{"version":2,"format":"tiller-workspace","workspace":{"chats":[],"runs":[]}}"#
            )
            .err()
            .unwrap()
            .contains("unsupported")
        );
        assert!(decode(br#"{"chats":[],"runs":[],"credentials":{}}"#).is_err());
        assert!(decode(br#"{"projects":[{"id":"p","name":"a","root":"/a"},{"id":"p","name":"b","root":"/b"}],"chats":[],"runs":[]}"#)
            .err().unwrap().contains("repeated"));
        assert!(decode(br#"{"chats":[{"id":"c","title":"Chat","model":"GPT","busy":false,"messages":[],"project_id":"missing"}],"runs":[]}"#)
            .err().unwrap().contains("link"));
        assert!(decode(&vec![0; MAX_BACKUP_BYTES + 1]).is_err());
    }
}

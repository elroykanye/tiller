use super::{
    App, ChatJob, ResultJson, SyncMutex, add_message, chat_run_context, error, native_sessions,
    origin, persist, save,
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use tiller_providers::{PackageAction, ProjectTrust, RuntimeOptions};

pub(super) async fn get_options(State(app): State<Arc<App>>) -> ResultJson {
    Ok(Json(
        json!({"overrides":app.engine.runtime_options(),"supported":app.engine.has_native_runtime()}),
    ))
}

pub(super) async fn set_options(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(value): Json<RuntimeOptions>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.pi_runtime_update.lock().await;
    save_options(&app, value)
}

fn save_options(app: &App, value: RuntimeOptions) -> ResultJson {
    if !app.engine.has_native_runtime() {
        return Err(error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Native settings require bundled Pi.",
        ));
    }
    value
        .validate()
        .map_err(|problem| error(StatusCode::BAD_REQUEST, problem))?;
    app.engine
        .save_runtime_options(value.clone())
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not save the Pi runtime settings.",
            )
        })?;
    Ok(Json(json!({"overrides":value,"supported":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RuntimePatch {
    base: RuntimeOptions,
    changes: Vec<RuntimeChange>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RuntimeChange {
    path: Vec<String>,
    // Null means remove this override and inherit Pi's default.
    value: Value,
}

fn valid_runtime_path(path: &[String]) -> bool {
    let p: Vec<_> = path.iter().map(String::as_str).collect();
    match p.as_slice() {
        ["cacheWarming" | "transport" | "httpIdleTimeoutMs" | "websocketConnectTimeoutMs"] => true,
        [
            "compaction",
            "enabled" | "reserveTokens" | "keepRecentTokens",
        ] => true,
        [
            "retry",
            "enabled" | "maxRetries" | "baseDelayMs" | "maxAgentDelayMs",
        ] => true,
        [
            "retry",
            "provider",
            "timeoutMs" | "maxRetries" | "maxRetryDelayMs",
        ] => true,
        ["compaction", "modelOverrides", model]
        | [
            "compaction",
            "modelOverrides",
            model,
            "reserveTokens" | "keepRecentTokens",
        ] => {
            model.len() <= 200
                && model
                    .split_once('/')
                    .is_some_and(|(provider, id)| !provider.is_empty() && !id.is_empty())
                && model.bytes().all(tiller_providers::model_id_byte)
                && !matches!(
                    model.split('/').next(),
                    Some("__proto__" | "constructor" | "prototype")
                )
        }
        _ => false,
    }
}

fn value_at<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(value, |value, key| value.get(key))
}

fn write_at(value: &mut Value, path: &[String], next: &Value) -> Result<(), &'static str> {
    let (key, tail) = path.split_first().ok_or("Choose a setting.")?;
    let object = value
        .as_object_mut()
        .ok_or("Invalid Pi runtime settings.")?;
    if tail.is_empty() {
        if next.is_null() {
            object.remove(key);
        } else {
            object.insert(key.clone(), next.clone());
        }
    } else if !next.is_null() || object.contains_key(key) {
        write_at(object.entry(key).or_insert_with(|| json!({})), tail, next)?;
    }
    Ok(())
}

fn merge_options(
    base: &Value,
    current: &mut Value,
    changes: &[RuntimeChange],
) -> Result<(), String> {
    if changes.len() > 256 {
        return Err("Too many Pi runtime changes.".into());
    }
    for (i, change) in changes.iter().enumerate() {
        if !valid_runtime_path(&change.path)
            || changes[..i].iter().any(|other| {
                change.path.starts_with(&other.path) || other.path.starts_with(&change.path)
            })
        {
            return Err("Invalid or overlapping Pi runtime settings.".into());
        }
        let before = value_at(base, &change.path);
        let now = value_at(current, &change.path);
        let desired = (!change.value.is_null()).then_some(&change.value);
        if before != now && desired != now {
            return Err(format!(
                "{} changed in another window. Review the current value before saving.",
                change.path.join(".")
            ));
        }
        write_at(current, &change.path, &change.value).map_err(str::to_owned)?;
    }
    Ok(())
}

pub(super) async fn patch_options(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<RuntimePatch>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.pi_runtime_update.lock().await;
    let mut current = json!(app.engine.runtime_options());
    merge_options(&json!(input.base), &mut current, &input.changes)
        .map_err(|problem| error(StatusCode::CONFLICT, problem))?;
    let options = serde_json::from_value(current)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid Pi runtime changes."))?;
    save_options(&app, options)
}

#[cfg(test)]
mod options_patch_tests {
    use super::*;

    fn change(path: &[&str], value: Value) -> RuntimeChange {
        RuntimeChange {
            path: path.iter().map(|part| (*part).to_owned()).collect(),
            value,
        }
    }

    #[test]
    fn preserves_other_edits_and_resets_only_the_requested_override() {
        let base =
            json!({"retry":{"maxRetries":4},"compaction":{"enabled":true,"reserveTokens":1000}});
        let mut current = base.clone();
        current["retry"]["maxRetries"] = json!(8);
        merge_options(
            &base,
            &mut current,
            &[change(&["compaction", "reserveTokens"], Value::Null)],
        )
        .unwrap();
        assert_eq!(current["retry"]["maxRetries"], 8);
        assert_eq!(current["compaction"]["enabled"], true);
        assert!(current["compaction"].get("reserveTokens").is_none());
        let options: RuntimeOptions = serde_json::from_value(current).unwrap();
        assert!(options.validate().is_ok());
    }

    #[test]
    fn rejects_conflicts_invalid_paths_and_overlapping_changes() {
        let base = json!({"compaction":{"modelOverrides":{"openai/gpt":{"reserveTokens":1000}}}});
        let mut changed = base.clone();
        changed["compaction"]["modelOverrides"]["openai/gpt"]["reserveTokens"] = json!(2000);
        assert!(
            merge_options(
                &base,
                &mut changed,
                &[change(
                    &["compaction", "modelOverrides", "openai/gpt"],
                    Value::Null
                )]
            )
            .is_err()
        );
        assert!(
            merge_options(
                &base,
                &mut changed,
                &[change(&["compaction", "invalid"], json!(3))]
            )
            .is_err()
        );
        assert!(
            merge_options(
                &base,
                &mut changed,
                &[
                    change(&["compaction", "modelOverrides", "openai/gpt"], Value::Null),
                    change(
                        &[
                            "compaction",
                            "modelOverrides",
                            "openai/gpt",
                            "reserveTokens"
                        ],
                        json!(3)
                    ),
                ]
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn compact_does_not_start_when_a_previous_reply_needs_recovery() {
        let root = tempfile::tempdir().unwrap();
        let sdk = root.path().join("sdk.js");
        std::fs::write(&sdk, "").unwrap();
        std::fs::write(root.path().join("cli.js"), "").unwrap();
        let pi = tiller_providers::PiRuntime {
            node: "/bin/true".into(),
            cli: "/missing/pi".into(),
            sdk,
            claude_bridge: "/missing/bridge".into(),
        };
        let runner =
            super::super::Runner::open_with_pi(root.path(), "tiller://app".into(), Some(pi))
                .unwrap();
        let app = runner.app.clone();
        let mut chat = super::super::new_chat("chat".into(), None);
        chat.pending_attempt = Some(tiller_core::ChatPendingAttempt {
            dispatch_id: "dispatch".into(),
            request_id: "request".into(),
            stop_request_id: None,
            message_index: 0,
            transcript_id: "chat".into(),
            stop_operation_id: None,
            local_cleanup_verified: false,
        });
        app.data.lock().await.chats.push(chat);
        let mut headers = HeaderMap::new();
        headers.insert("origin", "tiller://app".parse().unwrap());
        let blocked = compact(
            State(app.clone()),
            Path("chat".into()),
            headers.clone(),
            Json(Compact {
                instructions: String::new(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(blocked.0, StatusCode::CONFLICT);
        assert!(
            blocked.1.0["error"]
                .as_str()
                .unwrap()
                .contains("previous reply")
        );
        {
            let mut data = app.data.lock().await;
            data.chats[0].pending_attempt = None;
            data.chats[0].imported_interruption = Some("imported".into());
        }
        let blocked = compact(
            State(app.clone()),
            Path("chat".into()),
            headers,
            Json(Compact {
                instructions: String::new(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(blocked.0, StatusCode::CONFLICT);
        assert!(blocked.1.0["error"].as_str().unwrap().contains("imported"));
        assert!(!app.data.lock().await.chats[0].busy);
        assert!(app.chat_jobs.lock().await.is_empty());
    }

    #[tokio::test]
    async fn concurrent_runtime_edits_do_not_overwrite_each_other() {
        let root = tempfile::tempdir().unwrap();
        let sdk = root.path().join("sdk.js");
        std::fs::write(&sdk, "").unwrap();
        std::fs::write(root.path().join("cli.js"), "").unwrap();
        let pi = tiller_providers::PiRuntime {
            node: "/bin/true".into(),
            cli: "/missing/pi".into(),
            sdk,
            claude_bridge: "/missing/bridge".into(),
        };
        let runner =
            super::super::Runner::open_with_pi(root.path(), "tiller://app".into(), Some(pi))
                .unwrap();
        let app = runner.app.clone();
        let base = app.engine.runtime_options();
        let mut headers = HeaderMap::new();
        headers.insert("origin", "tiller://app".parse().unwrap());
        let first = RuntimePatch {
            base: base.clone(),
            changes: vec![change(&["retry", "maxRetries"], json!(4))],
        };
        let second = RuntimePatch {
            base,
            changes: vec![change(&["compaction", "reserveTokens"], json!(2000))],
        };
        let (a, b) = tokio::join!(
            patch_options(State(app.clone()), headers.clone(), Json(first)),
            patch_options(State(app.clone()), headers, Json(second))
        );
        assert!(a.is_ok() && b.is_ok());
        let saved = json!(app.engine.runtime_options());
        assert_eq!(saved["retry"]["maxRetries"], 4);
        assert_eq!(saved["compaction"]["reserveTokens"], 2000);
    }
}

pub(super) async fn project_root(
    app: &App,
    id: &str,
) -> Result<std::path::PathBuf, (StatusCode, Json<serde_json::Value>)> {
    let root = app
        .data
        .lock()
        .await
        .projects
        .iter()
        .find(|project| project.id == id && !project.archived && project.backup_folder.is_none())
        .map(|project| std::path::PathBuf::from(&project.root))
        .ok_or_else(|| {
            error(
                StatusCode::NOT_FOUND,
                "Open a local project to manage its Pi runtime.",
            )
        })?;
    if !root.canonicalize().is_ok_and(|resolved| resolved == root) {
        return Err(error(
            StatusCode::CONFLICT,
            "Locate the project folder before using Pi resources.",
        ));
    }
    Ok(root)
}

pub(super) async fn inventory(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    let root = project_root(&app, &id).await?;
    Ok(Json(
        json!({"project":id,"inventory":app.engine.pi_inventory(&root),"trust":app.engine.project_trust(&root)}),
    ))
}

pub(super) async fn cache_report(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> ResultJson {
    let root = project_root(&app, &id).await?;
    Ok(Json(json!({"cache":app.engine.pi_cache_report(&root)})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SkillToggle {
    path: String,
    enabled: bool,
}
pub(super) async fn toggle_skill(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<SkillToggle>,
) -> ResultJson {
    origin(&app, &headers)?;
    let root = project_root(&app, &id).await?;
    let _guard = app.connector_update.lock().await;
    let inventory = app.engine.pi_inventory(&root).ok_or_else(|| {
        error(
            StatusCode::CONFLICT,
            "Start a Pi turn in this project to discover skills first.",
        )
    })?;
    if !inventory.resources.iter().any(|resource| {
        resource.kind == "skill"
            && matches!(resource.status.as_str(), "loaded" | "disabled")
            && resource.path.as_deref() == Some(input.path.as_str())
    }) {
        return Err(error(
            StatusCode::NOT_FOUND,
            "Pi did not report this skill for the project.",
        ));
    }
    let file = app.runtime.join("pi-skill-overrides.json");
    let mut overrides: std::collections::BTreeMap<String, Vec<String>> = match std::fs::read(&file)
    {
        Ok(bytes) if bytes.len() <= 1024 * 1024 => serde_json::from_slice(&bytes)
            .map_err(|_| error(StatusCode::CONFLICT, "Skill settings are invalid."))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Default::default(),
        _ => {
            return Err(error(
                StatusCode::CONFLICT,
                "Skill settings are unavailable.",
            ));
        }
    };
    let paths = overrides.entry(id.clone()).or_default();
    let relative = std::path::Path::new(&input.path)
        .strip_prefix(&root)
        .ok()
        .and_then(|path| path.to_str())
        .filter(|path| !path.is_empty())
        .map(|path| format!("project:{path}"));
    paths.retain(|path| path != &input.path && relative.as_ref() != Some(path));
    if !input.enabled {
        if paths.len() + if relative.is_some() { 2 } else { 1 } > 256 {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "This project has too many disabled skills.",
            ));
        }
        paths.push(input.path.clone());
        if let Some(relative) = relative {
            paths.push(relative);
        }
    }
    if paths.is_empty() {
        overrides.remove(&id);
    }
    let bytes = serde_json::to_vec(&overrides).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not encode skill settings.",
        )
    })?;
    super::continuity::atomic(&file, &bytes).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save skill settings.",
        )
    })?;
    Ok(Json(
        json!({"path":input.path,"enabled":input.enabled,"applies":"next_turn"}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ResourcePreview {
    kind: String,
    path: String,
}

pub(super) async fn preview_resource(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<ResourcePreview>,
) -> ResultJson {
    use std::io::Read;
    origin(&app, &headers)?;
    let root = project_root(&app, &id).await?;
    let missing = || {
        error(
            StatusCode::NOT_FOUND,
            "Pi did not report that skill or prompt for this project.",
        )
    };
    if !matches!(input.kind.as_str(), "skill" | "prompt") || input.path.len() > 4096 {
        return Err(missing());
    }
    let inventory = app.engine.pi_inventory(&root).ok_or_else(missing)?;
    let resource = inventory
        .resources
        .iter()
        .find(|resource| {
            resource.kind == input.kind
                && resource.status == "loaded"
                && resource.path.as_deref() == Some(&input.path)
        })
        .ok_or_else(missing)?;
    let path = std::path::Path::new(&input.path);
    if !path.is_absolute()
        || path.extension().and_then(|ext| ext.to_str()) != Some("md")
        || input.kind == "skill" && path.file_name().is_none_or(|name| name != "SKILL.md")
        || path.components().any(|part| match part {
            std::path::Component::ParentDir => true,
            std::path::Component::Normal(name) => {
                let name = name.to_string_lossy().to_ascii_lowercase();
                matches!(
                    name.as_str(),
                    ".secrets" | ".elivo-secrets" | ".git" | ".ssh" | ".aws" | ".gnupg"
                ) || name == ".env"
                    || name.starts_with(".env.")
            }
            _ => false,
        })
    {
        return Err(missing());
    }
    let file = super::guarded_file::open_regular(path).map_err(|_| missing())?;
    let mut content = Vec::new();
    file.take(64 * 1024 + 1)
        .read_to_end(&mut content)
        .map_err(|_| missing())?;
    let truncated = content.len() > 64 * 1024;
    content.truncate(64 * 1024);
    Ok(Json(json!({
        "name":resource.name,"path":resource.path,"content":String::from_utf8_lossy(&content),
        "truncated":truncated,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TrustRequest {
    decision: ProjectTrust,
}

pub(super) async fn set_trust(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<TrustRequest>,
) -> ResultJson {
    origin(&app, &headers)?;
    let root = project_root(&app, &id).await?;
    // The same lock an approval takes: a call is either approved before trust goes, or refused after.
    let _guard = app.connector_update.lock().await;
    app.engine
        .set_project_trust(&root, input.decision)
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not save project trust.",
            )
        })?;
    if input.decision != ProjectTrust::Allow {
        app.connectors.revoke_project(&id).map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Trust was saved, but running connectors could not be stopped. Restart Tiller.",
            )
        })?;
    }
    Ok(Json(json!({"trust":input.decision})))
}

pub(super) async fn packages(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<PackageAction>,
) -> ResultJson {
    origin(&app, &headers)?;
    let root = project_root(&app, &id).await?;
    app.engine
        .pi_packages(&root, action)
        .await
        .map(Json)
        .map_err(|problem| error(StatusCode::UNPROCESSABLE_ENTITY, problem))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Compact {
    #[serde(default)]
    instructions: String,
}

pub(super) async fn compact(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Compact>,
) -> ResultJson {
    origin(&app, &headers)?;
    if !app.engine.has_native_runtime() {
        return Err(error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Native compaction requires bundled Pi.",
        ));
    }
    if input.instructions.len() > 4000 || input.instructions.contains('\0') {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Use at most 4,000 bytes of compaction instructions.",
        ));
    }
    let context = chat_run_context(&app, &id).await;
    let mut jobs = app.chat_jobs.lock().await;
    let mut data = app.data.lock().await;
    let chat = data
        .chats
        .iter_mut()
        .find(|chat| chat.id == id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Chat not found."))?;
    if chat.busy || chat.archived || chat.retry_message.is_some() || chat.context_seed {
        return Err(error(
            StatusCode::CONFLICT,
            "Wait for an active Pi history before compacting.",
        ));
    }
    if chat.pending_attempt.is_some() {
        return Err(error(
            StatusCode::CONFLICT,
            "The previous reply's outcome is still unknown. Check its saved session before compacting.",
        ));
    }
    if chat.imported_interruption.is_some() {
        return Err(error(
            StatusCode::CONFLICT,
            "This imported chat may have had work in progress. Check the original work and confirm it has stopped before compacting.",
        ));
    }
    let session = chat.reply_session.clone().unwrap_or_else(|| id.clone());
    if !app.engine.has_pi_history(&context.cwd, &session) {
        return Err(error(
            StatusCode::CONFLICT,
            "This chat has no saved Pi conversation to compact yet.",
        ));
    }
    super::continuity::snapshot(&app, chat, "Before manual compaction")
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    let provider = chat.model.clone();
    chat.busy = true;
    if let Err(problem) = save(&app, &mut data) {
        if let Some(chat) = data.chats.iter_mut().find(|chat| chat.id == id) {
            chat.busy = false;
        }
        return Err(problem);
    }
    drop(data);

    let preview = Arc::new(SyncMutex::new(
        "Pi is compacting the conversation…".to_owned(),
    ));
    let job_id = id.clone();
    let engine = app.clone();
    let identity = preview.clone();
    let task = tokio::spawn(async move {
        let result = engine
            .engine
            .compact_pi(&provider, &context.cwd, &session, input.instructions.trim())
            .await;
        let mut jobs = engine.chat_jobs.lock().await;
        if !jobs
            .get(&job_id)
            .is_some_and(|job| Arc::ptr_eq(&job.preview, &identity))
        {
            return;
        }
        let mut data = engine.data.lock().await;
        if let Some(chat) = data.chats.iter_mut().find(|chat| chat.id == job_id) {
            chat.busy = false;
            match result {
                Ok(report) => {
                    let mut receipt = String::from("Pi compacted this conversation.");
                    if let Some(before) = report["tokens_before"].as_u64() {
                        receipt.push_str(&format!(
                            "\n\n- Pi estimated {before} context tokens before compaction."
                        ));
                    }
                    if let Some(after) = report["estimated_tokens_after"].as_u64() {
                        receipt.push_str(&format!(
                            "\n- Pi estimated {after} context tokens after compaction."
                        ));
                    }
                    if let (Some(input), Some(output)) = (
                        report["usage"]["input"].as_u64(),
                        report["usage"]["output"].as_u64(),
                    ) {
                        receipt.push_str(&format!(
                            "\n- The summary used {input} input tokens and {output} output tokens."
                        ));
                    }
                    receipt.push_str(
                        "\n\nOpen **Pi session history** to see which messages Pi kept.\n\n",
                    );
                    let summary: String = report["summary"]
                        .as_str()
                        .unwrap_or_default()
                        .chars()
                        .take(16000)
                        .collect();
                    receipt.push_str(&summary);
                    add_message(chat, "Tiller", receipt, None);
                    if let Err(e) =
                        super::continuity::snapshot(&engine, chat, "After manual compaction")
                    {
                        add_message(
                            chat,
                            "Tiller",
                            format!("Could not record the compaction handover: {e}"),
                            None,
                        );
                    }
                }
                Err(problem) => add_message(
                    chat,
                    "Tiller",
                    format!("Pi could not compact this conversation. {problem}"),
                    None,
                ),
            }
        }
        if let Err(problem) = persist(&engine, &mut data) {
            eprintln!("Could not save Pi compaction result: {}", problem.kind());
        }
        jobs.remove(&job_id);
    });
    jobs.insert(
        id,
        ChatJob {
            turn_id: uuid::Uuid::new_v4().to_string(),
            handle: task.abort_handle(),
            preview,
            interrupted_preview: None,
            live_session: None,
            tool_activity: Default::default(),
        },
    );
    Ok(Json(json!({"accepted":true})))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum HistoryAction {
    Tree {
        #[serde(default)]
        retained_offset: u32,
    },
    Label {
        entry: String,
        label: String,
    },
    Fork {
        entry: String,
    },
}

pub(super) async fn history(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<HistoryAction>,
) -> ResultJson {
    origin(&app, &headers)?;
    let context = chat_run_context(&app, &id).await;
    let mut jobs = Some(app.chat_jobs.lock().await);
    let source = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|chat| chat.id == id)
        .cloned()
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Chat not found."))?;
    if source.context_seed {
        return Err(error(
            StatusCode::CONFLICT,
            "Send a message to start the new Pi context before inspecting its history.",
        ));
    }
    let session = source.reply_session.as_deref().unwrap_or(&id);
    let command = match action {
        HistoryAction::Tree { retained_offset } => {
            jobs.take();
            json!({"action":"tree","retained_offset":retained_offset})
        }
        HistoryAction::Label { entry, label }
            if valid_entry(&entry)
                && label.len() <= 300
                && !label.chars().any(char::is_control) =>
        {
            json!({"action":"label","entry":entry,"label":label.trim()})
        }
        HistoryAction::Fork { entry } if valid_entry(&entry) => {
            json!({"action":"fork","entry":entry})
        }
        _ => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Choose a Pi history entry and a short checkpoint label.",
            ));
        }
    };
    if jobs.is_some() && (source.busy || source.archived || source.retry_message.is_some()) {
        return Err(error(
            StatusCode::CONFLICT,
            "Resolve the current chat turn before changing Pi history.",
        ));
    }
    let registry = app.engine.native_registry();
    let _admission = if command["action"] == "fork" && registry.get(session).is_ok() {
        Some(
            registry
                .lock_admission(session)
                .map_err(|problem| error(StatusCode::CONFLICT, problem.to_string()))?,
        )
    } else {
        None
    };
    let result = app
        .engine
        .session_history(&context.cwd, session, command.clone())
        .await
        .map_err(|problem| error(StatusCode::CONFLICT, problem))?;
    if command["action"] != "fork" {
        return Ok(Json(result));
    }
    let session_id = result["session"]
        .as_str()
        .and_then(|uuid| uuid::Uuid::parse_str(uuid).ok())
        .map(|uuid| uuid.to_string())
        .ok_or_else(|| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Pi did not return the new session ID.",
            )
        })?;
    let mut messages = Vec::new();
    for item in result["messages"].as_array().into_iter().flatten() {
        let (Some(speaker), Some(text)) = (item["speaker"].as_str(), item["text"].as_str()) else {
            continue;
        };
        if crate::pi_provider(speaker) && speaker != "Tiller" {
            messages.push(
                serde_json::from_value(json!({"speaker":speaker,"text":text})).map_err(|_| {
                    error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Could not restore the Pi branch transcript.",
                    )
                })?,
            );
        }
    }
    let origin_length = messages
        .last()
        .and_then(|message: &tiller_core::Message| {
            source.messages.iter().rposition(|original| {
                original.speaker == message.speaker && original.text.trim() == message.text.trim()
            })
        })
        .map(|index| index + 1)
        .unwrap_or(source.messages.len());
    let branch = tiller_core::Chat {
        mode: source.mode,
        model_id: source.model_id.clone(),
        agent_parent: None,
        agent_kind: None,
        role: Default::default(),
        created_at_ms: Some(super::evidence_now()),
        id: if app.engine.native_registry().get(&session_id).is_ok() {
            session_id.clone()
        } else {
            uuid::Uuid::new_v4().to_string()
        },
        title: format!(
            "Branch · {}",
            super::chat_titles::shown(&source.title)
                .chars()
                .take(88)
                .collect::<String>()
        ),
        project_id: source.project_id,
        model: source.model,
        custom_title: true,
        busy: false,
        pinned: false,
        archived: false,
        branch: Some(tiller_core::ChatBranch {
            chat_id: id,
            message_count: origin_length,
            needs_seed: false,
        }),
        context_start: None,
        messages,
        retry_message: None,
        pending_attempt: None,
        imported_interruption: None,
        imported_interruption_ack: None,
        attempt_settlements: Vec::new(),
        completed_attempts: Vec::new(),
        reply_session: Some(session_id),
        context_seed: false,
    };
    let mut data = app.data.lock().await;
    data.chats.push(branch.clone());
    if let Err(problem) = save(&app, &mut data) {
        data.chats.pop();
        return Err(problem);
    }
    Ok(Json(json!({"chat":branch})))
}

fn valid_entry(entry: &str) -> bool {
    !entry.is_empty()
        && entry.len() <= 80
        && entry
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum ChatLiveInput {
    Steer {
        text: String,
        request_id: Option<String>,
    },
    FollowUp {
        text: String,
        request_id: Option<String>,
    },
    AbortRetry {
        retry_id: Option<String>,
    },
}

pub(super) async fn chat_input(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<ChatLiveInput>,
) -> ResultJson {
    use tiller_providers::LivePiInput;
    origin(&app, &headers)?;
    let registry = app.engine.native_registry();
    let submission = match &input {
        ChatLiveInput::Steer { text, request_id } => Some((false, text, request_id)),
        ChatLiveInput::FollowUp { text, request_id } => Some((true, text, request_id)),
        ChatLiveInput::AbortRetry { .. } => None,
    };
    let tracked = if let Some((follow_up, text, request_id)) = submission
        && registry.get(&id).is_ok()
    {
        let request_id = request_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        if request_id.len() != 32
            || !request_id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        {
            return Err(error(StatusCode::BAD_REQUEST, "Invalid live input ID."));
        }
        let text = valid_live_text(text)?;
        let session_id = id.clone();
        let prior_id = request_id.clone();
        let prior = tokio::task::spawn_blocking(move || {
            let entries = registry.entries(&session_id)?;
            let owner = registry.owner(&session_id)?;
            Ok::<_, std::io::Error>(
                native_sessions::live_input_receipts(&entries, &session_id, owner.as_ref())
                    .into_iter()
                    .find(|receipt| receipt["id"] == prior_id),
            )
        })
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "Could not inspect Pi's live input receipts.",
            )
        })?;
        if let Some(prior) = prior {
            let action = if follow_up { "follow_up" } else { "steer" };
            if prior["text"] != text || prior["action"] != action {
                return Err(error(
                    StatusCode::CONFLICT,
                    "This live input ID belongs to another instruction.",
                ));
            }
            return Ok(Json(
                json!({"accepted":true,"request_id":request_id,"status":prior["status"]}),
            ));
        }
        Some((request_id, text, follow_up))
    } else {
        None
    };
    let (session, identity) = {
        let jobs = app.chat_jobs.lock().await;
        let job = jobs.get(&id).ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "No live Pi turn is available for this chat.",
            )
        })?;
        let session = job.live_session.clone().ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "This chat operation has no live input.",
            )
        })?;
        (session, Arc::clone(&job.preview))
    };
    if let Some((request_id, text, follow_up)) = tracked {
        if session != id {
            return Err(error(
                StatusCode::CONFLICT,
                "The managed Pi session changed. Send again when it is ready.",
            ));
        }
        app.engine
            .live_pi_input(
                &session,
                LivePiInput::Tracked {
                    request_id: request_id.clone(),
                    text,
                    follow_up,
                },
            )
            .await
            .map_err(|problem| error(StatusCode::CONFLICT, problem))?;
        return Ok(Json(
            json!({"accepted":true,"request_id":request_id,"status":"queued"}),
        ));
    }
    let (operation, message) = match input {
        ChatLiveInput::Steer { text, .. } => {
            let text = valid_live_text(&text)?;
            (LivePiInput::Steer(text.clone()), text)
        }
        ChatLiveInput::FollowUp { text, .. } => {
            let text = valid_live_text(&text)?;
            (LivePiInput::FollowUp(text.clone()), text)
        }
        ChatLiveInput::AbortRetry { retry_id } => {
            let cancellation = match retry_id {
                Some(retry_id) => app.engine.cancel_pi_retry(&session, &retry_id).await,
                None => {
                    app.engine
                        .live_pi_input(&session, LivePiInput::AbortRetry)
                        .await
                }
            };
            return cancellation
                .map(|_| Json(json!({"accepted":true})))
                .map_err(|problem| error(StatusCode::CONFLICT, problem));
        }
    };
    app.engine
        .live_pi_input(&session, operation)
        .await
        .map_err(|problem| error(StatusCode::CONFLICT, problem))?;
    let jobs = app.chat_jobs.lock().await;
    if jobs
        .get(&id)
        .is_none_or(|job| Arc::ptr_eq(&job.preview, &identity))
    {
        let mut data = app.data.lock().await;
        if let Some(chat) = data.chats.iter_mut().find(|chat| chat.id == id) {
            add_message(chat, "You", message, None);
            if let Err(problem) = persist(&app, &mut data) {
                eprintln!("Could not record live Pi input: {}", problem.kind());
            }
        }
    }
    Ok(Json(json!({"accepted":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct CancelRunRetry {
    retry_id: String,
}

pub(super) async fn run_retry(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    if !app.data.lock().await.runs.iter().any(|run| run.id == id) {
        return Err(error(StatusCode::NOT_FOUND, "Run not found."));
    }
    Ok(Json(json!({"retry":app.engine.pi_retry_status(&id)})))
}

pub(super) async fn cancel_run_retry(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<CancelRunRetry>,
) -> ResultJson {
    origin(&app, &headers)?;
    if !app.jobs.lock().await.contains_key(&id) {
        return Err(error(
            StatusCode::CONFLICT,
            "No live run is available for this retry.",
        ));
    }
    app.engine
        .cancel_pi_retry(&id, &input.retry_id)
        .await
        .map_err(|problem| error(StatusCode::CONFLICT, problem))?;
    Ok(Json(json!({"accepted":true})))
}

fn valid_live_text(text: &str) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    let text = text.trim();
    if text.is_empty() || text.len() > 4000 || text.contains('\0') {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a live instruction under 4 KB.",
        ));
    }
    Ok(text.into())
}

pub(super) async fn diagnostics(State(app): State<Arc<App>>) -> ResultJson {
    let last_run_turn = {
        let workspace = app.data.lock().await;
        workspace
            .runs
            .iter()
            .flat_map(|run| &run.context_usage)
            .filter_map(|sample| Some((sample.get("observed_at_ms")?.as_u64()?, sample)))
            .max_by_key(|(time, _)| *time)
            .map(|(time, sample)| {
                // Reparse imported workspace data before including it in a shareable report.
                let settings = sample.get("runtime_settings").and_then(|value| {
                    serde_json::from_value::<tiller_providers::ObservedPiSettings>(value.clone())
                        .ok()
                });
                json!({"observed_at_ms":time, "settings":settings})
            })
    };
    let (gpt, claude) = tokio::join!(app.engine.ready("GPT"), app.engine.ready("Claude"));
    Ok(Json(json!({
        "schema":1,
        "tiller_version": env!("CARGO_PKG_VERSION"),
        "tiller_commit": option_env!("TILLER_BUILD_ID").filter(|id| !id.is_empty()),
        "pi_version":app.engine.bundled_settings_reference().map(|(version,_)|version),
        "bundled_runtime":app.engine.has_native_runtime(),
        "parked_pi_workers":app.engine.parked_pi_workers(),
        "subscriptions":{"gpt":gpt,"claude":claude},
        "last_run_turn":last_run_turn,
        "last_inventory":app.engine.pi_diagnostic_summary()
    })))
}

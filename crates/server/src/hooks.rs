use super::*;
use std::io::Write;
#[derive(Serialize, Deserialize)]
struct Hook {
    name: String,
    event: String,
    kind: String,
    body: String,
    enabled: bool,
    tool: Option<String>,
}
#[derive(Serialize, Deserialize, Default)]
pub(super) struct Registry {
    hooks: Vec<Hook>,
}
pub(super) async fn list(State(app): State<Arc<App>>) -> ResultJson {
    let config: Registry = match fs::read(app.runtime.join("hooks.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => Registry::default(),
        Err(e) => return Err(error(StatusCode::CONFLICT, e.to_string())),
    };
    let mut history = vec![];
    if let Ok(mut f) = fs::File::open(app.runtime.join("hooks.json.jsonl")) {
        use std::io::{Read, Seek, SeekFrom};
        let size = f.metadata().map(|m| m.len()).unwrap_or(0);
        let mut tail = vec![];
        let _ = f.seek(SeekFrom::Start(size.saturating_sub(32768)));
        let _ = f.take(32768).read_to_end(&mut tail);
        history.extend(
            String::from_utf8_lossy(&tail)
                .lines()
                .rev()
                .take(25)
                .filter_map(|s| serde_json::from_str::<Value>(s).ok()),
        );
    }
    Ok(Json(json!({"hooks":config.hooks,"history":history})))
}
pub(super) async fn save_hooks(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(config): Json<Registry>,
) -> ResultJson {
    origin(&app, &headers)?;
    if config.hooks.len() > 48
        || config.hooks.iter().any(|h| {
            h.name.trim().is_empty()
                || h.name.len() > 80
                || h.body.trim().is_empty()
                || h.body.len() > 8000
                || tiller_channel::private(&h.body)
                || ![
                    "SessionStart",
                    "UserPromptSubmit",
                    "PreToolUse",
                    "PostToolUse",
                    "PostToolUseFailure",
                    "PreCompact",
                    "PostCompact",
                    "Stop",
                    "Notification",
                    "PermissionRequest",
                ]
                .contains(&h.event.as_str())
                || !["command", "prompt", "agent"].contains(&h.kind.as_str())
        })
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter valid hook names, events and credential-free content.",
        ));
    }
    let write = || -> io::Result<()> {
        let mut f = tempfile::NamedTempFile::new_in(&app.runtime)?;
        serde_json::to_writer_pretty(&mut f, &config)?;
        f.flush()?;
        f.as_file().sync_all()?;
        f.persist(app.runtime.join("hooks.json"))?;
        Ok(())
    };
    write().map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    list(State(app)).await
}

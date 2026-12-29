//! Edit one runtime option in the registered project's Pi settings, preserving other keys.
use super::*;
#[cfg(target_os = "linux")]
#[path = "pi_project_options_linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "pi_project_options_macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "pi_project_options_windows.rs"]
mod platform;

#[derive(Deserialize)]
pub(super) struct Change {
    key: String,
    model: Option<String>,
    // An inspect request has no version. Null on a versioned request resets the selected field.
    version: Option<String>,
    value: Option<Value>,
}

fn location(change: &Change) -> Result<Vec<String>, String> {
    let key = change.key.as_str();
    if let Some(model) = &change.model {
        if !matches!(
            key,
            "compaction.reserveTokens" | "compaction.keepRecentTokens"
        ) || model.len() > 200
            || !model.contains('/')
            || !model.bytes().all(tiller_providers::model_id_byte)
        {
            return Err(
                "Choose a model-specific compaction budget and a provider/model ID.".into(),
            );
        }
        return Ok(vec![
            "compaction".into(),
            "modelOverrides".into(),
            model.clone(),
            key.split('.').next_back().unwrap().into(),
        ]);
    }
    if !matches!(
        key,
        "compaction.enabled"
            | "compaction.reserveTokens"
            | "compaction.keepRecentTokens"
            | "retry.enabled"
            | "retry.maxRetries"
            | "retry.baseDelayMs"
            | "retry.maxAgentDelayMs"
            | "retry.provider.maxRetries"
            | "retry.provider.timeoutMs"
            | "retry.provider.maxRetryDelayMs"
            | "transport"
            | "httpIdleTimeoutMs"
            | "websocketConnectTimeoutMs"
    ) {
        return Err("This setting has no project runtime control.".into());
    }
    Ok(key.split('.').map(str::to_owned).collect())
}

fn change_field(doc: &mut Value, path: &[String], value: Option<&Value>) -> Result<(), String> {
    let Some((key, rest)) = path.split_first() else {
        return Err("Missing setting name.".into());
    };
    let obj = doc
        .as_object_mut()
        .ok_or("An existing settings section is not an object.")?;
    if rest.is_empty() {
        match value {
            Some(v) => {
                obj.insert(key.clone(), v.clone());
            }
            None => {
                obj.remove(key);
            }
        }
    } else if value.is_some() || obj.contains_key(key) {
        change_field(obj.entry(key).or_insert_with(|| json!({})), rest, value)?;
    }
    Ok(())
}

fn edit(root: &FsPath, change: Change) -> Result<Value, String> {
    let path = location(&change)?;
    let value = change.value.as_ref();
    if change.version.is_some() && value.is_some() {
        let mut probe = json!({});
        change_field(&mut probe, &path, value)?;
        serde_json::from_value::<tiller_providers::RuntimeOptions>(probe)
            .map_err(|_| "Invalid value for this Pi setting.")?
            .validate()?;
    }
    let dir = platform::open_folder(root, change.version.is_some() && value.is_some())
        .map_err(|e| e.to_string())?;
    let run = || -> Result<Value, String> {
        let (mut doc, version, mode) =
            platform::read_file(dir.as_ref()).map_err(|e| e.to_string())?;
        let mut selected = Some(&doc);
        for key in &path {
            selected = selected.and_then(|item| item.get(key));
        }
        let original = selected.cloned();
        if let Some(expected) = change.version.as_deref() {
            if version != expected {
                return Err(
                    "Project settings changed. Reopen the field to see the current value.".into(),
                );
            }
            if original.as_ref() != value {
                let dir = dir.as_ref().ok_or("Project settings folder is missing.")?;
                change_field(&mut doc, &path, value)?;
                platform::write_file(dir, &doc, &version, mode).map_err(|e| e.to_string())?;
            }
        }
        let (doc, version, _) = platform::read_file(dir.as_ref()).map_err(|e| e.to_string())?;
        let field = path.iter().try_fold(&doc, |obj, key| obj.get(key));
        Ok(json!({"value":field,"version":version}))
    };
    // Share Pi's proper-lockfile lock name with native project writers.
    let lock = dir.as_ref().filter(|_| change.version.is_some());
    if let Some(dir) = lock {
        platform::lock(dir).map_err(|_| "Project settings are busy or read-only. Try again.")?;
    }
    let result = run();
    if let Some(dir) = lock {
        platform::unlock(dir).map_err(|e| e.to_string())?;
    }
    result
}

pub(super) async fn field(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(change): Json<Change>,
) -> ResultJson {
    origin(&app, &headers)?;
    let root = super::pi_runtime::project_root(&app, &id).await?;
    tokio::task::spawn_blocking(move || edit(&root, change))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not open project settings.",
            )
        })?
        .map(Json)
        .map_err(|e| error(StatusCode::CONFLICT, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn field(version: Option<&str>, value: Option<Value>) -> Change {
        Change {
            key: "compaction.reserveTokens".into(),
            model: Some("test/model".into()),
            version: version.map(str::to_owned),
            value,
        }
    }
    #[test]
    fn edit_preserves_unrelated_options_and_rejects_stale_or_linked_settings() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let dir = root.as_path();
        assert_eq!(edit(dir, field(None, None)).unwrap()["version"], "absent");
        assert!(!dir.join(".pi").exists());
        let saved = edit(dir, field(Some("absent"), Some(json!(8000)))).unwrap();
        assert_eq!(saved["value"], 8000);
        let path = dir.join(".pi/settings.json");
        let mut original: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        original["custom_extension_option"] = json!("private-other-value");
        fs::write(&path, original.to_string()).unwrap();
        assert!(edit(dir, field(saved["version"].as_str(), Some(json!(9000)))).is_err());
        let current = edit(dir, field(None, None)).unwrap();
        assert!(!current.to_string().contains("private-other-value"));
        let reset = edit(dir, field(current["version"].as_str(), None)).unwrap();
        assert!(reset["value"].is_null());
        assert!(
            fs::read_to_string(&path)
                .unwrap()
                .contains("private-other-value")
        );
        assert!(edit(dir, field(reset["version"].as_str(), Some(json!(-1)))).is_err());
        fs::rename(&path, dir.join("outside")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("outside"), &path).unwrap();
        #[cfg(windows)]
        fs::hard_link(dir.join("outside"), &path).unwrap();
        assert!(edit(dir, field(None, None)).is_err());
    }
}

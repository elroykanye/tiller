//! Edit one runtime option in the registered project's Pi settings, preserving other keys.
use super::*;
use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Mode, OFlags, RenameFlags, ResolveFlags, mkdirat, openat2, renameat_with, unlinkat,
};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};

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
            || !model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"/_-.:".contains(&c))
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

fn open_folder(root: &FsPath, create: bool) -> io::Result<Option<OwnedFd>> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
    let base = openat2(
        rustix::fs::CWD,
        root,
        flags,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )?;
    if create {
        match mkdirat(&base, ".pi", Mode::RWXU) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(e.into()),
        }
    }
    match openat2(
        &base,
        ".pi",
        flags,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    ) {
        Ok(fd) => Ok(Some(fd)),
        Err(rustix::io::Errno::NOENT) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn read_file(dir: Option<&OwnedFd>) -> io::Result<(Value, String, Option<u32>)> {
    let missing = || (json!({}), "absent".to_string(), None);
    let Some(dir) = dir else { return Ok(missing()) };
    let fd = match openat2(
        dir,
        "settings.json",
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    ) {
        Err(rustix::io::Errno::NOENT) => return Ok(missing()),
        result => result?,
    };
    let file = fs::File::from(fd);
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > 1024 * 1024 {
        return Err(io::Error::other(
            "Expected a regular project settings file under 1 MiB.",
        ));
    }
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        return Err(io::Error::other("Project settings exceed 1 MiB."));
    }
    let doc = serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    Ok((
        doc,
        format!("{:x}", Sha256::digest(&bytes)),
        Some(meta.mode()),
    ))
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
    let dir = open_folder(root, change.version.is_some() && value.is_some())
        .map_err(|e| e.to_string())?;
    let run = || -> Result<Value, String> {
        let (mut doc, version, mode) = read_file(dir.as_ref()).map_err(|e| e.to_string())?;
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
                let name = format!(".tiller-settings-{}", Uuid::new_v4());
                if mode.is_some_and(|m| m & 0o222 == 0) {
                    return Err("Project settings are read-only.".into());
                }
                let fd = rustix::fs::openat(
                    dir,
                    name.as_str(),
                    OFlags::WRONLY | OFlags::EXCL | OFlags::CREATE | OFlags::CLOEXEC,
                    Mode::RUSR | Mode::WUSR,
                )
                .map_err(|e| e.to_string())?;
                let write = || -> io::Result<()> {
                    let mut file = fs::File::from(fd);
                    serde_json::to_writer_pretty(&mut file, &doc)?;
                    file.write_all(b"\n")?;
                    if let Some(mode) = mode {
                        file.set_permissions(fs::Permissions::from_mode(mode & 0o777))?;
                    }
                    file.sync_all()?;
                    if read_file(Some(dir))?.1 != version {
                        return Err(io::Error::other("Project settings changed while saving."));
                    }
                    renameat_with(
                        dir,
                        name.as_str(),
                        dir,
                        "settings.json",
                        if mode.is_none() {
                            RenameFlags::NOREPLACE
                        } else {
                            RenameFlags::empty()
                        },
                    )?;
                    rustix::fs::fsync(dir)?;
                    Ok(())
                };
                if let Err(e) = write() {
                    let _ = unlinkat(dir, name.as_str(), AtFlags::empty());
                    return Err(e.to_string());
                }
            }
        }
        let (doc, version, _) = read_file(dir.as_ref()).map_err(|e| e.to_string())?;
        let field = path.iter().try_fold(&doc, |obj, key| obj.get(key));
        Ok(json!({"value":field,"version":version}))
    };
    // Share Pi's proper-lockfile lock name with native project writers.
    let lock = dir.as_ref().filter(|_| change.version.is_some());
    if let Some(dir) = lock {
        mkdirat(dir, "settings.json.lock", Mode::RWXU)
            .map_err(|_| "Project settings are busy or read-only. Try again.")?;
    }
    let result = run();
    if let Some(dir) = lock {
        unlinkat(dir, "settings.json.lock", AtFlags::REMOVEDIR).map_err(|e| e.to_string())?;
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
        let dir = project.path();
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
        std::os::unix::fs::symlink(dir.join("outside"), path).unwrap();
        assert!(edit(dir, field(None, None)).is_err());
    }
}

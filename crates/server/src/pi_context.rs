use super::{App, ResultJson, error, origin};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
use serde_json::json;
use std::{
    fs,
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::Path as FsPath,
    sync::Arc,
};
use tiller_providers::{PiRequest, Response};
use uuid::Uuid;

const RETAINED: usize = 64;
const MAX_FILE: u64 = 4 * 1024 * 1024;

pub(super) fn retain(app: &App, response: &mut Response) {
    if response.assembly.is_empty() || !app.private_connector_host {
        return;
    }
    let Some(usage) = &mut response.context else {
        return;
    };
    let _capture = app
        .context_storage
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Ok(id) = write(&app.runtime.join("pi-context"), &response.assembly) {
        usage.capture_id = Some(id.to_string());
    }
}

fn write(directory: &FsPath, assembly: &[PiRequest]) -> io::Result<Uuid> {
    match fs::create_dir(directory) {
        Ok(()) => (),
        Err(problem)
            if problem.kind() == io::ErrorKind::AlreadyExists
                && fs::symlink_metadata(directory)?.is_dir() =>
        {
            ()
        }
        Err(problem) => return Err(problem),
    }
    let id = Uuid::new_v4();
    let target = directory.join(format!("{id}.json"));
    let file = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(file.as_file(), assembly)?;
    if file.as_file().metadata()?.len() > MAX_FILE {
        return Err(io::Error::other("Pi context exceeds the capture limit"));
    }
    file.as_file().sync_all()?;
    file.persist_noclobber(&target)
        .map_err(|error| error.error)?;
    let _ = fs::File::open(directory).and_then(|directory| directory.sync_all());
    prune(directory, &target);
    Ok(id)
}

fn prune(directory: &FsPath, newest: &FsPath) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let mut old = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            if path == newest || path.extension()?.to_str()? != "json" {
                return None;
            }
            Uuid::parse_str(path.file_stem()?.to_str()?).ok()?;
            let modified = entry.metadata().ok()?.modified().ok()?;
            Some((modified, path))
        })
        .collect::<Vec<_>>();
    old.sort_unstable();
    let discard = old.len().saturating_sub(RETAINED - 1);
    for (_, path) in old.into_iter().take(discard) {
        let _ = fs::remove_file(path);
    }
}

fn read(path: &FsPath) -> io::Result<Vec<PiRequest>> {
    let file: fs::File = openat2(
        CWD,
        path,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )?
    .into();
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > MAX_FILE || metadata.nlink() != 1 {
        return Err(io::Error::other("Invalid Pi context capture"));
    }
    Ok(serde_json::from_reader(file.take(MAX_FILE + 1))?)
}

pub(super) async fn inspect(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    let missing = || {
        error(
            StatusCode::NOT_FOUND,
            "This Pi context snapshot is no longer available.",
        )
    };
    let id = Uuid::parse_str(&id).map_err(|_| missing())?;
    let path = app.runtime.join("pi-context").join(format!("{id}.json"));
    let requests = tokio::task::spawn_blocking(move || read(&path))
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(missing)?;
    Ok(Json(json!({"requests":requests})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use tiller_providers::PiMessage;

    #[test]
    fn retains_only_bounded_owner_snapshots_and_rejects_linked_files() {
        let workspace = tempfile::tempdir().unwrap();
        let directory = workspace.path().join("pi-context");
        let request = PiRequest {
            request: 1,
            model: Some("fixture".into()),
            provider: None,
            omitted_messages: 0,
            observations: None,
            messages: vec![PiMessage {
                role: "system".into(),
                text: "Local fixture".into(),
                truncated: false,
            }],
        };
        let mut latest = Uuid::nil();
        for _ in 0..=RETAINED {
            latest = write(&directory, std::slice::from_ref(&request)).unwrap();
        }
        assert_eq!(fs::read_dir(&directory).unwrap().count(), RETAINED);
        let latest = directory.join(format!("{latest}.json"));
        assert_eq!(read(&latest).unwrap()[0].messages[0].text, "Local fixture");
        assert_eq!(fs::metadata(&latest).unwrap().mode() & 0o777, 0o600);
        let alias = directory.join("alias.json");
        symlink(&latest, &alias).unwrap();
        assert!(read(&alias).is_err());
    }
}

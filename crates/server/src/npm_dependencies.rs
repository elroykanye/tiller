use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use tiller_integrations::npm_registry;

const LOCKFILE_LIMIT: u64 = 8 * 1024 * 1024;
const DOWNLOAD_LIMIT: usize = 512 * 1024 * 1024;
const INSTALL: &str = "npm ci --offline --no-audit --ignore-scripts";

pub(super) async fn prepare(
    project: rustix::fd::OwnedFd,
    session: &Path,
    folder: Option<&str>,
) -> Result<Value, String> {
    let lock = super::project::read_file_on_mount(
        project,
        "package-lock.json",
        LOCKFILE_LIMIT,
        "The npm lockfile exceeds 8 MiB.",
    )?;
    let command = |install: String| match folder {
        Some(id) => format!("(cd /roots/{id} && {install})"),
        None => install,
    };
    let archives = npm_registry::locked_archives(&lock)?;
    if archives.is_empty() {
        return Ok(json!({"archives":0,"command":command(INSTALL.into())}));
    }
    let count = archives.len();
    let batch = format!("{:x}", Sha256::digest(&lock));
    let mut downloads = session.join("npm-downloads");
    if let Some(id) = folder {
        downloads.push(id);
    }
    fs::create_dir_all(&downloads)
        .map_err(|_| "Could not create the session's npm download folder.")?;
    let destination = downloads.join(&batch);
    if !destination
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_dir())
    {
        // Publish only the complete, integrity-checked batch. Stopping the tool
        // or retrying while it is in progress cannot expose partial archives.
        let staging =
            tempfile::tempdir_in(session).map_err(|_| "Could not prepare npm archives.")?;
        let client = npm_registry::client().await?;
        let mut pending = archives.into_iter();
        let mut transfers = tokio::task::JoinSet::new();
        let mut bytes = 0;
        loop {
            while transfers.len() < 4 {
                let Some(archive) = pending.next() else { break };
                let client = client.clone();
                transfers.spawn(async move {
                    let body = npm_registry::download(&client, &archive).await?;
                    Ok::<_, String>((archive.file_name(), body))
                });
            }
            let Some(transfer) = transfers.join_next().await else {
                break;
            };
            let (name, body) = transfer.map_err(|_| "The npm download was interrupted.")??;
            bytes += body.len();
            if bytes > DOWNLOAD_LIMIT {
                return Err("The locked npm archives exceed a combined 512 MiB.".into());
            }
            tokio::fs::write(staging.path().join(name), body)
                .await
                .map_err(|_| "Could not save the npm archive.")?;
        }
        use rustix::fs::{CWD, RenameFlags, renameat_with};
        match renameat_with(
            CWD,
            staging.path(),
            CWD,
            &destination,
            RenameFlags::NOREPLACE,
        ) {
            Ok(()) => {}
            Err(rustix::io::Errno::EXIST)
                if destination
                    .symlink_metadata()
                    .is_ok_and(|metadata| metadata.is_dir()) => {}
            Err(_) => {
                return Err("Could not publish the verified npm archives to the session.".into());
            }
        }
    }
    let scope = folder.map(|id| format!("{id}/")).unwrap_or_default();
    Ok(json!({"archives":count,"command":command(format!(
        "npm cache add --offline /tiller-packages/{scope}{batch}/*.tgz && {INSTALL}"
    ))}))
}

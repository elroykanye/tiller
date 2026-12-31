//! Versioned, offline, private installation of the pinned Vince and Python archives.
use flate2::read::GzDecoder;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

const PYTHON: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/tiller-private-python.tar.gz"));
const MANIFEST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/tiller-vince-manifest.json"));
const GATE: &[u8] = include_bytes!("../vince/vince-gate-0.15.2.zip");
const GATE_SHA: &str = "957b434b800808c773212d989ffac92b15b7688c57bac8831d657743fc3a3cfe";
const VERSION_PREFIX: &str = "vince-0.15.2-python-3.12.16-";

fn failure(message: &str) -> io::Error {
    io::Error::other(message.to_owned())
}

fn private_dir(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta)
            if meta.file_type().is_dir()
                && meta.uid() == unsafe { libc::geteuid() }
                && meta.mode() & 0o077 == 0 =>
        {
            Ok(())
        }
        Ok(_) => Err(failure(
            "A managed Vince folder is not a private owned directory.",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::DirBuilder::new().mode(0o700).create(path)
        }
        Err(e) => Err(e),
    }
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && Path::new(name)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
}

fn manifest(bytes: &[u8]) -> io::Result<BTreeMap<String, Value>> {
    let entries: BTreeMap<String, Value> =
        serde_json::from_slice(bytes).map_err(io::Error::other)?;
    if entries.is_empty()
        || entries.keys().any(|name| {
            !safe_name(name) || !(name.starts_with("python/") || name.starts_with("gate/"))
        })
    {
        return Err(failure("Invalid bundled Vince manifest."));
    }
    Ok(entries)
}

fn verify_file(path: &Path, item: &Value) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    match item["kind"].as_str() {
        Some("symlink") if metadata.file_type().is_symlink() => {
            if fs::read_link(path)?.to_str() != item["target"].as_str() {
                return Err(failure("A managed runtime link changed."));
            }
        }
        Some("file") if metadata.file_type().is_file() => {
            if Some(metadata.len()) != item["size"].as_u64() {
                return Err(failure("A managed runtime file changed."));
            }
            let mut file = fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)?;
            let mut hash = Sha256::new();
            let mut buffer = [0u8; 64 * 1024];
            loop {
                let n = file.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                hash.update(&buffer[..n]);
            }
            if Some(format!("{:x}", hash.finalize()).as_str()) != item["sha256"].as_str() {
                return Err(failure("A managed runtime file failed verification."));
            }
        }
        _ => return Err(failure("A managed runtime entry has the wrong type.")),
    }
    Ok(())
}

fn verify_dir(
    root: &Path,
    relative: &Path,
    entries: &BTreeMap<String, Value>,
    prefix: &str,
    seen: &mut BTreeSet<String>,
) -> io::Result<()> {
    for entry in fs::read_dir(root.join(relative))? {
        let entry = entry?;
        let rel = relative.join(entry.file_name());
        let name = rel
            .to_str()
            .ok_or_else(|| failure("Invalid managed runtime path."))?;
        let meta = fs::symlink_metadata(entry.path())?;
        if meta.file_type().is_dir() {
            verify_dir(root, &rel, entries, prefix, seen)?;
        } else {
            if !name.starts_with(prefix) {
                return Err(failure("Unexpected managed runtime entry."));
            }
            verify_file(
                &entry.path(),
                entries
                    .get(name)
                    .ok_or_else(|| failure("Unexpected managed runtime file."))?,
            )?;
            seen.insert(name.to_owned());
        }
    }
    Ok(())
}

fn verify_tree(root: &Path, entries: &BTreeMap<String, Value>, prefix: &str) -> io::Result<()> {
    let folder = prefix.trim_end_matches('/');
    let metadata = fs::symlink_metadata(root.join(folder))?;
    if !metadata.file_type().is_dir() {
        return Err(failure("Managed runtime folder changed."));
    }
    let mut seen = BTreeSet::new();
    verify_dir(root, Path::new(folder), entries, prefix, &mut seen)?;
    for name in entries.keys().filter(|name| name.starts_with(prefix)) {
        if !seen.contains(name) {
            return Err(failure("A managed runtime entry is missing."));
        }
    }
    Ok(())
}

fn verified(root: &Path, entries: &BTreeMap<String, Value>) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_name() != "python" && entry.file_name() != "gate" {
            return Err(failure("Unexpected managed runtime root entry."));
        }
    }
    verify_tree(root, entries, "python/")?;
    verify_tree(root, entries, "gate/")?;
    let python = root.join("python/bin/python3.12");
    if fs::metadata(python)?.permissions().mode() & 0o111 == 0 {
        return Err(failure("Bundled Python is not executable."));
    }
    Ok(())
}

/// The marker is replaced only after the complete new version has verified; previous versions are retained.
pub fn install(profile: &Path) -> io::Result<PathBuf> {
    install_from(profile, PYTHON, GATE, MANIFEST)
}

fn install_from(
    profile: &Path,
    python_archive: &[u8],
    gate_archive: &[u8],
    manifest_bytes: &[u8],
) -> io::Result<PathBuf> {
    let profile = profile.canonicalize()?;
    let root = profile.join("managed-vince");
    private_dir(&root)?;
    private_dir(&root.join("store"))?;
    let releases = root.join("releases");
    private_dir(&releases)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(libc::O_NOFOLLOW)
        .open(root.join("install.lock"))?;
    lock.lock()?;
    let entries = manifest(manifest_bytes)?;
    let active = root.join("active");
    let mut current_marker = String::new();
    let current = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&active)
        .and_then(|file| file.take(257).read_to_string(&mut current_marker));
    if current.is_ok() {
        let name = current_marker;
        let name = name.trim();
        if name.len() <= 256 && name.starts_with(VERSION_PREFIX) && safe_name(name) {
            let current = releases.join(name);
            if fs::symlink_metadata(&current).is_ok_and(|meta| {
                meta.file_type().is_dir()
                    && meta.uid() == unsafe { libc::geteuid() }
                    && meta.mode() & 0o077 == 0
            }) && verified(&current, &entries).is_ok()
            {
                return Ok(current);
            }
        }
    }
    if format!("{:x}", Sha256::digest(gate_archive)) != GATE_SHA {
        return Err(failure("Bundled Vince archive failed verification."));
    }
    let stage = tempfile::Builder::new()
        .prefix(".vince-stage-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(&releases)?;
    let mut python_tar = tar::Archive::new(GzDecoder::new(python_archive));
    for entry in python_tar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let name = path
            .to_str()
            .ok_or_else(|| failure("Invalid Python archive path."))?;
        if name.starts_with("python/lib/python3.12/site-packages/")
            || matches!(
                name,
                "python/bin/pip" | "python/bin/pip3" | "python/bin/pip3.12"
            )
        {
            continue;
        }
        if !entry.unpack_in(stage.path())? {
            return Err(failure("Unsafe Python archive path."));
        }
    }
    verify_tree(stage.path(), &entries, "python/")?;
    let archive = stage.path().join("gate.zip");
    fs::write(&archive, gate_archive)?;
    let gate = stage.path().join("gate");
    let python = stage.path().join("python/bin/python3.12");
    let status = Command::new(python)
        .env_clear()
        .env("HOME", stage.path())
        .env("PATH", "")
        .args([
            "-I",
            "-S",
            "-B",
            "-c",
            "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])",
        ])
        .arg(&archive)
        .arg(&gate)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if !status.success() {
        return Err(failure("Could not unpack the verified Vince archive."));
    }
    fs::remove_file(archive)?;
    verified(stage.path(), &entries)?;
    let suffix = stage
        .path()
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| failure("Invalid staging name."))?;
    let name = format!(
        "{VERSION_PREFIX}{}",
        suffix.trim_start_matches(".vince-stage-")
    );
    let installed = releases.join(&name);
    if installed.exists() {
        return Err(failure("Managed Vince version already exists."));
    }
    fs::rename(stage.path(), &installed)?;
    let mut marker = tempfile::NamedTempFile::new_in(&root)?;
    writeln!(marker, "{name}")?;
    marker.as_file().sync_all()?;
    marker.persist(&active).map_err(|e| e.error)?;
    fs::File::open(&root)?.sync_all()?;
    Ok(installed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_offline_and_keeps_the_previous_version_on_failure() {
        let profile = tempfile::tempdir().unwrap();
        fs::write(profile.path().join("unrelated-ledger"), b"untouched").unwrap();
        let first = install(profile.path()).unwrap();
        verified(&first, &manifest(MANIFEST).unwrap()).unwrap();
        assert_eq!(install(profile.path()).unwrap(), first);
        let marker = profile.path().join("managed-vince/active");
        let before = fs::read(&marker).unwrap();
        fs::write(first.join("gate/VERSION"), b"tampered").unwrap();
        assert!(install_from(profile.path(), PYTHON, b"invalid archive", MANIFEST).is_err());
        assert_eq!(fs::read(&marker).unwrap(), before);
        assert!(first.is_dir());
        let repaired = install(profile.path()).unwrap();
        assert_ne!(repaired, first);
        assert!(first.is_dir());
        assert_eq!(
            fs::read(profile.path().join("unrelated-ledger")).unwrap(),
            b"untouched"
        );
        assert!(repaired.join("python/bin/python3.12").is_file());
        assert!(repaired.join("gate/scripts/mcp_server.py").is_file());
        let output = Command::new(repaired.join("python/bin/python3.12"))
            .env_clear()
            .env("PATH", "/nonexistent")
            .env("HOME", profile.path())
            .args([
                "-I",
                "-S",
                "-B",
                "-c",
                "import sys; print(sys.version_info[:2])",
            ])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "(3, 12)");
        let scripts = repaired.join("gate/scripts");
        let mut gate = Command::new(repaired.join("python/bin/python3.12"))
            .env_clear()
            .env("PATH", "/nonexistent")
            .env("HOME", profile.path())
            .args([
                "-I", "-S", "-B", "-c",
                "import runpy,sys; sys.path.insert(0,sys.argv[1]); runpy.run_path(sys.argv[2],run_name='__main__')",
            ])
            .arg(&scripts)
            .arg(scripts.join("mcp_server.py"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        gate.stdin
            .take()
            .unwrap()
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n")
            .unwrap();
        let output = gate.wait_with_output().unwrap();
        assert!(output.status.success());
        let result: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert!(
            result["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"] == "vince_project_context")
        );
        fs::remove_file(repaired.join("gate/VERSION")).unwrap();
        assert!(verified(&repaired, &manifest(MANIFEST).unwrap()).is_err());
    }
}

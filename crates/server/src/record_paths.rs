//! Project-adjacent continuity records. Migration never deletes the legacy copy.
use super::*;

#[cfg(unix)]
fn directory_identity(path: &FsPath) -> io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() {
        return Err(io::Error::other("Expected a directory"));
    }
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(windows)]
fn directory_identity(path: &FsPath) -> io::Result<(u64, u64)> {
    let (volume, index) = tiller_native_sessions::windows_private_dir::directory_identity(path)?;
    Ok((u64::from(volume), index))
}

#[cfg(unix)]
fn create_private_directory(path: &FsPath) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new().mode(0o700).create(path)
}

#[cfg(windows)]
fn create_private_directory(path: &FsPath) -> io::Result<()> {
    tiller_native_sessions::windows_private_dir::create_new(path).map(drop)
}

fn key(project: &str) -> String {
    format!("{:x}", Sha256::digest(project.as_bytes()))
}
fn legacy(runtime: &FsPath, project: &str) -> PathBuf {
    runtime.join("continuity").join(key(project))
}
fn pointer(runtime: &FsPath, project: &str) -> PathBuf {
    runtime
        .join("record-locations")
        .join(format!("{}.json", key(project)))
}
fn marker(path: &FsPath) -> io::Result<Value> {
    let marker_path = path.join(".tiller-records.json");
    let bytes = tiller_native_sessions::read_single_link_limited(&marker_path, 4096)
        .map_err(|_| io::Error::other("The project records marker is invalid"))?;
    Ok(serde_json::from_slice(&bytes)?)
}

pub(super) fn resolve(runtime: &FsPath, project: &str) -> io::Result<PathBuf> {
    let location = pointer(runtime, project);
    let bytes = match tiller_native_sessions::read_single_link_limited(&location, 4096) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(legacy(runtime, project)),
        Err(_) => return Err(io::Error::other("The records location pointer is invalid")),
    };
    let value: Value = serde_json::from_slice(&bytes)?;
    let path = FsPath::new(
        value["path"]
            .as_str()
            .ok_or_else(|| io::Error::other("Invalid record location"))?,
    );
    let meta = fs::symlink_metadata(path)?;
    let identity = directory_identity(path)?;
    if !path.is_absolute()
        || !meta.is_dir()
        || path.canonicalize()? != path
        || value["project"] != project
        || value["device"].as_u64() != Some(identity.0)
        || value["inode"].as_u64() != Some(identity.1)
    {
        return Err(io::Error::other(
            "The project records folder changed or is unavailable",
        ));
    }
    let marker = marker(path)?;
    if marker["project"] != project || marker["id"] != value["id"] {
        return Err(io::Error::other(
            "The project records folder identity changed",
        ));
    }
    Ok(path.to_path_buf())
}

fn git_root(path: &FsPath) -> Option<PathBuf> {
    #[cfg(unix)]
    let mut command = {
        let mut command = std::process::Command::new("/usr/bin/git");
        command
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", "/nonexistent")
            .env("GIT_CONFIG_GLOBAL", "/dev/null");
        command
    };
    #[cfg(windows)]
    let mut command = {
        let paths: Vec<_> = std::env::split_paths(&std::env::var_os("PATH")?)
            .filter(|directory| directory.is_absolute())
            .collect();
        let git = paths
            .iter()
            .map(|directory| directory.join("git.exe"))
            .find(|candidate| candidate.is_file())?
            .canonicalize()
            .ok()?;
        let mut command = std::process::Command::new(git);
        command
            .env_clear()
            .env("PATH", std::env::join_paths(paths).ok()?)
            .env("GIT_CONFIG_GLOBAL", "NUL");
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
        command
    };
    let out = command
        .arg("-C")
        .arg(path)
        .args(["rev-parse", "--show-toplevel"])
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    PathBuf::from(
        std::str::from_utf8(&out.stdout)
            .ok()?
            .trim_end_matches(['\r', '\n']),
    )
    .canonicalize()
    .ok()
}

fn copy_missing(source: &FsPath, destination: &FsPath) -> io::Result<()> {
    let entries = match fs::read_dir(source) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        if name == "registry.lock" {
            continue;
        }
        let name_text = name.to_string_lossy().to_ascii_lowercase();
        if name_text == ".secrets"
            || name_text.starts_with(".env")
            || name_text == "credentials.json"
            || name_text == "auth.json"
        {
            return Err(io::Error::other(
                "Protected content in legacy records prevented migration",
            ));
        }
        let source = entry.path();
        let target = destination.join(&name);
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err(io::Error::other(
                "A legacy record is a symlink; migration was stopped",
            ));
        }
        if let Ok(existing) = fs::symlink_metadata(&target)
            && (existing.is_symlink()
                || (kind.is_dir() && !existing.is_dir())
                || (kind.is_file()
                    && tiller_native_sessions::read_single_link_limited(&target, 16 * 1024 * 1024)
                        .is_err()))
        {
            return Err(io::Error::other(
                "The destination contains an unexpected file or symlink",
            ));
        }
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
            copy_missing(&source, &target)?;
        } else if kind.is_file() {
            let bytes = tiller_native_sessions::read_single_link_limited(&source, 16 * 1024 * 1024)
                .map_err(|_| {
                    io::Error::other("A legacy record is linked or too large to migrate safely")
                })?;
            if target.exists() {
                if tiller_native_sessions::read_single_link_limited(&target, 16 * 1024 * 1024)?
                    != bytes
                {
                    return Err(io::Error::other(
                        "Existing project records differ from the legacy copy",
                    ));
                }
            } else {
                continuity::atomic(&target, &bytes)?;
            }
        } else {
            return Err(io::Error::other("Unsupported file in legacy records"));
        }
    }
    Ok(())
}

/// Only a verified Git root whose parent is outside any Git repo is moved.
/// Non-Git or nested projects keep their existing private-runtime location.
pub(super) fn ensure(runtime: &FsPath, project: &str, root: &FsPath) -> io::Result<PathBuf> {
    match fs::symlink_metadata(pointer(runtime, project)) {
        Ok(_) => return resolve(runtime, project),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    let Some(parent) = root.parent() else {
        return Ok(legacy(runtime, project));
    };
    if git_root(root).as_deref() != Some(root) || git_root(parent).is_some() {
        return Ok(legacy(runtime, project));
    }
    let folder = parent.join(format!(".tiller-records-{}", &key(project)[..16]));
    if !folder.exists() {
        create_private_directory(&folder)?;
        let marker = json!({"version":1,"project":project,"id":Uuid::new_v4().to_string()});
        continuity::atomic(
            &folder.join(".tiller-records.json"),
            &serde_json::to_vec(&marker)?,
        )?;
    }
    let meta = fs::symlink_metadata(&folder)?;
    if !meta.is_dir() || folder.canonicalize()? != folder {
        return Err(io::Error::other(
            "The project records location is not a real folder",
        ));
    }
    let marker = marker(&folder)?;
    if marker["project"] != project || Uuid::parse_str(marker["id"].as_str().unwrap_or("")).is_err()
    {
        return Err(io::Error::other(
            "The project records location belongs to something else",
        ));
    }
    copy_missing(&legacy(runtime, project), &folder)?;
    let (device, inode) = directory_identity(&folder)?;
    let record = json!({"version":1,"project":project,"path":folder,"device":device,"inode":inode,"id":marker["id"]});
    continuity::atomic(&pointer(runtime, project), &serde_json::to_vec(&record)?)?;
    resolve(runtime, project)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrates_without_deleting_and_refuses_a_replaced_folder() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("repo");
        let runtime = root.path().join("runtime");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&runtime).unwrap();
        let project = project.canonicalize().unwrap();
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&project)
                .status()
                .unwrap()
                .success()
        );
        let old = legacy(&runtime, "project");
        fs::create_dir_all(old.join("notes")).unwrap();
        fs::write(old.join("notes/a.md"), "saved").unwrap();
        let folder = ensure(&runtime, "project", &project).unwrap();
        assert_eq!(folder.parent(), project.parent());
        assert!(!folder.starts_with(&project));
        assert_eq!(fs::read(folder.join("notes/a.md")).unwrap(), b"saved");
        assert_eq!(fs::read(old.join("notes/a.md")).unwrap(), b"saved");
        let other = root.path().join("replacement");
        fs::rename(&folder, &other).unwrap();
        fs::create_dir(&folder).unwrap();
        assert!(resolve(&runtime, "project").is_err());
    }
    #[test]
    fn nested_projects_and_protected_legacy_files_fail_safe() {
        let root = tempfile::tempdir().unwrap();
        let parent = root.path().join("outer");
        let nested = parent.join("nested");
        let runtime = root.path().join("runtime");
        fs::create_dir(&parent).unwrap();
        fs::create_dir(&nested).unwrap();
        fs::create_dir(&runtime).unwrap();
        let parent = parent.canonicalize().unwrap();
        let nested = nested.canonicalize().unwrap();
        for dir in [&parent, &nested] {
            assert!(
                std::process::Command::new("git")
                    .args(["init", "-q"])
                    .current_dir(dir)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        assert_eq!(
            ensure(&runtime, "nested", &nested).unwrap(),
            legacy(&runtime, "nested")
        );
        let standalone = root.path().join("standalone");
        fs::create_dir(&standalone).unwrap();
        let standalone = standalone.canonicalize().unwrap();
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&standalone)
                .status()
                .unwrap()
                .success()
        );
        let old = legacy(&runtime, "protected");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("auth.json"), b"fixture").unwrap();
        assert!(ensure(&runtime, "protected", &standalone).is_err());
        assert!(!pointer(&runtime, "protected").exists());
        assert!(old.join("auth.json").is_file());
    }
}

//! Whether a Build turn changed the workspace, measured on the workspace itself rather than from Pi's tool events: a
//! file written by a shell command (sed -i, echo >) is a change even though no edit or write event reports it
//! (ChatGPT review of 646d515, 15 Dec).
use sha2::{Digest, Sha256};
use std::{fs, io, os::unix::fs::MetadataExt, path::Path, process::Command};

/// Files walked in a folder that is not a git repository before the digest gives up; a larger tree counts as changed.
const WALK_LIMIT: usize = 200_000;

/// A digest of the workspace's state, or None when it could not be measured. Callers treat None as "changed", so a
/// failure to measure never skips verification.
pub(super) fn digest(root: &Path) -> Option<String> {
    git_digest(root).or_else(|| walk_digest(root).ok().flatten())
}

/// Did the workspace change between two digests? Unknown on either side counts as changed.
pub(super) fn changed(before: &Option<String>, after: &Option<String>) -> bool {
    match (before, after) {
        (Some(a), Some(b)) => a != b,
        _ => true,
    }
}

fn stamp(hash: &mut Sha256, root: &Path, relative: &[u8]) {
    use std::os::unix::ffi::OsStrExt;
    hash.update(relative);
    match fs::symlink_metadata(root.join(std::ffi::OsStr::from_bytes(relative))) {
        Ok(meta) => hash.update(format!("\0{}\0{}\0{}\0", meta.len(), meta.mtime(), meta.mtime_nsec()).as_bytes()),
        Err(_) => hash.update(b"\0gone\0"),
    }
}

/// In a git repository: the porcelain status (every changed, staged and untracked path) and each listed path's size and
/// modification time, so a file already modified and changed again still moves the digest. Ignored files do not count.
fn git_digest(root: &Path) -> Option<String> {
    let output = Command::new("git")
        .args(["--no-pager", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"])
        .current_dir(root)
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(b"git\0");
    hash.update(&output.stdout);
    for entry in output.stdout.split(|b| *b == 0).filter(|e| e.len() > 3) {
        stamp(&mut hash, root, &entry[3..]);
    }
    Some(format!("{:x}", hash.finalize()))
}

/// Outside git: every file's relative path, size and modification time, in sorted order, without following links.
fn walk_digest(root: &Path) -> io::Result<Option<String>> {
    let mut files = Vec::new();
    let mut folders = vec![root.to_path_buf()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if entry.file_name() != ".git" {
                    folders.push(entry.path());
                }
            } else {
                files.push(entry.path());
                if files.len() > WALK_LIMIT {
                    return Ok(None);
                }
            }
        }
    }
    files.sort();
    let mut hash = Sha256::new();
    hash.update(b"walk\0");
    for file in files {
        use std::os::unix::ffi::OsStrExt;
        let relative = file.strip_prefix(root).unwrap_or(&file);
        stamp(&mut hash, root, relative.as_os_str().as_bytes());
    }
    Ok(Some(format!("{:x}", hash.finalize())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) {
        let ok = Command::new("git").args(args).current_dir(root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@example.test")
            .env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@example.test")
            .status().unwrap().success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn a_shell_written_file_changes_a_plain_folder() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.txt"), "one").unwrap();
        let before = digest(dir.path());
        assert!(!changed(&before, &digest(dir.path())), "reading changes nothing");
        // What `echo two > b.txt` does: no edit or write event, but a new file.
        fs::write(dir.path().join("b.txt"), "two").unwrap();
        assert!(changed(&before, &digest(dir.path())));
    }

    #[test]
    fn a_shell_edit_in_a_repository_is_seen_even_on_an_already_modified_file() {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        fs::write(dir.path().join("lib.rs"), "fn a() {}\n").unwrap();
        git(dir.path(), &["add", "."]);
        git(dir.path(), &["commit", "-qm", "start"]);
        let clean = digest(dir.path());
        assert!(!changed(&clean, &digest(dir.path())));
        // What `sed -i` does to a tracked file.
        fs::write(dir.path().join("lib.rs"), "fn b() {}\n").unwrap();
        let modified = digest(dir.path());
        assert!(changed(&clean, &modified));
        // Changed again, longer: still listed as modified by git, but its size and time move.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(dir.path().join("lib.rs"), "fn c() { let _ = 1; }\n").unwrap();
        assert!(changed(&modified, &digest(dir.path())));
    }

    #[test]
    fn an_unmeasured_workspace_counts_as_changed() {
        assert!(changed(&None, &Some("x".into())));
        assert!(changed(&Some("x".into()), &None));
        assert!(digest(Path::new("/nonexistent/tiller-workspace")).is_none());
    }
}

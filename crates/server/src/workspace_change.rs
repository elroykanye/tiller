//! Whether a Build turn changed the workspace, measured on the workspace itself rather than from Pi's tool events: a
//! file written by a shell command (sed -i, echo >) is a change even though no edit or write event reports it
//! (ChatGPT review of 646d515, 15 Dec).
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::{ffi::OsStrExt, fs::MetadataExt};
#[cfg(windows)]
use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
use std::{fs, io, path::Path};

fn hash_path(hash: &mut Sha256, path: &std::ffi::OsStr) {
    #[cfg(unix)]
    hash.update(path.as_bytes());
    #[cfg(windows)]
    {
        let units: Vec<u16> = path.encode_wide().collect();
        hash.update((units.len() as u64).to_le_bytes());
        for unit in units {
            hash.update(unit.to_le_bytes());
        }
    }
}

fn is_link(metadata: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        metadata.file_type().is_symlink()
    }
    #[cfg(windows)]
    {
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
}

fn hash_file_revision(hash: &mut Sha256, path: &Path, metadata: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        let _ = path;
        hash.update(
            format!(
                "\0{}\0{}.{}\0{}.{}\0",
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.ctime(),
                metadata.ctime_nsec()
            )
            .as_bytes(),
        );
        true
    }
    #[cfg(windows)]
    {
        let _ = metadata;
        let Some(stamp) = tiller_providers::filesystem_change_stamp(path) else {
            return false;
        };
        hash.update(stamp.as_bytes());
        true
    }
}

/// Entries walked before the digest gives up; a larger tree counts as changed.
const WALK_LIMIT: usize = 200_000;
/// Folder depth walked before the digest gives up; a deeper tree counts as changed.
const DEPTH_LIMIT: usize = 64;
/// Files up to this size have their contents hashed, while the total stays under HASH_BUDGET; every other file is
/// measured by size, modification time and status-change time (ctime, which a restored mtime cannot restore).
const HASH_FILE_LIMIT: u64 = 1 << 20;
const HASH_BUDGET: u64 = 64 << 20;
/// Folders that are rebuilt or owned by tools, never project changes Pi makes on purpose.
const SKIPPED: [&str; 3] = [".git", "node_modules", "target"];

/// A digest of the workspace's state, or None when it could not be measured. Callers treat None as "changed", so a
/// failure to measure never skips verification. Ignored files count: a change to one is still a change.
pub(super) fn digest(root: &Path) -> Option<String> {
    walk_digest(root).ok().flatten()
}

/// One digest over the primary workspace and every folder granted to the run, each recorded with its path, so a
/// change in any root, or a root granted or revoked during the turn, moves it. Any root that cannot be measured makes
/// the whole digest None (counted as changed).
pub(super) fn digest_roots(roots: &[std::path::PathBuf]) -> Option<String> {
    let mut sorted: Vec<_> = roots.iter().collect();
    sorted.sort();
    sorted.dedup();
    let mut hash = Sha256::new();
    for root in sorted {
        hash_path(&mut hash, root.as_os_str());
        hash.update(b"\0");
        hash.update(digest(root)?.as_bytes());
        hash.update(b"\n");
    }
    Some(format!("{:x}", hash.finalize()))
}

/// Did a Build turn change anything? `grants` is the project's project_roots::grant_epoch() at each end: a grant added, changed or
/// revoked during the turn counts, even when the folder set is the same again by the end.
pub(super) fn turn_changed(before: &(Option<String>, u64), after: &(Option<String>, u64)) -> bool {
    before.1 != after.1 || changed(&before.0, &after.0)
}

/// Did the workspace change between two digests? Unknown on either side counts as changed.
pub(super) fn changed(before: &Option<String>, after: &Option<String>) -> bool {
    match (before, after) {
        (Some(a), Some(b)) => a != b,
        _ => true,
    }
}

/// Every entry's relative path, in sorted order. Links are recorded by their target text and never followed, so the
/// walk cannot leave the workspace. Guarantee for a link (owner decision, 16 Dec, TILLER-LEDGER.md): its target text and
/// the target's own size, modification time and status-change time, read through the link, are measured, so any write
/// to the file a link points at (inside or outside every root) is a change; a missing target is recorded as missing;
/// any other error reading the target counts as changed. Content deeper inside a linked folder is not walked: Pi's
/// file tools refuse any path through a link (guard.ts, lstat per component) and its shell mounts project files
/// read-only (tiller-symlink-write-2026-12-15). A folder outside the workspace is walked only when granted, through
/// digest_roots.
fn walk_digest(root: &Path) -> io::Result<Option<String>> {
    let mut entries = Vec::new();
    let mut folders = vec![(root.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = folders.pop() {
        for entry in fs::read_dir(&folder)? {
            let entry = entry?;
            let metadata = fs::symlink_metadata(entry.path())?;
            if metadata.is_dir() && !is_link(&metadata) {
                if SKIPPED.iter().any(|name| entry.file_name() == *name) {
                    continue;
                }
                if depth + 1 > DEPTH_LIMIT {
                    return Ok(None);
                }
                folders.push((entry.path(), depth + 1));
            }
            entries.push(entry.path());
            if entries.len() > WALK_LIMIT {
                return Ok(None);
            }
        }
    }
    entries.sort();
    let mut hash = Sha256::new();
    let mut budget = HASH_BUDGET;
    for path in entries {
        let relative = path.strip_prefix(root).unwrap_or(&path);
        hash_path(&mut hash, relative.as_os_str());
        let Ok(meta) = fs::symlink_metadata(&path) else {
            hash.update(b"\0gone\0");
            continue;
        };
        if is_link(&meta) {
            // A link that cannot be read is unmeasured: count the workspace as changed.
            let Ok(target) = fs::read_link(&path) else {
                return Ok(None);
            };
            hash.update(b"\0link\0");
            hash_path(&mut hash, target.as_os_str());
            match fs::metadata(&path) {
                Ok(seen) => {
                    if !hash_file_revision(&mut hash, &path, &seen) {
                        return Ok(None);
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    hash.update(b"\0missing\0")
                }
                Err(_) => return Ok(None),
            }
        } else if meta.is_file() {
            if !hash_file_revision(&mut hash, &path, &meta) {
                return Ok(None);
            }
            if meta.len() <= HASH_FILE_LIMIT && meta.len() <= budget {
                budget -= meta.len();
                match fs::read(&path) {
                    Ok(bytes) => hash.update(Sha256::digest(&bytes)),
                    Err(_) => hash.update(b"\0unreadable\0"),
                }
            }
        } else {
            hash.update(b"\0dir\0");
        }
        hash.update(b"\n");
    }
    Ok(Some(format!("{:x}", hash.finalize())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(root: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .args(args)
            .current_dir(root)
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.test")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.test")
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    #[test]
    fn a_shell_written_file_changes_a_plain_folder() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("a.txt"), "one").unwrap();
        let before = digest(dir.path());
        assert!(
            !changed(&before, &digest(dir.path())),
            "reading changes nothing"
        );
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
    fn a_same_size_edit_with_its_time_put_back_is_still_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("config.toml");
        fs::write(&file, "level = 1\n").unwrap();
        let mtime = fs::metadata(&file).unwrap().modified().unwrap();
        let before = digest(dir.path());
        fs::write(&file, "level = 2\n").unwrap();
        fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), mtime);
        assert!(changed(&before, &digest(dir.path())));
    }

    #[test]
    fn an_ignored_file_in_a_repository_still_counts() {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        fs::write(dir.path().join(".gitignore"), ".env.local\n").unwrap();
        fs::write(dir.path().join(".env.local"), "A=1\n").unwrap();
        let before = digest(dir.path());
        fs::write(dir.path().join(".env.local"), "A=2\n").unwrap();
        assert!(changed(&before, &digest(dir.path())));
    }

    #[cfg(unix)]
    #[test]
    fn tool_folders_are_skipped_and_links_are_not_followed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("big.txt"), "outside").unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("out")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("big.txt"), dir.path().join("out.txt"))
            .unwrap();
        fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
        fs::create_dir_all(dir.path().join("target/debug")).unwrap();
        // A change inside a tool folder is not a project change, and the walk never enters a linked folder.
        fs::create_dir_all(outside.path().join("deep/er")).unwrap();
        let before = digest(dir.path());
        fs::write(outside.path().join("deep/er/inner.txt"), "x").unwrap();
        fs::write(dir.path().join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(dir.path().join("target/debug/out"), "x").unwrap();
        assert!(!changed(&before, &digest(dir.path())));
        // Pointing the link somewhere else is.
        fs::remove_file(dir.path().join("out")).unwrap();
        std::os::unix::fs::symlink("/tmp", dir.path().join("out")).unwrap();
        assert!(changed(&before, &digest(dir.path())));
    }

    #[cfg(unix)]
    #[test]
    fn a_write_to_a_file_a_link_points_at_outside_every_root_is_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("shared.env"), "A=1\n").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("shared.env"),
            dir.path().join("shared.env"),
        )
        .unwrap();
        let before = digest(dir.path());
        assert!(!changed(&before, &digest(dir.path())));
        fs::write(outside.path().join("shared.env"), "A=2\n").unwrap();
        assert!(changed(&before, &digest(dir.path())));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_whose_target_goes_missing_or_appears_is_a_change() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("later.txt"),
            dir.path().join("later.txt"),
        )
        .unwrap();
        let dangling = digest(dir.path());
        assert!(
            dangling.is_some(),
            "a missing target is measured, not an error"
        );
        fs::write(outside.path().join("later.txt"), "x").unwrap();
        assert!(changed(&dangling, &digest(dir.path())));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_target_that_cannot_be_read_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let locked = outside.path().join("locked");
        fs::create_dir(&locked).unwrap();
        fs::write(locked.join("f"), "x").unwrap();
        std::os::unix::fs::symlink(locked.join("f"), dir.path().join("f")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        let measured = digest(dir.path());
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(measured.is_none());
    }

    #[test]
    fn a_tree_deeper_than_the_limit_counts_as_changed() {
        let dir = tempfile::tempdir().unwrap();
        let mut deep = dir.path().to_path_buf();
        for _ in 0..=DEPTH_LIMIT {
            deep.push("d");
        }
        fs::create_dir_all(&deep).unwrap();
        assert!(digest(dir.path()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn a_large_same_size_edit_with_restored_mtime_is_detected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.bin");
        fs::write(&path, vec![b'a'; (HASH_FILE_LIMIT + 1) as usize]).unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        let before = digest(dir.path());
        assert!(before.is_some());
        std::thread::sleep(std::time::Duration::from_millis(30));
        fs::write(&path, vec![b'b'; (HASH_FILE_LIMIT + 1) as usize]).unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert!(changed(&before, &digest(dir.path())));
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_is_not_walked() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let file = outside.path().join("file.txt");
        fs::write(&file, "first").unwrap();
        let output =
            Command::new(std::env::var_os("COMSPEC").expect("Windows command interpreter"))
                .args(["/D", "/C", "mklink", "/J"])
                .arg(dir.path().join("junction"))
                .arg(outside.path())
                .output()
                .unwrap();
        assert!(
            output.status.success(),
            "Could not create junction: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let before = digest(dir.path());
        assert!(before.is_some(), "junction could not be measured");
        fs::write(&file, "second").unwrap();
        assert!(!changed(&before, &digest(dir.path())));
    }

    #[test]
    fn a_change_in_a_granted_folder_outside_the_workspace_counts() {
        let primary = tempfile::tempdir().unwrap();
        let granted = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        fs::write(granted.path().join("app.py"), "x = 1\n").unwrap();
        let roots = vec![
            primary.path().to_path_buf(),
            granted.path().to_path_buf(),
            second.path().to_path_buf(),
        ];
        let before = digest_roots(&roots);
        assert!(
            !changed(&before, &digest_roots(&roots)),
            "an unchanged turn stays unchanged"
        );
        // Edit, add, rename and delete in the granted folders.
        fs::write(granted.path().join("app.py"), "x = 2\n").unwrap();
        let edited = digest_roots(&roots);
        assert!(changed(&before, &edited));
        fs::write(second.path().join("new.txt"), "n").unwrap();
        let added = digest_roots(&roots);
        assert!(changed(&edited, &added));
        fs::rename(
            second.path().join("new.txt"),
            second.path().join("moved.txt"),
        )
        .unwrap();
        let renamed = digest_roots(&roots);
        assert!(changed(&added, &renamed));
        fs::remove_file(second.path().join("moved.txt")).unwrap();
        assert!(changed(&renamed, &digest_roots(&roots)));
    }

    #[test]
    fn a_grant_added_or_revoked_during_the_turn_counts_as_a_change() {
        let primary = tempfile::tempdir().unwrap();
        let granted = tempfile::tempdir().unwrap();
        let only = vec![primary.path().to_path_buf()];
        let both = vec![primary.path().to_path_buf(), granted.path().to_path_buf()];
        assert!(changed(&digest_roots(&only), &digest_roots(&both)));
        assert!(changed(&digest_roots(&both), &digest_roots(&only)));
        assert!(
            !changed(&digest_roots(&only), &digest_roots(&only)),
            "a primary-only turn with no change stays unchanged"
        );
    }

    #[test]
    fn a_folder_granted_changed_and_revoked_inside_one_turn_still_counts() {
        let primary = tempfile::tempdir().unwrap();
        let roots = vec![primary.path().to_path_buf()];
        let before = (digest_roots(&roots), 7);
        // Mid-turn: a folder is granted (count 8), written to, and revoked (count 9). It is in neither snapshot.
        let after = (digest_roots(&roots), 9);
        assert_eq!(
            before.0, after.0,
            "the folder sets and contents look the same at both ends"
        );
        assert!(turn_changed(&before, &after));
        assert!(
            !turn_changed(&before, &(digest_roots(&roots), 7)),
            "no grant change and no edit stays unchanged"
        );
    }

    #[test]
    fn a_granted_folder_that_cannot_be_measured_fails_closed() {
        let primary = tempfile::tempdir().unwrap();
        let roots = vec![
            primary.path().to_path_buf(),
            "/nonexistent/tiller-granted".into(),
        ];
        assert!(digest_roots(&roots).is_none());
    }

    #[test]
    fn an_unmeasured_workspace_counts_as_changed() {
        assert!(changed(&None, &Some("x".into())));
        assert!(changed(&Some("x".into()), &None));
        assert!(digest(Path::new("/nonexistent/tiller-workspace")).is_none());
    }
}

//! Profile-local indexing for Pi sessions. Pi is the only transcript writer.
mod file_revision;
pub mod mail_filename;
pub mod process_identity;
mod secure_file;
#[cfg(windows)]
pub mod windows_file_revision;
#[cfg(windows)]
pub mod windows_job;
#[cfg(windows)]
pub mod windows_pipe;
#[cfg(windows)]
pub mod windows_private_dir;
#[cfg(windows)]
pub mod windows_process_identity;
#[cfg(target_os = "macos")]
pub mod writer_lock_macos;
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// Open a regular session evidence file without following its final path component.
pub fn open_evidence_no_follow(path: &Path) -> io::Result<File> {
    secure_file::open_no_follow(File::options().read(true), path)
}

/// Open a session lock without following a final link. The caller owns locking.
pub fn open_session_lock(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    options.mode(0o600);
    secure_file::open_no_follow(&mut options, path)
}

/// Open a regular single-link file without following a final symlink.
pub fn open_single_link_read(path: &Path) -> io::Result<File> {
    secure_file::open_single_link_read(path)
}

/// Check the link count of an already-open file on Windows.
#[cfg(windows)]
pub fn has_one_link(file: &File) -> io::Result<bool> {
    secure_file::single_link(file)
}

/// Read a bounded regular single-link file without following a final symlink.
pub fn read_single_link_limited(path: &Path, maximum: u64) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let file = open_single_link_read(path)?;
    if file.metadata()?.len() > maximum {
        return Err(io::Error::other("File exceeds the permitted size"));
    }
    let mut bytes = Vec::new();
    file.take(maximum.saturating_add(1))
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > maximum {
        return Err(io::Error::other("File exceeds the permitted size"));
    }
    Ok(bytes)
}

/// Open or create an append-only file in a caller-owned protected directory.
/// The final component must be a regular file, not a link or reparse point.
pub fn open_private_append_no_follow(path: &Path) -> io::Result<File> {
    let mut options = File::options();
    options.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = secure_file::open_no_follow(&mut options, path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata()?.nlink() != 1 {
            return Err(io::Error::other("Expected a private file with one link"));
        }
    }
    Ok(file)
}

#[derive(Clone)]
pub struct Registry(
    PathBuf,
    #[cfg(windows)]
    std::sync::Arc<std::sync::Mutex<Option<Vec<std::os::windows::io::OwnedHandle>>>>,
);

/// Owns both reservations for one managed transcript. The writer lock is
/// released before the admission lock when the guard is dropped.
pub struct ManagedWriterGuard {
    _writer: File,
    _admission: File,
    #[cfg(windows)]
    _directory: std::os::windows::io::OwnedHandle,
    #[cfg(windows)]
    session_id: String,
}

/// Retains the exact Windows session directory during a supervised attempt.
#[cfg(windows)]
pub struct SupervisedSessionPin {
    directory: std::os::windows::io::OwnedHandle,
    session_id: String,
    volume: u32,
    file_id: u64,
}

impl ManagedWriterGuard {
    #[cfg(windows)]
    pub fn pin_supervised_session(&self) -> io::Result<SupervisedSessionPin> {
        let (volume, file_id) = windows_private_dir::identity(&self._directory)?;
        Ok(SupervisedSessionPin {
            directory: self._directory.try_clone()?,
            session_id: self.session_id.clone(),
            volume,
            file_id,
        })
    }

    /// Persist a Windows process identity associated with an attempt. The
    /// caller must retain the suspended child while creating this marker.
    /// The marker continues to block new writers if the supervising process
    /// exits before it can prove that the job has finished.
    #[cfg(windows)]
    pub fn mark_supervised_attempt(&self, attempt: &str, child_pid: u32) -> io::Result<()> {
        if Uuid::parse_str(attempt).is_err() || child_pid == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid supervised attempt identity",
            ));
        }
        let process_start = process_identity::start(child_pid)?;
        let (volume, file_id) = windows_private_dir::identity(&self._directory)?;
        let mut marker = windows_private_dir::create_session_marker(
            &self._directory,
            std::ffi::OsStr::new("admission-unresolved.json"),
        )?;
        let result = (|| -> io::Result<()> {
            serde_json::to_writer(
                &mut marker,
                &serde_json::json!({
                    "version": 1,
                    "session": self.session_id,
                    "attempt": attempt,
                    "child_pid": child_pid,
                    "child_start": process_start,
                    "directory_volume": volume,
                    "directory_file_id": file_id,
                }),
            )?;
            marker.sync_all()?;
            windows_private_dir::sync_held_directory(&self._directory)
        })();
        if result.is_err() {
            // This process is still suspended and the writer guard is held.
            // Remove only the marker created by this call; failure leaves it
            // in place so another writer cannot assume the attempt is clear.
            if windows_private_dir::remove_held_file(&marker).is_ok() {
                drop(marker);
                let _ = windows_private_dir::sync_held_directory(&self._directory);
            }
        }
        result
    }

    /// Read bounded metadata without following a replaced session file.
    #[cfg(windows)]
    pub fn read_session_file(&self, name: &str) -> io::Result<Vec<u8>> {
        let allowed = matches!(name, "session.json" | "owner.json" | "team-binding.json")
            || name
                .strip_prefix("release-")
                .is_some_and(|id| Uuid::parse_str(id).is_ok());
        if !allowed || Path::new(name).components().count() != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid session metadata name",
            ));
        }
        let file = windows_private_dir::open_session_file_for_read(
            &self._directory,
            std::ffi::OsStr::new(name),
        )?;
        const LIMIT: u64 = 1024 * 1024;
        if file.metadata()?.len() > LIMIT {
            return Err(io::Error::other("Session metadata is too large"));
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(io::Error::other("Session metadata is too large"));
        }
        Ok(bytes)
    }

    /// Append one complete Pi history entry while this exact session is owned.
    #[cfg(windows)]
    pub fn append_history_entry(&self, name: &str, record: &[u8]) -> io::Result<()> {
        if !name.ends_with(&format!("_{}.jsonl", self.session_id))
            || record.last() != Some(&b'\n')
            || record[..record.len().saturating_sub(1)].contains(&b'\n')
            || serde_json::from_slice::<Value>(record).is_err()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid Pi history entry",
            ));
        }
        windows_private_dir::append_existing_file(
            &self._directory,
            std::ffi::OsStr::new(name),
            record,
        )
    }

    /// Preserve a torn tail before truncating it to the last complete entry.
    #[cfg(windows)]
    pub fn recover_history_tail(&self, name: &str) -> io::Result<()> {
        use std::io::{Seek, SeekFrom};
        if !name.ends_with(&format!("_{}.jsonl", self.session_id)) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid session history name",
            ));
        }
        let mut file = windows_private_dir::open_history_for_recovery(
            &self._directory,
            std::ffi::OsStr::new(name),
        )?;
        let size = file.metadata()?.len();
        let mut end = size;
        let mut block = [0u8; 8192];
        while end > 0 {
            let start = end.saturating_sub(block.len() as u64);
            let count = (end - start) as usize;
            file.seek(SeekFrom::Start(start))?;
            file.read_exact(&mut block[..count])?;
            if let Some(pos) = block[..count].iter().rposition(|byte| *byte == b'\n') {
                end = start + pos as u64 + 1;
                break;
            }
            end = start;
        }
        if end == size {
            return Ok(());
        }
        if end == 0 {
            return Err(io::Error::other(
                "The session has an incomplete header; its original bytes were preserved",
            ));
        }
        let length = usize::try_from(size - end)
            .map_err(|_| io::Error::other("Interrupted history is too large"))?;
        let mut tail = Vec::new();
        tail.try_reserve_exact(length)
            .map_err(|_| io::Error::other("Interrupted history is too large"))?;
        tail.resize(length, 0);
        file.seek(SeekFrom::Start(end))?;
        file.read_exact(&mut tail)?;
        self.save_session_file(
            &format!("{name}.interrupted-{}", Uuid::new_v4()),
            &tail,
            false,
        )?;
        file.set_len(end)?;
        file.sync_all()
    }

    /// Atomically save a session-owned file relative to the retained directory.
    #[cfg(windows)]
    pub fn save_session_file(&self, name: &str, bytes: &[u8], replace: bool) -> io::Result<()> {
        use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
        use std::os::windows::fs::MetadataExt;
        let suffix = format!("_{}.jsonl", self.session_id);
        let allowed = matches!(name, "owner.json" | "context-usage.json" | "usage.json")
            || name.ends_with(&suffix)
            || name
                .split_once(".interrupted-")
                .is_some_and(|(base, id)| base.ends_with(&suffix) && Uuid::parse_str(id).is_ok());
        let components: Vec<_> = Path::new(name).components().collect();
        let (directory, leaf) = match components.as_slice() {
            [std::path::Component::Normal(leaf)] if allowed => (
                self._directory.try_clone()?,
                leaf.to_str()
                    .ok_or_else(|| io::Error::other("Invalid session file name"))?,
            ),
            [
                std::path::Component::Normal(parent),
                std::path::Component::Normal(leaf),
            ] if *parent == std::ffi::OsStr::new("usage-pending")
                && !replace
                && bytes.is_empty() =>
            {
                let leaf = leaf
                    .to_str()
                    .ok_or_else(|| io::Error::other("Invalid usage marker"))?;
                let stem = leaf
                    .strip_suffix(".pending")
                    .ok_or_else(|| io::Error::other("Invalid usage marker"))?;
                if stem.is_empty()
                    || !stem
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                {
                    return Err(io::Error::other("Invalid usage marker"));
                }
                (
                    windows_private_dir::open_session_child(&self._directory, parent)?,
                    leaf,
                )
            }
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Invalid session file name",
                ));
            }
        };
        // A colon selects an alternate data stream on Windows; trailing dots
        // and spaces are aliases of other names on common Windows filesystems.
        if leaf.contains(':') || leaf.contains('\0') || leaf.ends_with('.') || leaf.ends_with(' ') {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid session file name",
            ));
        }
        let dir = cap_std::fs::Dir::from_std_file(File::from(directory.try_clone()?));
        let stage = format!(".tiller-stage-{}", Uuid::new_v4());
        let result = (|| -> io::Result<()> {
            let mut file =
                windows_private_dir::create_session_file(&directory, std::ffi::OsStr::new(&stage))?;
            file.write_all(bytes)?;
            file.sync_all()?;
            if replace {
                let mut options = cap_std::fs::OpenOptions::new();
                options.read(true).follow(FollowSymlinks::No);
                match dir.open_with(leaf, &options) {
                    Ok(original) => {
                        let original = original.into_std();
                        let metadata = original.metadata()?;
                        if !metadata.is_file()
                            || metadata.file_attributes() & 0x400 != 0
                            || !secure_file::single_link(&original)?
                            || !windows_private_dir::same_file_security(&original, &file)?
                        {
                            return Err(io::Error::other("Cannot safely replace the session file"));
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                    Err(error) => return Err(error),
                }
            }
            drop(file);
            if replace {
                dir.rename(&stage, &dir, leaf)?;
            } else {
                dir.hard_link(&stage, &dir, leaf)?;
                dir.remove_file(&stage)?;
            }
            windows_private_dir::sync_held_directory(&directory)
        })();
        if result.is_err() {
            let _ = dir.remove_file(&stage);
        }
        result
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Session {
    pub version: u8,
    pub id: String,
    pub cwd: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<ForkOrigin>,
}

#[cfg(test)]
mod claim_decision_tests {
    use super::*;
    use sha2::{Digest, Sha256};

    #[test]
    fn fresh_writer_excludes_another_writer_and_preserves_unresolved_work() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let other = registry.create(root.path()).unwrap();
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        assert_eq!(
            registry
                .lock_fresh_writer(&session.id)
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::WouldBlock
        );
        let other_guard = registry.lock_fresh_writer(&other.id).unwrap();
        drop(guard);
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        drop(guard);
        drop(other_guard);
        let unresolved = registry
            .directory(&session.id)
            .unwrap()
            .join("admission-unresolved.json");
        fs::write(&unresolved, b"pending").unwrap();
        assert_eq!(
            registry
                .lock_fresh_writer(&session.id)
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::WouldBlock
        );
        assert_eq!(fs::read(unresolved).unwrap(), b"pending");
    }

    #[cfg(windows)]
    #[test]
    fn supervised_attempt_marker_blocks_a_later_writer() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        let attempt = Uuid::new_v4().to_string();
        let pid = std::process::id();
        assert!(guard.mark_supervised_attempt("invalid", pid).is_err());
        assert!(guard.mark_supervised_attempt(&attempt, 0).is_err());
        guard.mark_supervised_attempt(&attempt, pid).unwrap();
        assert!(guard.mark_supervised_attempt(&attempt, pid).is_err());
        drop(guard);
        assert_eq!(
            registry
                .lock_fresh_writer(&session.id)
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::WouldBlock
        );
        let path = registry
            .directory(&session.id)
            .unwrap()
            .join("admission-unresolved.json");
        let mut marker: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(marker["session"], session.id);
        assert_eq!(marker["attempt"], attempt);
        assert_eq!(marker["child_pid"], pid);
        assert_eq!(marker["child_start"], process_identity::start(pid).unwrap());
        assert!(
            registry
                .lock_supervised_writer(&session.id, &Uuid::new_v4().to_string())
                .is_err()
        );
        let supervised = registry
            .lock_supervised_writer(&session.id, &attempt)
            .unwrap();
        assert!(
            registry
                .lock_supervised_writer(&session.id, &attempt)
                .is_err()
        );
        drop(supervised);
        assert!(registry.lock_fresh_writer(&session.id).is_err());
        marker["child_start"] = Value::String("not-this-process".into());
        fs::write(&path, serde_json::to_vec(&marker).unwrap()).unwrap();
        assert!(
            registry
                .lock_supervised_writer(&session.id, &attempt)
                .is_err()
        );
        marker["child_start"] = Value::String(process_identity::start(pid).unwrap());
        marker["directory_file_id"] = Value::from(0);
        fs::write(&path, serde_json::to_vec(&marker).unwrap()).unwrap();
        assert!(
            registry
                .lock_supervised_writer(&session.id, &attempt)
                .is_err()
        );
    }

    #[cfg(windows)]
    #[test]
    fn completed_job_releases_only_its_matching_reservation() {
        use std::{process::Stdio, time::Duration};
        use tokio::io::AsyncWriteExt;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let registry = Registry::at(&root.path().join("profile"));
            let session = registry.create(root.path()).unwrap();
            let guard = registry.lock_fresh_writer(&session.id).unwrap();
            let pin = guard.pin_supervised_session().unwrap();
            let attempt = Uuid::new_v4().to_string();
            let system = std::env::var_os("SystemRoot").unwrap();
            let mut command =
                tokio::process::Command::new(Path::new(&system).join("System32/cmd.exe"));
            command
                .args(["/D", "/C", "set /p X=&exit /b 0"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(0x0000_0004);
            // SAFETY: the child starts suspended and the callback only records its identity.
            let (mut child, job, notifications, pin) = unsafe {
                windows_job::ProcessJob::spawn_tracked_suspended(
                    &mut command,
                    |child| {
                        guard.mark_supervised_attempt(
                            &attempt,
                            child
                                .id()
                                .ok_or_else(|| io::Error::other("Missing child ID"))?,
                        )?;
                        drop(guard);
                        Ok(pin)
                    },
                    |_, _| Ok(()),
                )
            }
            .unwrap();
            let mut input = child.stdin.take().unwrap();
            let wait =
                tokio::spawn(job.wait_tracked(notifications, child, Duration::from_secs(10)));
            tokio::task::yield_now().await;
            input.write_all(b"ready\r\n").await.unwrap();
            drop(input);
            let (status, proof) = wait.await.unwrap().unwrap();
            assert!(status.success());
            assert!(
                registry
                    .finish_supervised_attempt(
                        &session.id,
                        &Uuid::new_v4().to_string(),
                        &proof,
                        &pin
                    )
                    .is_err()
            );
            assert!(registry.lock_fresh_writer(&session.id).is_err());
            registry
                .finish_supervised_attempt(&session.id, &attempt, &proof, &pin)
                .unwrap();
            assert!(registry.lock_fresh_writer(&session.id).is_ok());
        });
    }

    #[cfg(windows)]
    #[test]
    fn missing_executable_is_known_not_to_have_started() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let mut command = tokio::process::Command::new(root.path().join("missing.exe"));
            command.creation_flags(0x0000_0004);
            // SAFETY: this command requests suspended startup and cannot break away.
            let result = unsafe {
                windows_job::ProcessJob::spawn_tracked_suspended(
                    &mut command,
                    |_| Ok(()),
                    |_, _| Ok(()),
                )
            };
            assert!(matches!(
                result,
                Err(windows_job::TrackedSpawnError::NotStarted(_))
            ));
        });
    }

    #[cfg(windows)]
    #[test]
    fn windows_job_descendant_fixture() {
        use std::time::{Duration, Instant};
        let Ok(role) = std::env::var("TILLER_JOB_FIXTURE_ROLE") else {
            return;
        };
        let root = PathBuf::from(std::env::var_os("TILLER_JOB_FIXTURE_DIR").unwrap());
        let deadline = Instant::now() + Duration::from_secs(20);
        if role == "leader" {
            let registry = Registry::at(&root.join("profile"));
            let session = std::env::var("TILLER_JOB_FIXTURE_SESSION").unwrap();
            let attempt = std::env::var("TILLER_JOB_FIXTURE_ATTEMPT").unwrap();
            let _writer = registry.lock_supervised_writer(&session, &attempt).unwrap();
            std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "claim_decision_tests::windows_job_descendant_fixture",
                    "--nocapture",
                ])
                .env("TILLER_JOB_FIXTURE_ROLE", "child")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            while !root.join("child-ready").exists() {
                assert!(Instant::now() < deadline, "child did not start");
                std::thread::sleep(Duration::from_millis(20));
            }
        } else if role == "child" {
            fs::write(root.join("child-ready"), b"ready").unwrap();
            while !root.join("release").exists() {
                assert!(Instant::now() < deadline, "child was not released");
                std::thread::sleep(Duration::from_millis(20));
            }
        } else {
            panic!("invalid fixture role");
        }
    }

    #[cfg(windows)]
    #[test]
    fn reservation_survives_the_leader_until_the_child_exits() {
        use std::{
            os::windows::io::{AsRawHandle, BorrowedHandle},
            process::Stdio,
            time::Duration,
        };
        use windows_sys::Win32::{
            Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
        };
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let registry = Registry::at(&root.path().join("profile"));
            let session = registry.create(root.path()).unwrap();
            let guard = registry.lock_fresh_writer(&session.id).unwrap();
            let pin = guard.pin_supervised_session().unwrap();
            let attempt = Uuid::new_v4().to_string();
            let mut command = tokio::process::Command::new(std::env::current_exe().unwrap());
            command
                .args([
                    "--exact",
                    "claim_decision_tests::windows_job_descendant_fixture",
                    "--nocapture",
                ])
                .env("TILLER_JOB_FIXTURE_ROLE", "leader")
                .env("TILLER_JOB_FIXTURE_DIR", root.path())
                .env("TILLER_JOB_FIXTURE_SESSION", &session.id)
                .env("TILLER_JOB_FIXTURE_ATTEMPT", &attempt)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(0x0000_0004);
            // SAFETY: the child starts suspended and the callback only records its identity.
            let (child, job, notifications, pin) = unsafe {
                windows_job::ProcessJob::spawn_tracked_suspended(
                    &mut command,
                    |child| {
                        guard.mark_supervised_attempt(
                            &attempt,
                            child
                                .id()
                                .ok_or_else(|| io::Error::other("Missing child ID"))?,
                        )?;
                        drop(guard);
                        Ok(pin)
                    },
                    |_, _| Ok(()),
                )
            }
            .unwrap();
            // SAFETY: the child owns the live handle while it is duplicated.
            let leader = unsafe { BorrowedHandle::borrow_raw(child.raw_handle().unwrap()) }
                .try_clone_to_owned()
                .unwrap();
            let wait =
                tokio::spawn(job.wait_tracked(notifications, child, Duration::from_secs(15)));
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    // SAFETY: the retained handle remains live for this nonblocking wait.
                    if root.path().join("child-ready").exists()
                        && unsafe { WaitForSingleObject(leader.as_raw_handle(), 0) }
                            == WAIT_OBJECT_0
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
            .await
            .unwrap();
            assert!(
                !wait.is_finished(),
                "job completed while its child was still running"
            );
            assert!(registry.lock_fresh_writer(&session.id).is_err());
            fs::write(root.path().join("release"), b"release").unwrap();
            let (status, proof) = wait.await.unwrap().unwrap();
            assert!(status.success());
            registry
                .finish_supervised_attempt(&session.id, &attempt, &proof, &pin)
                .unwrap();
            assert!(registry.lock_fresh_writer(&session.id).is_ok());
        });
    }

    #[cfg(windows)]
    #[test]
    fn fresh_writer_pins_session_and_respects_existing_admission() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let dir = registry.directory(&session.id).unwrap();
        let existing = registry.lock_admission(&session.id).unwrap();
        assert_eq!(
            registry
                .lock_fresh_writer(&session.id)
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::WouldBlock
        );
        drop(existing);
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        assert!(fs::rename(&dir, dir.with_extension("moved")).is_err());
        drop(guard);
        let claim = dir.join("claim-reservation.json");
        fs::write(&claim, b"pending").unwrap();
        assert_eq!(
            registry
                .lock_fresh_writer(&session.id)
                .err()
                .unwrap()
                .kind(),
            io::ErrorKind::WouldBlock
        );
        assert_eq!(fs::read(claim).unwrap(), b"pending");
    }

    #[cfg(windows)]
    #[test]
    fn writer_appends_only_valid_entries_to_its_own_single_link_history() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let dir = registry.directory(&session.id).unwrap();
        let name = format!("fixture_{}.jsonl", session.id);
        let path = dir.join(&name);
        fs::write(&path, b"header\n").unwrap();
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        guard
            .append_history_entry(&name, b"{\"type\":\"message\"}\n")
            .unwrap();
        assert!(guard.append_history_entry("other.jsonl", b"{}\n").is_err());
        assert!(guard.append_history_entry(&name, b"{}\n{}\n").is_err());
        let alias = dir.join("alias.jsonl");
        fs::hard_link(&path, &alias).unwrap();
        assert!(guard.append_history_entry(&name, b"{}\n").is_err());
        assert_eq!(
            fs::read(&path).unwrap(),
            b"header\n{\"type\":\"message\"}\n"
        );
    }

    #[cfg(windows)]
    #[test]
    fn writer_saves_atomically_and_rejects_unsafe_replacements() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let dir = registry.directory(&session.id).unwrap();
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        let metadata: Value =
            serde_json::from_slice(&guard.read_session_file("session.json").unwrap()).unwrap();
        assert_eq!(metadata["id"], session.id);
        guard
            .save_session_file("owner.json", b"first", false)
            .unwrap();
        assert!(
            guard
                .save_session_file("owner.json", b"overwrite", false)
                .is_err()
        );
        guard
            .save_session_file("owner.json", b"second", true)
            .unwrap();
        fs::create_dir(dir.join("usage-pending")).unwrap();
        guard
            .save_session_file("usage-pending/abc_-123.pending", b"", false)
            .unwrap();
        assert!(dir.join("usage-pending/abc_-123.pending").is_file());
        assert!(
            guard
                .save_session_file("usage-pending/abc.pending", b"data", false)
                .is_err()
        );
        assert!(
            guard
                .save_session_file("usage-pending/../owner.json", b"bad", true)
                .is_err()
        );
        assert!(
            guard
                .save_session_file(&format!("bad:stream_{}.jsonl", session.id), b"bad", true)
                .is_err()
        );
        let alias = dir.join("alias");
        fs::hard_link(dir.join("owner.json"), &alias).unwrap();
        assert!(guard.read_session_file("owner.json").is_err());
        assert!(guard.save_session_file("owner.json", b"bad", true).is_err());
        assert!(
            guard
                .save_session_file("session.json", b"bad", true)
                .is_err()
        );
        assert_eq!(fs::read(alias).unwrap(), b"second");
    }

    #[cfg(windows)]
    #[test]
    fn recovery_preserves_torn_history_bytes_before_truncating() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(&root.path().join("profile"));
        let session = registry.create(root.path()).unwrap();
        let dir = registry.directory(&session.id).unwrap();
        let name = format!("fixture_{}.jsonl", session.id);
        let path = dir.join(&name);
        fs::write(&path, b"header\npartial\xff\0").unwrap();
        let guard = registry.lock_fresh_writer(&session.id).unwrap();
        guard.recover_history_tail(&name).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"header\n");
        let backup = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(&format!("{name}.interrupted-"))
            })
            .unwrap();
        assert_eq!(fs::read(backup).unwrap(), b"partial\xff\0");
        fs::write(&path, b"incomplete header").unwrap();
        assert!(guard.recover_history_tail(&name).is_err());
        assert_eq!(fs::read(path).unwrap(), b"incomplete header");
    }

    #[cfg(windows)]
    #[test]
    fn windows_session_mail_survives_reopen_without_duplicate_delivery() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let registry = Registry::at(&profile);
        let session = registry.create(root.path()).unwrap();
        let key = "peer:fixture-123";
        registry
            .enqueue(&session.id, key, "service", None, "first")
            .unwrap();
        registry
            .enqueue(&session.id, key, "service", None, "second")
            .unwrap();
        let mail = registry
            .directory(&session.id)
            .unwrap()
            .join("mail")
            .join(mail_filename::envelope(key));
        let saved: Value = serde_json::from_slice(&fs::read(mail).unwrap()).unwrap();
        assert_eq!(saved["key"], key);
        assert_eq!(saved["text"], "first");
        assert!(fs::rename(&profile, root.path().join("moved")).is_err());
        drop(registry);
        let reopened = Registry::at(&profile);
        assert_eq!(reopened.get(&session.id).unwrap().id, session.id);
        drop(reopened);
        fs::rename(&profile, root.path().join("moved")).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn windows_session_rejects_public_and_redirected_profiles() {
        let root = tempfile::tempdir().unwrap();
        let public = root.path().join("public");
        fs::create_dir(&public).unwrap();
        let status = std::process::Command::new("icacls")
            .arg(&public)
            .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
            .status()
            .unwrap();
        assert!(status.success());
        assert!(Registry::at(&public).create(root.path()).is_err());
        assert!(!public.join("native-v1").exists());
        let link = root.path().join("junction");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&public)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(
            Registry::at(&link.join("profile"))
                .create(root.path())
                .is_err()
        );
        assert!(!public.join("profile").exists());
        fs::remove_dir(&link).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn owner_does_not_follow_a_writer_lock_symlink() {
        let root = tempfile::tempdir().unwrap();
        let registry = Registry::at(root.path());
        let session = registry.create(root.path()).unwrap();
        let original = root.path().join("unrelated");
        fs::write(&original, b"unchanged").unwrap();
        std::os::unix::fs::symlink(
            &original,
            registry.directory(&session.id).unwrap().join("writer.lock"),
        )
        .unwrap();
        assert!(registry.owner(&session.id).is_err());
        assert_eq!(fs::read(original).unwrap(), b"unchanged");
    }

    #[test]
    fn matching_cleanup_decision_survives_reopen_and_rejects_stale_evidence() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("tiller-profile");
        let registry = Registry::at(&profile);
        let session = uuid::Uuid::new_v4().to_string();
        let claim = uuid::Uuid::new_v4().to_string();
        let nonce = uuid::Uuid::new_v4().to_string();
        let attempt = uuid::Uuid::new_v4().to_string();
        registry.ensure_session(&session, root.path()).unwrap();
        let dir = registry.directory(&session).unwrap();
        let mail = dir.join("mail");
        let recovery = mail.join("recovery");
        fs::create_dir_all(&recovery).unwrap();
        let key = format!("peer:{claim}");
        let hash = format!("{:x}", Sha256::digest(key.as_bytes()));
        let envelope = serde_json::json!({"version":1,"key":key,"target":session}).to_string();
        let admission = serde_json::json!({"version":1,"session":session,"key":key,"nonce":nonce,"attempt":attempt}).to_string();
        let envelope_hash = format!("{:x}", Sha256::digest(envelope.as_bytes()));
        let admission_hash = format!("{:x}", Sha256::digest(admission.as_bytes()));
        fs::write(mail.join(mail_filename::envelope(&key)), &envelope).unwrap();
        fs::write(recovery.join(format!("admission-{hash}.json")), &admission).unwrap();
        fs::write(dir.join(format!("claim-attempt-{claim}.json")), serde_json::json!({
            "version":1,"session":session,"claim":claim,"attempt":attempt,"envelopeSha256":envelope_hash
        }).to_string()).unwrap();
        fs::write(dir.join(format!("claim-cleanup-{claim}.json")), serde_json::json!({
            "version":1,"session":session,"claim":claim,"attempt":attempt,"nonce":nonce,
            "admissionSha256":admission_hash,"envelopeSha256":envelope_hash,"localDescendantsReaped":true
        }).to_string()).unwrap();
        let stale = uuid::Uuid::new_v4().to_string();
        assert!(
            registry
                .record_claim_no_redelivery(&session, &key, &stale, &stale)
                .is_err()
        );
        registry
            .record_claim_no_redelivery(&session, &key, &nonce, &nonce)
            .unwrap();
        let reopened = Registry::at(&profile);
        assert!(reopened.no_redelivery(&session, &key).unwrap());
        reopened
            .record_claim_no_redelivery(&session, &key, &nonce, &nonce)
            .unwrap();
        fs::write(
            &mail.join(mail_filename::envelope(&key)),
            serde_json::json!({"version":1,"key":key,"target":session,"text":"changed"})
                .to_string(),
        )
        .unwrap();
        assert!(reopened.no_redelivery(&session, &key).is_err());
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ForkOrigin {
    pub session: String,
    pub entry: String,
}

fn valid_id(id: &str) -> io::Result<()> {
    if Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid managed Pi session ID",
        ))
    }
}

fn read_disposition_evidence(path: &Path) -> io::Result<Vec<u8>> {
    let file = secure_file::open_no_follow(File::options().read(true), path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Invalid delivery evidence"));
    }
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        return Err(io::Error::other("Delivery evidence is too large"));
    }
    Ok(bytes)
}

fn evidence_exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn sync_directory(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        File::open(path)?.sync_all()
    }
    #[cfg(windows)]
    {
        windows_private_dir::sync_directory(path)
    }
}

impl Registry {
    /// True only for a disposition bound to the unchanged original admission
    /// and envelope. An invalid record is an error, never permission to send.
    pub fn no_redelivery(&self, id: &str, key: &str) -> io::Result<bool> {
        use sha2::{Digest, Sha256};
        if key.is_empty()
            || key.len() > 180
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_: .".contains(&b) && b != b' ')
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid delivery key",
            ));
        }
        let mail = self.directory(id)?.join("mail");
        let recovery = mail.join("recovery");
        let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
        let path = recovery.join(format!("no-redelivery-{digest}.json"));
        match fs::symlink_metadata(&path) {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        }
        let bytes = read_disposition_evidence(&path)?;
        let record: Value = serde_json::from_slice(&bytes)?;
        let admission_bytes =
            read_disposition_evidence(&recovery.join(format!("admission-{digest}.json")))?;
        let admission: Value = serde_json::from_slice(&admission_bytes)?;
        let envelope_bytes = read_disposition_evidence(&mail.join(mail_filename::envelope(key)))?;
        let envelope: Value = serde_json::from_slice(&envelope_bytes)?;
        if record["version"] != 1
            || record["kind"] != "no_redelivery"
            || record["session"] != id
            || record["key"] != key
            || record["decision"]
                .as_str()
                .is_none_or(|decision| valid_id(decision).is_err())
            || record["nonce"]
                .as_str()
                .is_none_or(|nonce| valid_id(nonce).is_err())
            || admission["version"] != 1
            || admission["session"] != id
            || admission["key"] != key
            || admission["nonce"] != record["nonce"]
            || envelope["version"] != 1
            || envelope["target"] != id
            || envelope["key"] != key
            || record["admissionSha256"] != format!("{:x}", Sha256::digest(&admission_bytes))
            || record["envelopeSha256"] != format!("{:x}", Sha256::digest(&envelope_bytes))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Delivery disposition no longer matches its evidence",
            ));
        }
        Ok(true)
    }
    /// Record a non-success decision for one exact saved admission. This does
    /// not establish that the old process or its effects have stopped.
    pub fn record_no_redelivery(
        &self,
        id: &str,
        key: &str,
        nonce: &str,
        decision: &str,
    ) -> io::Result<()> {
        self.record_no_redelivery_inner(id, key, nonce, decision, false, false)
    }
    /// The caller must serialize and validate the corresponding team lane handoff.
    pub fn record_team_no_redelivery(
        &self,
        id: &str,
        key: &str,
        nonce: &str,
        decision: &str,
    ) -> io::Result<()> {
        self.record_no_redelivery_inner(id, key, nonce, decision, true, false)
    }
    /// The caller has checked the team claim and explicit operator choice.
    /// Verify the exact supervisor evidence again while holding both locks.
    pub fn record_claim_no_redelivery(
        &self,
        id: &str,
        key: &str,
        nonce: &str,
        decision: &str,
    ) -> io::Result<()> {
        self.record_no_redelivery_inner(id, key, nonce, decision, true, true)
    }
    fn record_no_redelivery_inner(
        &self,
        id: &str,
        key: &str,
        nonce: &str,
        decision: &str,
        team_authorized: bool,
        claim_cleanup: bool,
    ) -> io::Result<()> {
        use sha2::{Digest, Sha256};
        valid_id(decision)?;
        if key.is_empty()
            || key.len() > 180
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_: .".contains(&b) && b != b' ')
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid delivery key",
            ));
        }
        let _writer = self.lock_fresh_writer(id)?;
        if !team_authorized && evidence_exists(&self.directory(id)?.join("team-binding.json"))? {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "This team delivery needs lane recovery before it can be decided here",
            ));
        }
        let directory = self.directory(id)?.join("mail");
        let recovery = directory.join("recovery");
        let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
        let admission_bytes =
            read_disposition_evidence(&recovery.join(format!("admission-{digest}.json")))?;
        let admission: Value = serde_json::from_slice(&admission_bytes)?;
        let envelope_bytes =
            read_disposition_evidence(&directory.join(mail_filename::envelope(key)))?;
        let envelope: Value = serde_json::from_slice(&envelope_bytes)?;
        valid_id(nonce)?;
        if admission["version"] != 1
            || admission["session"] != id
            || admission["key"] != key
            || admission["nonce"] != nonce
            || envelope["version"] != 1
            || envelope["target"] != id
            || envelope["key"] != key
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Delivery identity changed",
            ));
        }
        if claim_cleanup {
            let claim = key
                .strip_prefix("peer:")
                .ok_or_else(|| io::Error::other("Invalid claim key"))?;
            valid_id(claim)?;
            let session_dir = self.directory(id)?;
            let intent: Value = serde_json::from_slice(&read_disposition_evidence(
                &session_dir.join(format!("claim-attempt-{claim}.json")),
            )?)?;
            let proof: Value = serde_json::from_slice(&read_disposition_evidence(
                &session_dir.join(format!("claim-cleanup-{claim}.json")),
            )?)?;
            if intent["version"] != 1
                || intent["session"] != id
                || intent["claim"] != claim
                || proof["version"] != 1
                || proof["session"] != id
                || proof["claim"] != claim
                || proof["attempt"] != intent["attempt"]
                || admission["attempt"] != intent["attempt"]
                || proof["nonce"] != nonce
                || proof["localDescendantsReaped"] != true
                || proof["admissionSha256"] != format!("{:x}", Sha256::digest(&admission_bytes))
                || proof["envelopeSha256"] != format!("{:x}", Sha256::digest(&envelope_bytes))
                || intent["envelopeSha256"] != proof["envelopeSha256"]
            {
                return Err(io::Error::other("Claim cleanup evidence changed"));
            }
        }
        let decision_path = recovery.join(format!("no-redelivery-{digest}.json"));
        if evidence_exists(&decision_path)? {
            let saved: Value = serde_json::from_slice(&read_disposition_evidence(&decision_path)?)?;
            if self.no_redelivery(id, key)?
                && saved["decision"] == decision
                && saved["nonce"] == nonce
            {
                return Ok(());
            }
            return Err(io::Error::other("Another delivery decision already exists"));
        }
        if !claim_cleanup && evidence_exists(&directory.join(mail_filename::receipt(key)))? {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "The delivery was recorded in the session; inspect it before deciding",
            ));
        }
        if let Some(path) = self.transcript(id)? {
            use std::io::{Seek, SeekFrom};
            let mut file = File::open(path)?;
            if file.metadata()?.len() > 0 {
                file.seek(SeekFrom::End(-1))?;
                let mut last = [0];
                file.read_exact(&mut last)?;
                if last[0] != b'\n' {
                    return Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "Transcript ends with an incomplete record",
                    ));
                }
            }
        }
        if !claim_cleanup
            && self.entries(id)?.iter().any(|entry| {
                entry["type"] == "custom_message"
                    && entry["customType"] == "tiller.delivery"
                    && entry["details"]["key"] == key
                    && entry["details"]["tillerMailNonce"] == nonce
            })
        {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "The delivery is present in the session; inspect it before deciding",
            ));
        }
        if !claim_cleanup && evidence_exists(&recovery.join(format!("observed-{digest}.json")))? {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "The delivery has a settlement record; inspect it before deciding",
            ));
        }
        for entry in fs::read_dir(&recovery)? {
            let entry = entry?;
            let name = entry.file_name();
            if !name
                .to_str()
                .is_some_and(|name| name.starts_with("settlement-") && name.ends_with(".json"))
            {
                continue;
            }
            let saved: Value = serde_json::from_slice(&read_disposition_evidence(&entry.path())?)?;
            if !claim_cleanup && saved["key"] == key && saved["nonce"] == nonce {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "The delivery has a settlement record; inspect it before deciding",
                ));
            }
        }
        let record = serde_json::json!({"version":1,"kind":"no_redelivery","session":id,"key":key,"nonce":nonce,
            "decision":decision,"admissionSha256":format!("{:x}",Sha256::digest(&admission_bytes)),
            "envelopeSha256":format!("{:x}",Sha256::digest(&envelope_bytes))});
        let mut staged = tempfile::NamedTempFile::new_in(&recovery)?;
        serde_json::to_writer(&mut staged, &record)?;
        staged.as_file().sync_all()?;
        match staged.persist_noclobber(recovery.join(format!("no-redelivery-{digest}.json"))) {
            Ok(_) => sync_directory(&recovery),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                let saved: Value = serde_json::from_slice(&read_disposition_evidence(
                    &recovery.join(format!("no-redelivery-{digest}.json")),
                )?)?;
                if saved == record {
                    Ok(())
                } else {
                    Err(io::Error::other("Another delivery decision already exists"))
                }
            }
            Err(error) => Err(error.error),
        }
    }
    pub fn at(profile: &Path) -> Self {
        Self(
            profile.join("native-v1"),
            #[cfg(windows)]
            std::sync::Arc::new(std::sync::Mutex::new(None)),
        )
    }

    #[cfg(windows)]
    fn ensure_profile_guard(&self) -> io::Result<()> {
        let mut guards = self
            .1
            .lock()
            .map_err(|_| io::Error::other("Profile guard is unavailable"))?;
        if guards.is_none() {
            let profile = self
                .0
                .parent()
                .ok_or_else(|| io::Error::other("Missing profile directory"))?;
            *guards = Some(windows_private_dir::ensure_tree(&std::path::absolute(
                profile,
            )?)?);
        }
        Ok(())
    }

    pub fn directory(&self, id: &str) -> io::Result<PathBuf> {
        valid_id(id)?;
        #[cfg(windows)]
        self.ensure_profile_guard()?;
        Ok(self.0.join(id))
    }

    pub fn ensure_admission_resolved(&self, id: &str) -> io::Result<()> {
        match fs::symlink_metadata(self.directory(id)?.join("admission-unresolved.json")) {
            Ok(_) => Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "Transcript has unresolved earlier work",
            )),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn create(&self, cwd: &Path) -> io::Result<Session> {
        self.ensure_session(&Uuid::new_v4().to_string(), cwd)
    }

    /// Recover an engine-allocated session after a crash between registry and team commits.
    pub fn ensure_session(&self, id: &str, cwd: &Path) -> io::Result<Session> {
        valid_id(id)?;
        #[cfg(windows)]
        self.ensure_profile_guard()?;
        let cwd = cwd.canonicalize()?;
        if !cwd.is_dir() {
            return Err(io::Error::other("Select a project directory"));
        }
        #[cfg(unix)]
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&self.0)?;
        #[cfg(windows)]
        fs::create_dir_all(&self.0)?;
        let dir = self.directory(id)?;
        if dir.exists() {
            let existing = self.get(id)?;
            if existing.cwd != cwd {
                return Err(io::Error::other(
                    "Session already belongs to a different folder",
                ));
            }
            return Ok(existing);
        }
        let stage = tempfile::Builder::new()
            .prefix(".creating-")
            .tempdir_in(&self.0)?;
        let session = Session {
            version: 1,
            id: id.to_owned(),
            cwd,
            origin: None,
        };
        let mut metadata = File::create(stage.path().join("session.json"))?;
        serde_json::to_writer(&metadata, &session)?;
        metadata.flush()?;
        metadata.sync_all()?;
        // Release the child file before renaming its directory. Windows can
        // otherwise deny the move while the file handle is still open.
        drop(metadata);
        sync_directory(stage.path())?;
        if let Err(error) = fs::rename(stage.path(), &dir) {
            if dir.is_dir() {
                let existing = self.get(id)?;
                if existing.cwd == session.cwd {
                    return Ok(existing);
                }
                return Err(io::Error::other(
                    "Concurrent session creation selected a different folder",
                ));
            }
            return Err(error);
        }
        sync_directory(&self.0)?;
        Ok(session)
    }

    pub fn get(&self, id: &str) -> io::Result<Session> {
        let path = self.directory(id)?.join("session.json");
        let session: Session = serde_json::from_reader(File::open(path)?)?;
        if session.id != id || session.version != 1 {
            return Err(io::Error::other("Invalid session metadata"));
        }
        Ok(session)
    }

    /// Immutable project binding shared by the terminal, service and desktop.
    pub fn bind_project(&self, id: &str, project: &str) -> io::Result<()> {
        // Project identifiers predate managed Pi UUIDs and are stored as opaque data.
        if project.is_empty() || project.len() > 256 || project.chars().any(char::is_control) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid project binding",
            ));
        }
        let dir = self.directory(id)?;
        let destination = dir.join("project-id");
        let mut stage = tempfile::NamedTempFile::new_in(&dir)?;
        stage.write_all(project.as_bytes())?;
        stage.as_file().sync_all()?;
        match stage.persist_noclobber(&destination) {
            Ok(_) => sync_directory(&dir),
            Err(e)
                if e.error.kind() == io::ErrorKind::AlreadyExists
                    && fs::read_to_string(destination)? == project =>
            {
                Ok(())
            }
            Err(e) => Err(e.error),
        }
    }

    /// Only the service creating an explicitly isolated worktree writes this private relationship.
    pub fn link_worktree(&self, child: &str, parent: &str) -> io::Result<()> {
        self.get(parent)?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut f = options.open(self.directory(child)?.join("worktree-parent"))?;
        f.write_all(parent.as_bytes())?;
        f.sync_all()
    }

    pub fn worktree_peers(&self, a: &str, b: &str) -> bool {
        [(a, b), (b, a)].iter().any(|(child, parent)| {
            self.directory(child)
                .ok()
                .and_then(|dir| fs::read_to_string(dir.join("worktree-parent")).ok())
                .as_deref()
                == Some(*parent)
        })
    }

    pub fn list(&self, cwd: &Path) -> io::Result<Vec<Session>> {
        let cwd = cwd.canonicalize()?;
        Ok(self
            .sessions()?
            .into_iter()
            .filter(|session| session.cwd == cwd)
            .collect())
    }

    /// Include directly linked worktree conversations, without linking sibling lanes.
    pub fn inbox_sessions(&self, cwd: &Path) -> io::Result<Vec<Session>> {
        let cwd = cwd.canonicalize()?;
        let sessions = self.sessions()?;
        let local: Vec<_> = sessions
            .iter()
            .filter(|s| s.cwd == cwd)
            .map(|s| s.id.clone())
            .collect();
        Ok(sessions
            .into_iter()
            .filter(|s| s.cwd == cwd || local.iter().any(|id| self.worktree_peers(id, &s.id)))
            .collect())
    }

    fn sessions(&self) -> io::Result<Vec<Session>> {
        #[cfg(windows)]
        self.ensure_profile_guard()?;
        let mut rows = Vec::new();
        let entries = match fs::read_dir(&self.0) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(rows),
            other => other?,
        };
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name();
            let Some(id) = name.to_str().filter(|id| valid_id(id).is_ok()) else {
                continue;
            };
            let session = self.get(id)?;
            rows.push(session);
        }
        rows.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(rows)
    }

    /// Read only complete native records. Never open a Pi writer to display history.
    fn transcript(&self, id: &str) -> io::Result<Option<PathBuf>> {
        let mut history = None;
        let suffix = format!("_{id}.jsonl");
        for entry in fs::read_dir(self.directory(id)?)? {
            let entry = entry?;
            if entry.file_type()?.is_file()
                && entry
                    .file_name()
                    .to_str()
                    .is_some_and(|n| n.ends_with(&suffix))
            {
                if history.is_some() {
                    return Err(io::Error::other("Ambiguous Pi transcript"));
                }
                history = Some(entry.path());
            }
        }
        Ok(history)
    }

    pub fn revision(&self, id: &str) -> io::Result<String> {
        let Some(path) = self.transcript(id)? else {
            return Ok("empty".into());
        };
        file_revision::revision(&path)
    }

    pub fn entries(&self, id: &str) -> io::Result<Vec<Value>> {
        let session = self.get(id)?;
        let mut entries = Vec::new();
        let Some(path) = self.transcript(id)? else {
            return Ok(entries);
        };
        let mut input = BufReader::new(File::open(path)?);
        let mut line = Vec::new();
        loop {
            line.clear();
            if input.read_until(b'\n', &mut line)? == 0 || !line.ends_with(b"\n") {
                break;
            }
            let value: Value = serde_json::from_slice(&line)?;
            if entries.is_empty()
                && (value["type"] != "session"
                    || value["id"] != id
                    || value["cwd"].as_str().map(Path::new) != Some(session.cwd.as_path()))
            {
                return Err(io::Error::other("Transcript identity mismatch"));
            }
            entries.push(value);
        }
        Ok(entries)
    }

    /// Permit history attribution for one explicit cross-folder fork. This
    /// does not grant either session access to the other folder or tools.
    pub fn grant_cross_project_origin(&self, child: &str, parent: &str) -> io::Result<()> {
        let child_session = self.get(child)?;
        let parent_session = self.get(parent)?;
        let origin = child_session
            .origin
            .as_ref()
            .filter(|origin| origin.session == parent)
            .ok_or_else(|| io::Error::other("Fork origin does not match the selected session"))?;
        if child_session.cwd == parent_session.cwd
            || !self
                .entries(parent)?
                .iter()
                .any(|entry| entry["id"] == origin.entry)
        {
            return Err(io::Error::other("Cross-folder fork origin is invalid"));
        }
        let dir = self.directory(child)?;
        let expected = serde_json::json!({"version":1,"parent":parent,"entry":origin.entry,
            "source":parent_session.cwd,"target":child_session.cwd});
        let path = dir.join("cross-project-origin.json");
        let mut staged = tempfile::NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(&mut staged, &expected)?;
        staged.as_file().sync_all()?;
        match staged.persist_noclobber(&path) {
            Ok(_) => sync_directory(&dir),
            Err(error)
                if error.error.kind() == io::ErrorKind::AlreadyExists
                    && serde_json::from_reader::<_, Value>(File::open(path)?)? == expected =>
            {
                Ok(())
            }
            Err(error) => Err(error.error),
        }
    }

    /// Resolve carried entries to the original writer, following only the forked ancestry.
    pub fn inherited_entries(
        &self,
        id: &str,
    ) -> io::Result<std::collections::HashMap<String, String>> {
        use std::collections::{HashMap, HashSet};
        let mut current = self.get(id)?;
        let mut origin = current.origin.take();
        let mut inherited = HashMap::new();
        let mut seen = HashSet::from([id.to_owned()]);
        while let Some(from) = origin {
            if !seen.insert(from.session.clone()) {
                return Err(io::Error::other("Cyclic fork ancestry"));
            }
            let mut parent = match self.get(&from.session) {
                Ok(parent) => parent,
                Err(err) if err.kind() == io::ErrorKind::NotFound => break,
                Err(err) => return Err(err),
            };
            if parent.cwd != current.cwd {
                let expected = serde_json::json!({"version":1,"parent":parent.id,"entry":from.entry,
                    "source":parent.cwd,"target":current.cwd});
                let grant = File::open(
                    self.directory(&current.id)?
                        .join("cross-project-origin.json"),
                )
                .ok()
                .and_then(|file| serde_json::from_reader::<_, Value>(file).ok());
                if grant.as_ref() != Some(&expected) {
                    return Err(io::Error::other(
                        "Fork crosses project directories without an inheritance grant",
                    ));
                }
            }
            let rows = self.entries(&parent.id)?;
            let mut cursor = Some(from.entry.as_str());
            let immediate = seen.len() == 2;
            for row in rows.iter().rev() {
                if cursor.is_none() {
                    break;
                }
                if row["id"].as_str() != cursor {
                    continue;
                }
                let entry = cursor.unwrap();
                if immediate || inherited.contains_key(entry) {
                    inherited.insert(entry.to_owned(), parent.id.clone());
                }
                cursor = row["parentId"].as_str();
            }
            origin = parent.origin.take();
            current = parent;
        }
        Ok(inherited)
    }

    pub fn request_release(&self, id: &str, epoch: &str, target: &str) -> io::Result<()> {
        valid_id(epoch)?;
        if self
            .owner(id)?
            .as_ref()
            .is_none_or(|owner| owner["epoch"] != epoch)
        {
            return Err(io::Error::other(
                "Session ownership changed. Refresh before taking over.",
            ));
        }
        if !matches!(target, "desktop" | "terminal") {
            return Err(io::Error::other("Unknown takeover surface"));
        }
        let directory = self.directory(id)?;
        let path = directory.join(format!("release-{epoch}"));
        let pid = std::process::id();
        let start = process_identity::start(pid)
            .map_err(|_| io::Error::other("Cannot identify the requesting client"))?;
        let record =
            serde_json::json!({"version":1,"epoch":epoch,"target":target,"pid":pid,"start":start});
        let mut tmp = tempfile::NamedTempFile::new_in(&directory)?;
        serde_json::to_writer(&mut tmp, &record)?;
        tmp.as_file().sync_all()?;
        match tmp.persist_noclobber(&path) {
            Ok(_) => sync_directory(&directory)?,
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                let prior: Value = serde_json::from_reader(File::open(path)?)?;
                if prior != record {
                    return Err(io::Error::other(
                        "Another client already requested takeover",
                    ));
                }
            }
            Err(e) => return Err(e.error),
        }
        Ok(())
    }

    pub fn usage(&self, id: &str) -> io::Result<Option<Value>> {
        match fs::read(self.directory(id)?.join("usage.json")) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Hold the outer reservation through a direct managed-history mutation.
    pub fn lock_admission(&self, id: &str) -> io::Result<File> {
        let dir = self.directory(id)?;
        let mut options = File::options();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        options.mode(0o600);
        let lock = secure_file::open_no_follow(&mut options, &dir.join("admission.lock"))?;
        if !lock.metadata()?.is_file() {
            return Err(io::Error::other("Invalid transcript admission lock"));
        }
        lock.try_lock().map_err(|problem| match problem {
            std::fs::TryLockError::WouldBlock => io::Error::new(
                io::ErrorKind::WouldBlock,
                "Transcript is completing other work",
            ),
            std::fs::TryLockError::Error(error) => error,
        })?;
        match fs::symlink_metadata(dir.join("admission-unresolved.json")) {
            Ok(_) => Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "Transcript has unresolved earlier work",
            )),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                match fs::symlink_metadata(dir.join("claim-reservation.json")) {
                    Ok(_) => Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "A lane launch requires recovery",
                    )),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(lock),
                    Err(error) => Err(error),
                }
            }
            Err(error) => Err(error),
        }
    }

    /// Acquire a fresh managed writer only when no earlier operation needs
    /// reconciliation. Supervised inherited reservations use their own path.
    pub fn lock_fresh_writer(&self, id: &str) -> io::Result<ManagedWriterGuard> {
        #[cfg(windows)]
        {
            return self.lock_writer_windows(id, None);
        }
        #[cfg(not(windows))]
        {
            let admission = self.lock_admission(id)?;
            let mut options = File::options();
            options.read(true).write(true).create(true).truncate(false);
            #[cfg(unix)]
            options.mode(0o600);
            let writer = secure_file::open_no_follow(
                &mut options,
                &self.directory(id)?.join("writer.lock"),
            )?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if writer.metadata()?.nlink() != 1 {
                    return Err(io::Error::other("Invalid transcript writer lock"));
                }
            }
            writer.try_lock().map_err(|problem| match problem {
                std::fs::TryLockError::WouldBlock => {
                    io::Error::new(io::ErrorKind::WouldBlock, "Transcript has an active writer")
                }
                std::fs::TryLockError::Error(error) => error,
            })?;
            Ok(ManagedWriterGuard {
                _writer: writer,
                _admission: admission,
            })
        }
    }

    /// Admit only the process named by an already persisted attempt marker.
    #[cfg(windows)]
    pub fn lock_supervised_writer(
        &self,
        id: &str,
        attempt: &str,
    ) -> io::Result<ManagedWriterGuard> {
        if Uuid::parse_str(attempt).is_err() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid attempt",
            ));
        }
        self.lock_writer_windows(id, Some(attempt))
    }

    /// Clear only the reservation matched by verified job completion.
    #[cfg(windows)]
    pub fn finish_supervised_attempt(
        &self,
        id: &str,
        attempt: &str,
        proof: &windows_job::CompletedJob,
        pin: &SupervisedSessionPin,
    ) -> io::Result<()> {
        if Uuid::parse_str(attempt).is_err() || pin.session_id != id {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid attempt",
            ));
        }
        let directory = &pin.directory;
        let admission =
            windows_private_dir::open_lock_file(directory, std::ffi::OsStr::new("admission.lock"))?;
        admission.try_lock().map_err(|error| match error {
            std::fs::TryLockError::WouldBlock => io::Error::new(
                io::ErrorKind::WouldBlock,
                "Transcript is completing other work",
            ),
            std::fs::TryLockError::Error(error) => error,
        })?;
        let writer =
            windows_private_dir::open_lock_file(directory, std::ffi::OsStr::new("writer.lock"))?;
        writer.try_lock().map_err(|error| match error {
            std::fs::TryLockError::WouldBlock => {
                io::Error::new(io::ErrorKind::WouldBlock, "Transcript has an active writer")
            }
            std::fs::TryLockError::Error(error) => error,
        })?;
        let mut marker = windows_private_dir::open_session_file_for_removal(
            directory,
            std::ffi::OsStr::new("admission-unresolved.json"),
        )?;
        let mut bytes = Vec::new();
        (&mut marker).take(16 * 1024 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > 16 * 1024 {
            return Err(io::Error::other("Invalid session reservation"));
        }
        let value: Value = serde_json::from_slice(&bytes)?;
        if value["version"] != 1
            || value["session"] != id
            || value["attempt"] != attempt
            || value["child_pid"] != proof.child_pid
            || value["child_start"] != proof.child_start
            || value["directory_volume"] != pin.volume
            || value["directory_file_id"] != pin.file_id
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Session reservation does not match the completed job",
            ));
        }
        windows_private_dir::remove_held_file(&marker)?;
        drop(marker);
        windows_private_dir::sync_held_directory(directory)
    }

    #[cfg(windows)]
    fn lock_writer_windows(
        &self,
        id: &str,
        expected_attempt: Option<&str>,
    ) -> io::Result<ManagedWriterGuard> {
        let directory = windows_private_dir::open_session_directory(&self.directory(id)?)?;
        let admission = windows_private_dir::open_lock_file(
            &directory,
            std::ffi::OsStr::new("admission.lock"),
        )?;
        admission.try_lock().map_err(|problem| match problem {
            std::fs::TryLockError::WouldBlock => io::Error::new(
                io::ErrorKind::WouldBlock,
                "Transcript is completing other work",
            ),
            std::fs::TryLockError::Error(error) => error,
        })?;
        // Inspect recovery markers relative to the same retained directory.
        // A broken link or any other object at either name blocks a new writer.
        let dir = cap_std::fs::Dir::from_std_file(File::from(directory.try_clone()?));
        match dir.symlink_metadata("claim-reservation.json") {
            Ok(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "Transcript has unresolved earlier work",
                ));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
        match (
            dir.symlink_metadata("admission-unresolved.json"),
            expected_attempt,
        ) {
            (Err(error), None) if error.kind() == io::ErrorKind::NotFound => (),
            (Ok(_), Some(attempt)) => {
                let marker = windows_private_dir::open_session_file_for_read(
                    &directory,
                    std::ffi::OsStr::new("admission-unresolved.json"),
                )?;
                let mut bytes = Vec::new();
                marker.take(16 * 1024 + 1).read_to_end(&mut bytes)?;
                if bytes.len() > 16 * 1024 {
                    return Err(io::Error::other("Invalid session reservation"));
                }
                let value: Value = serde_json::from_slice(&bytes)?;
                let pid = std::process::id();
                let (volume, file_id) = windows_private_dir::identity(&directory)?;
                if value["version"] != 1
                    || value["session"] != id
                    || value["attempt"] != attempt
                    || value["child_pid"] != pid
                    || value["child_start"] != process_identity::start(pid)?
                    || value["directory_volume"] != volume
                    || value["directory_file_id"] != file_id
                {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "Session reservation does not match this process",
                    ));
                }
            }
            (Err(error), _) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "Transcript has unresolved earlier work",
                ));
            }
        }
        let writer =
            windows_private_dir::open_lock_file(&directory, std::ffi::OsStr::new("writer.lock"))?;
        writer.try_lock().map_err(|problem| match problem {
            std::fs::TryLockError::WouldBlock => {
                io::Error::new(io::ErrorKind::WouldBlock, "Transcript has an active writer")
            }
            std::fs::TryLockError::Error(error) => error,
        })?;
        Ok(ManagedWriterGuard {
            _writer: writer,
            _admission: admission,
            _directory: directory,
            session_id: id.to_owned(),
        })
    }

    pub fn owner(&self, id: &str) -> io::Result<Option<Value>> {
        let dir = self.directory(id)?;
        let mut options = File::options();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        options.mode(0o600);
        let lock = secure_file::open_no_follow(&mut options, &dir.join("writer.lock"))?;
        match lock.try_lock() {
            Ok(()) => match self.lock_admission(id) {
                Ok(_) => Ok(None),
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    Ok(Some(serde_json::json!({"surface":"cleanup", "busy":true})))
                }
                Err(error) => Err(error),
            },
            Err(std::fs::TryLockError::WouldBlock) => Ok(Some(
                fs::read(dir.join("owner.json"))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                    .unwrap_or_else(|| serde_json::json!({"surface":"acquiring"})),
            )),
            Err(std::fs::TryLockError::Error(e)) => Err(e),
        }
    }
}

impl Registry {
    /// The spool owns delivery receipts. The actual conversation remains in Pi.
    pub fn enqueue(
        &self,
        session: &str,
        key: &str,
        source: &str,
        entry: Option<&str>,
        message: &str,
    ) -> io::Result<()> {
        self.enqueue_with(
            session,
            key,
            source,
            entry,
            message,
            serde_json::Value::Null,
            false,
        )
    }

    pub fn enqueue_with(
        &self,
        session: &str,
        key: &str,
        source: &str,
        entry: Option<&str>,
        message: &str,
        delivery: Value,
        held: bool,
    ) -> io::Result<()> {
        self.get(session)?;
        let mut dir = self.directory(session)?.join("mail");
        if held {
            dir = dir.join("held");
        }
        #[cfg(unix)]
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&dir)?;
        #[cfg(windows)]
        fs::create_dir_all(&dir)?;
        if key.is_empty()
            || key.len() > 180
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(&b))
        {
            return Err(io::Error::other("Invalid delivery key"));
        }
        let envelope = serde_json::json!({"version":1,"key":key,"source":source,"origin_entry":entry,"target":session,"text":message,"delivery":delivery});
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        serde_json::to_writer(&mut file, &envelope)?;
        file.as_file().sync_all()?;
        match file.persist_noclobber(dir.join(mail_filename::envelope(key))) {
            Ok(_) => sync_directory(&dir),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            Err(e) => Err(e.error),
        }
    }
}

//! Isolated Linux process supervisor. This runs in a dedicated helper process,
//! never in the desktop/server process. A successful return means the direct
//! child and every child adopted by this subreaper have been reaped. It does
//! not establish whether remote services or pre-existing processes stopped.

use std::{ffi::OsString, io, process::Command};

/// The channel belongs to one helper launch. A receipt is evidence only after
/// the same child exits successfully and its complete channel is validated.
#[cfg(target_os = "linux")]
pub struct ParentReceipt {
    attempt: String,
    stream: tokio::net::UnixStream,
}

/// Transfer the already locked admission file into one helper launch. The
/// helper verifies its identity against the session before using it.
#[cfg(target_os = "linux")]
pub fn attach_claim_admission(
    command: &mut tokio::process::Command,
    admission: std::fs::File,
) -> io::Result<()> {
    use std::{
        os::fd::{AsRawFd, FromRawFd, OwnedFd},
        sync::Arc,
    };
    let duplicate = unsafe { libc::fcntl(admission.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 201) };
    if duplicate < 0 {
        return Err(io::Error::last_os_error());
    }
    let source = Arc::new(unsafe { OwnedFd::from_raw_fd(duplicate) });
    command.env("TILLER_CLAIM_ADMISSION_FD", "198");
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(source.as_raw_fd(), 198) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn attach_receipt(
    command: &mut tokio::process::Command,
    attempt: &str,
) -> io::Result<ParentReceipt> {
    use std::{
        os::{
            fd::{AsRawFd, FromRawFd, OwnedFd},
            unix::net::UnixStream,
        },
        sync::Arc,
    };
    let attempt = uuid::Uuid::parse_str(attempt)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid attempt identity"))?
        .to_string();
    let (parent, child) = UnixStream::pair()?;
    parent.set_nonblocking(true)?;
    // Reserve a source descriptor away from Pi's key fd 3 and the target fd.
    let duplicate = unsafe { libc::fcntl(child.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 201) };
    if duplicate < 0 {
        return Err(io::Error::last_os_error());
    }
    let source = Arc::new(unsafe { OwnedFd::from_raw_fd(duplicate) });
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(source.as_raw_fd(), 200) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(ParentReceipt {
        attempt,
        stream: tokio::net::UnixStream::from_std(parent)?,
    })
}

#[cfg(target_os = "linux")]
impl ParentReceipt {
    pub async fn validate(mut self) -> io::Result<()> {
        use tokio::io::AsyncReadExt;
        let mut bytes = Vec::new();
        self.stream.take(4097).read_to_end(&mut bytes).await?;
        if bytes.len() > 4096 {
            return Err(io::Error::other("supervisor receipt too large"));
        }
        if bytes.last() != Some(&b'\n') {
            return Err(io::Error::other("incomplete supervisor receipt"));
        }
        let mut settled = false;
        let mut pending = false;
        for line in bytes[..bytes.len() - 1].split(|byte| *byte == b'\n') {
            let value: serde_json::Value = serde_json::from_slice(line)?;
            if value["version"] != 1 || value["attempt"] != self.attempt {
                return Err(io::Error::other("supervisor receipt identity mismatch"));
            }
            match value["type"].as_str() {
                Some("cleanup_pending")
                    if !pending
                        && !settled
                        && value.as_object().is_some_and(|object| object.len() == 3) =>
                {
                    pending = true
                }
                Some("settled")
                    if !settled
                        && value["local_descendants_reaped"] == true
                        && value.as_object().is_some_and(|object| {
                            object.len() == 6
                                && [
                                    "version",
                                    "attempt",
                                    "type",
                                    "leader_exit_code",
                                    "leader_signal",
                                    "local_descendants_reaped",
                                ]
                                .iter()
                                .all(|key| object.contains_key(*key))
                        })
                        && ((value["leader_exit_code"]
                            .as_i64()
                            .is_some_and(|code| (0..=255).contains(&code))
                            && value["leader_signal"].is_null())
                            || (value["leader_signal"]
                                .as_i64()
                                .is_some_and(|signal| (1..=127).contains(&signal))
                                && value["leader_exit_code"].is_null())) =>
                {
                    settled = true
                }
                _ => return Err(io::Error::other("invalid supervisor receipt sequence")),
            }
        }
        if settled {
            Ok(())
        } else {
            Err(io::Error::other("supervisor did not confirm cleanup"))
        }
    }
}

#[cfg(target_os = "linux")]
pub fn run(args: &[OsString]) -> io::Result<i32> {
    use std::time::{Duration, Instant};
    use std::{
        fs::{self, File},
        io::Write,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::{
                fs::{MetadataExt, OpenOptionsExt},
                process::{CommandExt, ExitStatusExt},
            },
        },
        path::Path,
    };

    let [attempt, fd, timeout_ms, transcript, program, arguments @ ..] = args else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "missing supervisor arguments",
        ));
    };
    let attempt = attempt
        .to_str()
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid attempt identity"))?;
    // Descriptor 3 belongs to the existing provider-key handoff.
    let fd = fd
        .to_str()
        .and_then(|s| s.parse::<i32>().ok())
        .filter(|fd| *fd > 3)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid receipt descriptor"))?;
    let timeout = timeout_ms
        .to_str()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|value| (1..=300_000).contains(value))
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid cleanup timeout"))?;
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let status_flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if status_flags < 0
        || unsafe { libc::fcntl(fd, libc::F_SETFL, status_flags | libc::O_NONBLOCK) } < 0
    {
        return Err(io::Error::last_os_error());
    }
    // CLOEXEC prevents ordinary inheritance. It is not authentication against
    // another process running as the same user. A receiver must also wait for
    // successful helper exit and reject missing, malformed or extra records.
    let mut receipt = unsafe { File::from_raw_fd(fd) };
    // This helper is a separate, single-purpose process; do not set this flag
    // in the Tiller server, which must not adopt unrelated process trees.
    if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if unsafe { libc::signal(libc::SIGCHLD, libc::SIG_DFL) } == libc::SIG_ERR {
        return Err(io::Error::last_os_error());
    }
    let transcript = fs::canonicalize(Path::new(transcript))?;
    let id = transcript
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid transcript"))?;
    let native = transcript
        .parent()
        .filter(|path| path.file_name().is_some_and(|name| name == "native-v1"))
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid transcript root"))?;
    let profile = native
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing profile"))?;
    let registry = tiller_native_sessions::Registry::at(profile);
    let session = registry.get(id)?;
    if registry.directory(id)?.canonicalize()? != transcript
        || session.cwd != std::env::current_dir()?.canonicalize()?
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "transcript does not match the project",
        ));
    }
    let mut claim_transfer_identity = None;
    let admission = if let Some(inherited) = std::env::var_os("TILLER_CLAIM_ADMISSION_FD") {
        let inherited = inherited
            .to_str()
            .and_then(|s| s.parse::<i32>().ok())
            .filter(|candidate| *candidate > 3 && *candidate != fd)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid claim reservation descriptor",
                )
            })?;
        let held = unsafe { File::from_raw_fd(inherited) };
        let held_meta = held.metadata()?;
        let path_meta = fs::symlink_metadata(transcript.join("admission.lock"))?;
        if !held_meta.is_file()
            || !path_meta.is_file()
            || held_meta.dev() != path_meta.dev()
            || held_meta.ino() != path_meta.ino()
            || unsafe { libc::flock(inherited, libc::LOCK_EX | libc::LOCK_NB) } != 0
        {
            return Err(io::Error::other("claim reservation changed"));
        }
        let transfer_file = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(transcript.join("claim-reservation.json"))?;
        let transfer_metadata = transfer_file.metadata()?;
        if !transfer_metadata.is_file() {
            return Err(io::Error::other("invalid claim reservation"));
        }
        let transfer: serde_json::Value = serde_json::from_reader(transfer_file)?;
        if transfer["version"] != 1
            || transfer["session"] != id
            || transfer["attempt"] != attempt.to_string()
        {
            return Err(io::Error::other("claim reservation does not match attempt"));
        }
        claim_transfer_identity = Some((transfer_metadata.dev(), transfer_metadata.ino()));
        let flags = unsafe { libc::fcntl(inherited, libc::F_GETFD) };
        if flags < 0
            || unsafe { libc::fcntl(inherited, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0
        {
            return Err(io::Error::last_os_error());
        }
        held
    } else {
        registry.lock_admission(id)?
    };
    if claim_transfer_identity.is_some() {
        // This marker is durable before any provider process can start. If it
        // exists after a crash, absence of a process is not proof of non-start.
        let mut started = File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(transcript.join(format!("claim-started-{attempt}.json")))?;
        serde_json::to_writer(
            &mut started,
            &serde_json::json!({"version":1,"session":id,"attempt":attempt.to_string()}),
        )?;
        started.sync_all()?;
        File::open(&transcript)?.sync_all()?;
    }
    let marker = transcript.join("admission-unresolved.json");
    let mut intent = File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&marker)?;
    serde_json::to_writer(
        &mut intent,
        &serde_json::json!({"version":1,"session":id,"attempt":attempt.to_string()}),
    )?;
    intent.sync_all()?;
    let intent_identity = intent.metadata()?;
    File::open(&transcript)?.sync_all()?;
    // Provider group signals must not kill the independent reaper.
    let admission_fd = admission.as_raw_fd();
    let (mut namespace, mut command) = if std::env::var_os("TILLER_REVIEW_NAMESPACE").is_some() {
        let (ns, cmd) = crate::review_namespace::ReviewNamespace::prepare(
            profile, id, attempt, program, arguments,
        )?;
        (Some(ns), cmd)
    } else {
        let mut cmd = Command::new(program);
        cmd.args(arguments).env_remove("TILLER_NATIVE_HOST_PID_FD");
        (None, cmd)
    };
    command
        .process_group(0)
        .env_remove("TILLER_CLAIM_ADMISSION_FD")
        .env("TILLER_ADMISSION_FD", "199")
        .env("TILLER_ADMISSION_ATTEMPT", attempt.to_string());
    unsafe {
        command.pre_exec(move || {
            if admission_fd == 199 {
                if libc::fcntl(199, libc::F_SETFD, 0) < 0 {
                    return Err(io::Error::last_os_error());
                }
            } else if libc::dup2(admission_fd, 199) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut leader = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            if let Some(ns) = namespace.as_mut() {
                ns.save_cleanup(None, true)?;
            }
            // No provider was started. Remove only the marker created by this
            // attempt; if identity or durable cleanup fails, leave recovery to
            // the next owner rather than touching another attempt's marker.
            if let Ok(current) = fs::symlink_metadata(&marker)
                && current.is_file()
                && current.dev() == intent_identity.dev()
                && current.ino() == intent_identity.ino()
                && fs::remove_file(&marker).is_ok()
            {
                let _ = File::open(&transcript).and_then(|directory| directory.sync_all());
            }
            return Err(error);
        }
    };
    drop(command);
    // Even when namespace setup fails the child may have forked. Keep the
    // reservation through the same waitpid/ECHILD boundary as normal exit.
    let startup_error = namespace
        .as_mut()
        .and_then(|ns| ns.provide_host_pid(&mut leader).err());
    if startup_error.is_some() {
        let _ = leader.kill();
    }
    // The supervised program keeps its original SIGPIPE disposition. If the
    // reader disappears, this helper must still wait for its local children.
    let can_report = unsafe { libc::signal(libc::SIGPIPE, libc::SIG_IGN) } != libc::SIG_ERR;
    let mut deadline = None;
    let mut notice_sent = false;
    let mut write_failed = !can_report;
    let mut evidence_lost = false;
    let mut leader_status = None;
    loop {
        if leader_status.is_none() {
            if namespace.is_some() {
                // The parent owns the only other endpoint. On a desktop crash
                // tear down this namespace, then wait for the adopted children.
                let mut peer = libc::pollfd {
                    fd,
                    events: libc::POLLRDHUP,
                    revents: 0,
                };
                if unsafe { libc::poll(&mut peer, 1, 0) } == 1
                    && peer.revents & (libc::POLLHUP | libc::POLLRDHUP) != 0
                {
                    let _ = leader.kill();
                }
            }
            match leader.try_wait() {
                Ok(status) => leader_status = status,
                Err(_) => {
                    evidence_lost = true;
                    deadline.get_or_insert_with(Instant::now);
                }
            }
            if leader_status.is_some() {
                deadline = Some(Instant::now() + Duration::from_millis(timeout));
            }
        } else {
            let mut child_status = 0;
            let result = unsafe { libc::waitpid(-1, &mut child_status, libc::WNOHANG) };
            if result > 0 {
                continue;
            }
            if result < 0 {
                let error = io::Error::last_os_error();
                match error.raw_os_error() {
                    Some(libc::EINTR) => continue,
                    Some(libc::ECHILD) => break,
                    _ => {
                        evidence_lost = true;
                        deadline.get_or_insert_with(Instant::now);
                    }
                }
            }
        }
        if !notice_sent && deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            let notice = serde_json::json!({"version":1,"attempt":attempt.to_string(),"type":if evidence_lost {"cleanup_unknown"} else {"cleanup_pending"}});
            if !write_failed {
                write_failed = serde_json::to_writer(&mut receipt, &notice).is_err()
                    || receipt.write_all(b"\n").is_err()
                    || receipt.flush().is_err();
            }
            notice_sent = true;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    let status = leader_status.expect("leader has exited before descendant wait");
    let outcome = serde_json::json!({
        "version": 1, "attempt": attempt.to_string(), "type": "settled",
        "leader_exit_code": status.code(), "leader_signal": status.signal(),
        "local_descendants_reaped": true,
    });
    if !evidence_lost && let Some(ns) = namespace.as_mut() {
        ns.save_cleanup(Some(status), startup_error.is_some())?;
    }
    if (write_failed && namespace.is_none()) || evidence_lost {
        return Err(io::Error::other("supervisor cleanup could not be verified"));
    }
    let report = serde_json::to_writer(&mut receipt, &outcome)
        .map_err(io::Error::other)
        .and_then(|_| receipt.write_all(b"\n"))
        .and_then(|_| receipt.flush());
    // An orphaned review has a durable cleanup record independent of the parent socket.
    if namespace.is_none() {
        report?;
    }
    let current_marker = fs::symlink_metadata(&marker)?;
    if !current_marker.is_file()
        || current_marker.dev() != intent_identity.dev()
        || current_marker.ino() != intent_identity.ino()
    {
        return Err(io::Error::other(
            "attempt reservation changed during cleanup",
        ));
    }
    fs::remove_file(&marker)?;
    if let Some((device, inode)) = claim_transfer_identity {
        let transfer_path = transcript.join("claim-reservation.json");
        let current = fs::symlink_metadata(&transfer_path)?;
        if !current.is_file() || current.dev() != device || current.ino() != inode {
            return Err(io::Error::other("claim reservation changed during cleanup"));
        }
        fs::remove_file(transfer_path)?;
    }
    File::open(&transcript)?.sync_all()?;
    if let Some(error) = startup_error {
        return Err(error);
    }
    Ok(0)
}

#[cfg(not(target_os = "linux"))]
pub fn run(_args: &[OsString]) -> io::Result<i32> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "attempt supervision requires Linux",
    ))
}

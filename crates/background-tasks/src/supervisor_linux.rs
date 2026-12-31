//! A dedicated subreaper for one task; never installed in the host process.
use std::{
    ffi::OsString,
    fs,
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{
            ffi::OsStringExt,
            net::UnixStream,
            process::{CommandExt, ExitStatusExt},
        },
    },
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

static STOP: AtomicBool = AtomicBool::new(false);
pub(crate) const MAX_COMMAND_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const READY: &[u8] = b"TILLER_TASK_READY_V1\n";

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CommandRequest {
    pub program: Vec<u8>,
    pub arguments: Vec<Vec<u8>>,
    pub environment: Vec<(Vec<u8>, Vec<u8>)>,
}

extern "C" fn request_stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}

// Only this dedicated helper creates children. Once their parents exit, the
// kernel reparents those descendants to this subreaper. No other process may
// reap them while we read the list and open their pidfds.
fn stop_adopted_children() -> io::Result<()> {
    let children = fs::read_to_string(format!("/proc/self/task/{}/children", std::process::id()))?;
    for value in children.split_whitespace() {
        let pid: libc::pid_t = value
            .parse()
            .map_err(|_| io::Error::other("Invalid child identity"))?;
        if pid <= 0 {
            return Err(io::Error::other("Invalid child identity"));
        }
        // SAFETY: scalar syscall arguments; the result is checked before ownership transfer.
        let raw = unsafe { libc::syscall(libc::SYS_pidfd_open, pid, 0) } as i32;
        if raw < 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ESRCH) {
                continue;
            }
            return Err(error);
        }
        // SAFETY: pidfd_open returned a new descriptor.
        let handle = unsafe { OwnedFd::from_raw_fd(raw) };
        // SAFETY: handle identifies this helper's unreaped child; no process-group signal is used.
        let result = unsafe {
            libc::syscall(
                libc::SYS_pidfd_send_signal,
                handle.as_raw_fd(),
                libc::SIGKILL,
                std::ptr::null::<libc::siginfo_t>(),
                0,
            )
        };
        if result < 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
    }
    Ok(())
}

/// Run one background task under a private receipt channel.
/// Arguments are attempt UUID, parent PID and a private bidirectional descriptor.
pub fn run(args: &[OsString]) -> io::Result<i32> {
    let [attempt, parent, descriptor] = args else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing task supervisor arguments",
        ));
    };
    let attempt = attempt
        .to_str()
        .and_then(|value| uuid::Uuid::parse_str(value).ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid task identity"))?;
    let parent = parent
        .to_str()
        .and_then(|value| value.parse::<libc::pid_t>().ok())
        .filter(|pid| *pid > 1)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid task parent"))?;
    let descriptor = descriptor
        .to_str()
        .and_then(|value| value.parse::<i32>().ok())
        .filter(|fd| *fd > 3)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Invalid receipt descriptor"))?;
    let flags = unsafe { libc::fcntl(descriptor, libc::F_GETFD) };
    if flags < 0 || unsafe { libc::fcntl(descriptor, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the caller passed ownership of this descriptor for this process.
    let mut receipt = unsafe { UnixStream::from_raw_fd(descriptor) };
    STOP.store(false, Ordering::Relaxed);
    if unsafe { libc::signal(libc::SIGUSR1, request_stop as libc::sighandler_t) } == libc::SIG_ERR
        || unsafe { libc::signal(libc::SIGPIPE, libc::SIG_IGN) } == libc::SIG_ERR
        || unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0
        || unsafe { libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGUSR1, 0, 0, 0) } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if unsafe { libc::getppid() } != parent || STOP.load(Ordering::Relaxed) {
        return Err(io::Error::other("Task parent disappeared before launch"));
    }
    receipt.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut length = [0u8; 4];
    receipt.read_exact(&mut length)?;
    let length = u32::from_be_bytes(length) as usize;
    if length == 0 || length > MAX_COMMAND_BYTES {
        return Err(io::Error::other("Invalid task command frame"));
    }
    let mut bytes = vec![0; length];
    receipt.read_exact(&mut bytes)?;
    let request = serde_json::from_slice::<CommandRequest>(&bytes);
    bytes.fill(0);
    let request = request?;
    let mut extra = [0u8; 1];
    if receipt.read(&mut extra)? != 0 {
        return Err(io::Error::other("Unexpected task command data"));
    }
    receipt.set_read_timeout(None)?;
    if request.program.is_empty()
        || request.program.contains(&0)
        || request.arguments.len() > 4096
        || request.environment.len() > 65536
        || request.arguments.iter().any(|value| value.contains(&0))
        || request.environment.iter().any(|(key, value)| {
            key.is_empty() || key.contains(&0) || key.contains(&b'=') || value.contains(&0)
        })
    {
        return Err(io::Error::other("Invalid task command"));
    }
    let mut command = Command::new(OsString::from_vec(request.program));
    command
        .args(request.arguments.into_iter().map(OsString::from_vec))
        .env_clear()
        .envs(
            request
                .environment
                .into_iter()
                .map(|(key, value)| (OsString::from_vec(key), OsString::from_vec(value))),
        )
        .stdin(Stdio::null())
        .process_group(0);
    if unsafe { libc::getppid() } != parent || STOP.load(Ordering::Relaxed) {
        return Err(io::Error::other("Task parent disappeared before launch"));
    }
    let supervisor_pid = unsafe { libc::getpid() };
    // SAFETY: restoring SIGPIPE's disposition is async-signal-safe before exec.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) != 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() != supervisor_pid {
                return Err(io::Error::from_raw_os_error(libc::ECHILD));
            }
            if libc::signal(libc::SIGPIPE, libc::SIG_DFL) == libc::SIG_ERR {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut leader = command.spawn()?;
    if receipt
        .write_all(READY)
        .and_then(|_| receipt.flush())
        .is_err()
    {
        // The parent may have disappeared after launch. Keep ownership and
        // stop the task tree rather than abandoning it.
        STOP.store(true, Ordering::Relaxed);
    }
    let mut status = None;
    let mut stopped = false;
    let mut evidence_lost = false;
    let mut pending_reported = false;
    loop {
        if STOP.load(Ordering::Relaxed) {
            stopped = true;
            if status.is_none() {
                let _ = leader.kill();
            }
        }
        if status.is_none() {
            match leader.try_wait() {
                Ok(result) => status = result,
                Err(_) => {
                    evidence_lost = true;
                    let _ = leader.kill();
                }
            }
        } else {
            let mut child_status = 0;
            // SAFETY: this helper owns all its children; WNOHANG does not block.
            let result = unsafe { libc::waitpid(-1, &mut child_status, libc::WNOHANG) };
            if result > 0 {
                continue;
            }
            if result < 0 {
                match io::Error::last_os_error().raw_os_error() {
                    Some(libc::EINTR) => continue,
                    Some(libc::ECHILD) => break,
                    _ => evidence_lost = true,
                }
            }
            if stopped && stop_adopted_children().is_err() {
                evidence_lost = true;
            }
        }
        if evidence_lost && !pending_reported {
            let pending = serde_json::json!({"version":1,"attempt":attempt.to_string(),"type":"cleanup_unknown"});
            if serde_json::to_writer(&mut receipt, &pending).is_ok() {
                let _ = receipt.write_all(b"\n");
            }
            pending_reported = true;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    if evidence_lost {
        return Err(io::Error::other("Task cleanup could not be verified"));
    }
    let status = status.ok_or_else(|| io::Error::other("Task exit status is unavailable"))?;
    serde_json::to_writer(
        &mut receipt,
        &serde_json::json!({
            "version":1,"attempt":attempt.to_string(),"type":"settled",
            "code":status.code(),"signal":status.signal(),"stopped":stopped,
            "local_descendants_reaped":true
        }),
    )?;
    receipt.write_all(b"\n")?;
    receipt.flush()?;
    Ok(0)
}

//! Unix process groups and private output files for background tasks.
use super::{LaunchRequest, TaskExitStatus};
use std::{
    fs, io,
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        process::ExitStatusExt,
    },
    path::Path,
    process::{ExitStatus, Stdio},
};
use tokio::process::{Child, Command};

pub(super) enum ProcessIdentity {
    Group(i32),
    #[cfg(target_os = "linux")]
    Supervisor {
        pid: i32,
        attempt: uuid::Uuid,
        receipt: Option<tokio::net::UnixStream>,
    },
}
pub(super) type OutputRootGuard = ();

#[cfg(target_os = "linux")]
pub(super) struct SupervisorConfig {
    pub executable: std::path::PathBuf,
    pub prefix: Vec<std::ffi::OsString>,
}

pub(super) fn prepare_output_root(path: &Path) -> io::Result<OutputRootGuard> {
    fs::create_dir_all(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

pub(super) fn create_output(path: &Path, _guard: &OutputRootGuard) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

pub(super) fn shell_command(request: &LaunchRequest) -> io::Result<Command> {
    #[cfg(target_os = "macos")]
    let shell = "/bin/sh";
    #[cfg(not(target_os = "macos"))]
    let shell = "/usr/bin/sh";
    let mut command = Command::new(shell);
    command.arg("-c").arg(&request.script);
    Ok(command)
}

pub(super) fn spawn(
    mut command: Command,
    directory: &Path,
) -> io::Result<(Child, ProcessIdentity)> {
    command
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0);
    let child = command.spawn()?;
    let group = child
        .id()
        .ok_or_else(|| io::Error::other("The command exited before its process ID was read."))?
        as i32;
    Ok((child, ProcessIdentity::Group(group)))
}

#[cfg(target_os = "linux")]
pub(super) async fn spawn_supervised(
    task: super::TaskCommand,
    directory: &Path,
    attempt: uuid::Uuid,
    supervisor: &SupervisorConfig,
) -> io::Result<(Child, ProcessIdentity)> {
    use std::{
        os::fd::{AsRawFd, FromRawFd, OwnedFd},
        sync::Arc,
        time::Duration,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut bytes = task.into_linux_wire()?;
    let (parent, child_end) = std::os::unix::net::UnixStream::pair()?;
    parent.set_nonblocking(true)?;
    // SAFETY: child_end is live and fcntl returns a new descriptor on success.
    let raw = unsafe { libc::fcntl(child_end.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 201) };
    if raw < 0 {
        return Err(io::Error::last_os_error());
    }
    let source = Arc::new(unsafe { OwnedFd::from_raw_fd(raw) });
    drop(child_end);
    let mut command = Command::new(&supervisor.executable);
    command
        .args(&supervisor.prefix)
        .arg(attempt.to_string())
        .arg(std::process::id().to_string())
        .arg("200")
        .env_clear()
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // SAFETY: dup2 is async-signal-safe and the source stays alive until spawn.
    unsafe {
        command.pre_exec(move || {
            if libc::dup2(source.as_raw_fd(), 200) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn()?;
    drop(command);
    let pid = child
        .id()
        .ok_or_else(|| io::Error::other("Task supervisor ID is unavailable"))? as i32;
    let mut stream = tokio::net::UnixStream::from_std(parent)?;
    let transfer = async {
        stream
            .write_all(&(bytes.len() as u32).to_be_bytes())
            .await?;
        stream.write_all(&bytes).await?;
        stream.shutdown().await?;
        let mut ready = vec![0u8; crate::supervisor_linux::READY.len()];
        stream.read_exact(&mut ready).await?;
        if ready != crate::supervisor_linux::READY {
            return Err(io::Error::other("Invalid supervisor handshake"));
        }
        Ok(())
    };
    let transferred = matches!(
        tokio::time::timeout(Duration::from_secs(5), transfer).await,
        Ok(Ok(()))
    );
    bytes.fill(0);
    if !transferred {
        let _ = stream.shutdown().await;
        // The helper cannot launch a command until it has received the complete frame.
        // If that boundary was crossed, request cleanup and report unknown on missing evidence.
        unsafe {
            libc::kill(pid, libc::SIGUSR1);
        }
    }
    Ok((
        child,
        ProcessIdentity::Supervisor {
            pid,
            attempt,
            receipt: Some(stream),
        },
    ))
}

pub(super) fn stop(process: &ProcessIdentity) -> io::Result<()> {
    // The child remains unreaped while its pipes are open, so the group ID is
    // not reused before the monitor finishes cancellation.
    let (pid, signal) = match process {
        ProcessIdentity::Group(group) => (-*group, libc::SIGKILL),
        #[cfg(target_os = "linux")]
        ProcessIdentity::Supervisor { pid, .. } => (*pid, libc::SIGUSR1),
    };
    if unsafe { libc::kill(pid, signal) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn settled(_group: &ProcessIdentity) -> io::Result<bool> {
    Ok(true)
}

pub(super) async fn exit_status(
    process: &mut ProcessIdentity,
    status: ExitStatus,
    stopped: bool,
) -> io::Result<TaskExitStatus> {
    match process {
        ProcessIdentity::Group(_) => Ok(TaskExitStatus {
            success: !stopped && status.success(),
            code: status.code(),
            signal: status.signal(),
            stopped,
        }),
        #[cfg(target_os = "linux")]
        ProcessIdentity::Supervisor {
            attempt, receipt, ..
        } => {
            use tokio::io::AsyncReadExt;
            if !status.success() {
                return Err(io::Error::other("Task supervisor did not confirm cleanup"));
            }
            let mut bytes = Vec::new();
            let stream = receipt
                .take()
                .ok_or_else(|| io::Error::other("Missing task receipt"))?;
            tokio::time::timeout(
                std::time::Duration::from_secs(2),
                stream.take(4097).read_to_end(&mut bytes),
            )
            .await
            .map_err(|_| io::Error::other("Task receipt timed out"))??;
            if bytes.len() > 4096 || bytes.last() != Some(&b'\n') {
                return Err(io::Error::other("Invalid task receipt"));
            }
            let value: serde_json::Value = serde_json::from_slice(&bytes)?;
            let fields = value
                .as_object()
                .ok_or_else(|| io::Error::other("Invalid task receipt"))?;
            if fields.len() != 7
                || value["version"] != 1
                || value["attempt"] != attempt.to_string()
                || value["type"] != "settled"
                || value["local_descendants_reaped"] != true
            {
                return Err(io::Error::other("Task receipt did not confirm cleanup"));
            }
            let code = value["code"]
                .as_i64()
                .and_then(|value| i32::try_from(value).ok())
                .filter(|value| (0..=255).contains(value));
            let signal = value["signal"]
                .as_i64()
                .and_then(|value| i32::try_from(value).ok())
                .filter(|value| (1..=127).contains(value));
            if !(code.is_some() && value["signal"].is_null()
                || signal.is_some() && value["code"].is_null())
            {
                return Err(io::Error::other("Invalid task exit outcome"));
            }
            let stopped = value["stopped"]
                .as_bool()
                .ok_or_else(|| io::Error::other("Invalid task stop outcome"))?;
            Ok(TaskExitStatus {
                success: code == Some(0) && !stopped,
                code,
                signal,
                stopped,
            })
        }
    }
}

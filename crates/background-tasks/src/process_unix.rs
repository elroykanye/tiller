//! Unix process groups and private output files for background tasks.
use super::LaunchRequest;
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

pub(super) type ProcessIdentity = i32;
pub(super) type OutputRootGuard = ();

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
    Ok((child, group))
}

pub(super) fn stop(group: &ProcessIdentity) -> io::Result<()> {
    // The child remains unreaped while its pipes are open, so the group ID is
    // not reused before the monitor finishes cancellation.
    if unsafe { libc::kill(-*group, libc::SIGKILL) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn settled(_group: &ProcessIdentity) -> io::Result<bool> {
    Ok(true)
}

pub(super) fn signal(status: &ExitStatus) -> Option<i32> {
    status.signal()
}

pub(super) fn synthetic_failure() -> ExitStatus {
    ExitStatus::from_raw(127 << 8)
}

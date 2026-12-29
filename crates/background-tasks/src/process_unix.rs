//! Unix process groups and private output files for background tasks.
use super::LaunchRequest;
use std::{
    fs, io,
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        process::ExitStatusExt,
    },
    path::Path,
    process::ExitStatus,
};
use tokio::process::{Child, Command};

pub(super) type ProcessIdentity = i32;

pub(super) fn prepare_output_root(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

pub(super) fn create_output(path: &Path) -> io::Result<fs::File> {
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

pub(super) fn shell_command(request: &LaunchRequest) -> Command {
    #[cfg(target_os = "macos")]
    let shell = "/bin/sh";
    #[cfg(not(target_os = "macos"))]
    let shell = "/usr/bin/sh";
    let mut command = Command::new(shell);
    command.arg("-c").arg(&request.script);
    command
}

pub(super) fn configure_command(command: &mut Command) {
    command.process_group(0);
}

pub(super) fn process_identity(child: &Child) -> Option<ProcessIdentity> {
    child.id().map(|id| id as i32)
}

pub(super) fn stop(group: &ProcessIdentity) {
    // The child remains unreaped while its pipes are open, so the group ID is
    // not reused before the monitor finishes cancellation.
    unsafe {
        libc::kill(-*group, libc::SIGKILL);
    }
}

pub(super) fn signal(status: &ExitStatus) -> Option<i32> {
    status.signal()
}

pub(super) fn synthetic_failure() -> ExitStatus {
    ExitStatus::from_raw(127 << 8)
}

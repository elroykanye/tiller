//! Windows job containment and user-only task output.
use super::{LaunchRequest, windows_command::WindowsTaskCommand};
use std::{
    fs, io,
    os::windows::io::{BorrowedHandle, OwnedHandle},
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
};
use tiller_native_sessions::{windows_job::ProcessJob, windows_private_dir};
use tokio::process::Child;

pub(super) type OutputRootGuard = Vec<OwnedHandle>;
pub(super) type ProcessIdentity = ProcessJob;

pub(super) fn prepare_output_root(path: &Path) -> io::Result<OutputRootGuard> {
    windows_private_dir::ensure_tree(&std::path::absolute(path)?)
}

pub(super) fn create_output(path: &Path, guard: &OutputRootGuard) -> io::Result<fs::File> {
    let directory = guard
        .last()
        .ok_or_else(|| io::Error::other("Private output directory is unavailable"))?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("Private output filename is unavailable"))?;
    windows_private_dir::create_new_file(directory, name)
}

pub(super) fn shell_command(request: &LaunchRequest) -> io::Result<WindowsTaskCommand> {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| io::Error::other("Windows system directory is unavailable"))?;
    // cmd.exe parses its own full command line, including argv[0]. A forward
    // slash in the executable path can be mistaken for its /C switch.
    let mut command = WindowsTaskCommand::new(root.join("System32").join("cmd.exe"));
    command.args(["/D", "/S", "/C"]);
    // cmd.exe parses its command string itself; normal argv escaping would
    // change embedded quotes. /S removes only the outer wrapper.
    command.raw_arg(format!("\"{}\"", request.script));
    Ok(command)
}

pub(super) fn spawn(
    command: WindowsTaskCommand,
    directory: &Path,
) -> io::Result<(Child, ProcessJob)> {
    let mut command = command.into_suspended();
    command
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn()?;
    let raw = child
        .raw_handle()
        .ok_or_else(|| io::Error::other("Task process handle is unavailable"))?;
    // SAFETY: into_suspended created this child with CREATE_SUSPENDED, and it
    // remains owned and unresumed until the job helper completes.
    let result =
        unsafe { ProcessJob::attach_and_resume_suspended(BorrowedHandle::borrow_raw(raw)) };
    match result {
        Ok(job) => Ok((child, job)),
        Err(error) => {
            let _ = child.start_kill();
            tokio::spawn(async move {
                let _ = child.wait().await;
            });
            Err(error)
        }
    }
}

pub(super) fn stop(job: &ProcessJob) -> io::Result<()> {
    job.terminate()
}

pub(super) fn settled(job: &ProcessJob) -> io::Result<bool> {
    job.active_processes().map(|count| count == 0)
}

pub(super) async fn exit_status(
    _process: &mut ProcessIdentity,
    status: ExitStatus,
    stopped: bool,
) -> io::Result<super::TaskExitStatus> {
    Ok(super::TaskExitStatus {
        success: !stopped && status.success(),
        code: status.code(),
        signal: None,
        stopped,
    })
}

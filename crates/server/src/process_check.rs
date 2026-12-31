//! Contain short-lived checks while keeping their output and timeout behavior shared.
use std::{
    io,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::process::Command;

#[cfg(unix)]
struct CheckGroup(i32);

#[cfg(unix)]
impl Drop for CheckGroup {
    fn drop(&mut self) {
        // This is the group created specifically for this check.
        unsafe {
            libc::kill(-self.0, libc::SIGKILL);
        }
    }
}

pub(super) async fn run(mut command: Command, limit: Duration) -> Option<io::Result<Output>> {
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        command.process_group(0);
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) => return Some(Err(error)),
        };
        let _group = child.id().map(|id| CheckGroup(id as i32));
        tokio::time::timeout(limit, child.wait_with_output())
            .await
            .ok()
    }
    #[cfg(windows)]
    {
        let (child, job) = match super::gate_process_windows::spawn(command) {
            Ok(result) => result,
            Err(error) => return Some(Err(error)),
        };
        let result = tokio::time::timeout(limit, child.wait_with_output())
            .await
            .ok();
        if let Err(error) = super::gate_process_windows::terminate(&job).await {
            return Some(Err(error));
        }
        result
    }
}

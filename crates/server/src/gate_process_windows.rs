//! Start an explicitly configured gate inside a Windows job before it runs.
use std::{io, os::windows::io::BorrowedHandle, time::Duration};
use tiller_native_sessions::windows_job::ProcessJob;
use tokio::process::{Child, Command};

pub(super) fn spawn(mut command: Command) -> io::Result<(Child, ProcessJob)> {
    const CREATE_SUSPENDED: u32 = 0x0000_0004;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW);
    let mut child = command.spawn()?;
    let Some(raw) = child.raw_handle() else {
        let _ = child.start_kill();
        tokio::spawn(async move {
            let _ = child.wait().await;
        });
        return Err(io::Error::other("Gate process handle is unavailable"));
    };
    // SAFETY: this child was created suspended and has not been resumed.
    let job = unsafe { ProcessJob::attach_and_resume_suspended(BorrowedHandle::borrow_raw(raw)) };
    match job {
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

pub(super) async fn terminate(job: &ProcessJob) -> io::Result<()> {
    job.terminate()?;
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if job.active_processes()? == 0 {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Gate processes did not stop"))?
}

//! A terminal-owned job contains its shell and descendants on Windows.
use std::{
    io,
    os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle},
    ptr,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
};

pub(crate) struct TerminalJob(OwnedHandle);

impl TerminalJob {
    /// Call before releasing the shell launcher to create any descendants.
    pub(crate) fn attach(process: BorrowedHandle<'_>) -> io::Result<Self> {
        // SAFETY: both optional arguments are null; the new handle is checked below.
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW returned a uniquely owned handle.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: handle and process remain live; limits has the required layout and size.
        if unsafe {
            SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
            || unsafe { AssignProcessToJobObject(handle.as_raw_handle(), process.as_raw_handle()) }
                == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    /// Wait for the job's active count to reach zero. Individual process handles
    /// can become signalled later; callers requiring confirmed exit must wait for them.
    pub(crate) fn terminate_and_wait_for_empty_job(&self, wait: Duration) -> io::Result<()> {
        // SAFETY: this object owns a live job handle.
        if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let deadline = Instant::now() + wait;
        loop {
            let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
            // SAFETY: accounting points to a writable structure of the required size.
            if unsafe {
                QueryInformationJobObject(
                    self.0.as_raw_handle(),
                    JobObjectBasicAccountingInformation,
                    (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                    std::mem::size_of_val(&accounting) as u32,
                    ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            if accounting.ActiveProcesses == 0 {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Terminal processes are still stopping.",
                ));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        os::windows::io::{AsHandle, FromRawHandle},
        process::{Command, Stdio},
    };
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            WaitForSingleObject,
        },
    };

    #[test]
    fn terminates_launcher_and_detached_descendant() {
        let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
        // No descendant is created until the parent has attached the launcher to the job.
        let script = "process.stdin.once('data',()=>{const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); console.log(c.pid); setInterval(()=>{},1000)})";
        let mut launcher = Command::new(node)
            .args(["-e", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let job = TerminalJob::attach(launcher.as_handle()).unwrap();
        launcher.stdin.take().unwrap().write_all(b"go\n").unwrap();
        let stdout = launcher.stdout.take().unwrap();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = send.send(BufReader::new(stdout).read_line(&mut line).map(|_| line));
        });
        let line = receive
            .recv_timeout(Duration::from_secs(15))
            .unwrap()
            .unwrap();
        let pid = line.trim().parse().unwrap();
        // SAFETY: this opens a synchronization handle for the test-owned child PID.
        let raw = unsafe {
            OpenProcess(
                PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            )
        };
        assert!(!raw.is_null());
        let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
        job.terminate_and_wait_for_empty_job(Duration::from_secs(10))
            .unwrap();
        // SAFETY: the owned process handle is live; wait for actual exit, not only the job count.
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 10_000) },
            WAIT_OBJECT_0
        );
        launcher.wait().unwrap();
    }
}

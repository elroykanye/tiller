//! Terminal use of the shared Windows job containment.
pub(crate) use tiller_native_sessions::windows_job::ProcessJob as TerminalJob;

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Write},
        os::windows::io::{AsHandle, AsRawHandle, FromRawHandle, OwnedHandle},
        process::{Command, Stdio},
        time::Duration,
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

    #[test]
    fn suspended_launcher_runs_only_after_job_attachment() {
        use std::os::windows::process::CommandExt;
        struct ChildGuard(std::process::Child);
        impl Drop for ChildGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
        let script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'}); console.log(c.pid); setInterval(()=>{},1000)";
        let mut child = ChildGuard(
            Command::new(node)
                .args(["-e", script])
                .stdout(Stdio::piped())
                .creation_flags(0x0000_0004) // CREATE_SUSPENDED
                .spawn()
                .unwrap(),
        );
        let stdout = child.0.stdout.take().unwrap();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut line = String::new();
            let _ = send.send(BufReader::new(stdout).read_line(&mut line).map(|_| line));
        });
        assert!(matches!(
            receive.recv_timeout(Duration::from_millis(150)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        // SAFETY: this fixture created the process suspended and has not resumed it.
        let job = unsafe { TerminalJob::attach_and_resume_suspended(child.0.as_handle()) }.unwrap();
        let line = receive
            .recv_timeout(Duration::from_secs(15))
            .unwrap()
            .unwrap();
        let pid = line.trim().parse().unwrap();
        // SAFETY: this opens a synchronization handle to the fixture's descendant.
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
        // SAFETY: descendant owns a live synchronization handle.
        assert_eq!(
            unsafe { WaitForSingleObject(descendant.as_raw_handle(), 10_000) },
            WAIT_OBJECT_0
        );
    }
}

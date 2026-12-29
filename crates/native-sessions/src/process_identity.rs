//! Process-start identity for session ownership. A PID alone can be reused.
//!
//! An identity is only evidence that a particular process was observed; it
//! does not prove that its descendants have stopped or that work was undone.
use std::io;

/// Return a process-start identity for `pid`, or an error if it cannot be read.
/// The Linux value remains the decimal start-tick field used in old records.
pub fn start(pid: u32) -> io::Result<String> {
    if pid == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid process ID",
        ));
    }
    platform::start(pid)
}

#[cfg(target_os = "linux")]
mod platform {
    use std::{fs, io};

    pub fn start(pid: u32) -> io::Result<String> {
        let stat = fs::read_to_string(format!("/proc/{pid}/stat"))?;
        let start = stat
            .rsplit_once(") ")
            .and_then(|(_, fields)| fields.split_whitespace().nth(19))
            .filter(|value| value.bytes().all(|byte| byte.is_ascii_digit()) && !value.is_empty())
            .ok_or_else(|| io::Error::other("Cannot identify the process start"))?;
        Ok(start.to_owned())
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::{
        io,
        mem::{MaybeUninit, size_of},
    };

    pub fn start(pid: u32) -> io::Result<String> {
        let pid = i32::try_from(pid)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Invalid process ID"))?;
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let len = size_of::<libc::proc_bsdinfo>();
        // SAFETY: info points to writable storage of the specified size; the
        // value is read only after proc_pidinfo reports a complete structure.
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                len as i32,
            )
        };
        if read <= 0 {
            return Err(io::Error::last_os_error());
        }
        if read as usize != len {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Incomplete process identity",
            ));
        }
        // SAFETY: proc_pidinfo returned the complete initialized structure.
        let info = unsafe { info.assume_init() };
        if info.pbi_pid != pid as u32
            || info.pbi_start_tvsec == 0
            || info.pbi_start_tvusec >= 1_000_000
        {
            return Err(io::Error::other("Invalid process identity"));
        }
        Ok(format!(
            "macos:{}:{}",
            info.pbi_start_tvsec, info.pbi_start_tvusec
        ))
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::{ffi::c_void, io, ptr};
    type Handle = *mut c_void;
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetProcessTimes(
            process: Handle,
            created: *mut FileTime,
            exited: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
    }
    struct Process(Handle);
    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: this owns a handle returned by OpenProcess.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    pub fn start(pid: u32) -> io::Result<String> {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        // SAFETY: OpenProcess takes scalar arguments and returns an owned handle.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle == ptr::null_mut() {
            return Err(io::Error::last_os_error());
        }
        let process = Process(handle);
        let mut created = FileTime::default();
        let mut exited = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        // SAFETY: process is live and all four pointers refer to writable FILETIME values.
        let ok = unsafe {
            GetProcessTimes(process.0, &mut created, &mut exited, &mut kernel, &mut user)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let ticks = (u64::from(created.high) << 32) | u64::from(created.low);
        if ticks == 0 {
            return Err(io::Error::other("Invalid process identity"));
        }
        Ok(format!("windows:{ticks}"))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
mod platform {
    use std::io;
    pub fn start(_: u32) -> io::Result<String> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Process identity is unavailable on this platform",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        process::{Command, Stdio},
    };

    #[test]
    fn child_wait() {
        if std::env::var_os("TILLER_IDENTITY_CHILD").is_some() {
            let mut byte = [0];
            let _ = std::io::stdin().read(&mut byte);
        }
    }

    #[test]
    fn identifies_current_and_child_process_without_guessing() {
        let own = start(std::process::id()).unwrap();
        assert!(!own.is_empty());
        assert_eq!(start(std::process::id()).unwrap(), own);
        assert!(start(0).is_err());
        assert!(start(u32::MAX).is_err());
        let module = module_path!()
            .split_once("::")
            .map(|(_, path)| path)
            .unwrap();
        let child_test = format!("{module}::child_wait");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &child_test, "--nocapture"])
            .env("TILLER_IDENTITY_CHILD", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        let identity = start(pid).unwrap();
        assert_eq!(start(pid).unwrap(), identity);
        child.stdin.take().unwrap().write_all(b"x").unwrap();
        assert!(child.wait().unwrap().success());
    }
}

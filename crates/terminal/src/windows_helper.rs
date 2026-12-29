//! The Windows terminal launcher waits until its parent has assigned it to a job.
use std::{
    ffi::{OsStr, c_void},
    io,
    os::windows::io::AsRawHandle,
    path::Path,
    process::Command,
};

/// Invoked by the desktop's internal terminal entry point, not as a user command.
pub fn run(history: &OsStr) -> io::Result<i32> {
    let history = Path::new(history);
    let history = history
        .to_str()
        .filter(|_| history.is_absolute())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid terminal history path.",
            )
        })?;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ReadFile(
            handle: *mut c_void,
            buffer: *mut c_void,
            length: u32,
            read: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;
        fn GetConsoleMode(handle: *mut c_void, mode: *mut u32) -> i32;
        fn SetConsoleMode(handle: *mut c_void, mode: u32) -> i32;
    }
    // Read only the barrier bytes: a buffered reader could consume user input meant for the shell.
    let input = io::stdin();
    let mut original_mode = 0u32;
    // SAFETY: the standard input handle is live and mode points to writable storage.
    let is_console = unsafe { GetConsoleMode(input.as_raw_handle(), &mut original_mode) } != 0;
    if is_console {
        const ENABLE_ECHO_INPUT: u32 = 0x0004;
        // SAFETY: this changes only the helper's isolated terminal input mode.
        if unsafe { SetConsoleMode(input.as_raw_handle(), original_mode & !ENABLE_ECHO_INPUT) } == 0
        {
            return Err(io::Error::last_os_error());
        }
    }
    for expected in b"TILLER-START\r" {
        let mut byte = 0u8;
        loop {
            let mut read = 0u32;
            // SAFETY: stdin is live and byte/read point to writable storage for one byte.
            if unsafe {
                ReadFile(
                    input.as_raw_handle(),
                    (&mut byte as *mut u8).cast(),
                    1,
                    &mut read,
                    std::ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            if read != 1 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Terminal start was interrupted.",
                ));
            }
            // ConPTY may translate the final Enter into a line-feed.
            if byte != *expected && !(*expected == b'\r' && byte == b'\n') {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Invalid terminal start.",
                ));
            }
            break;
        }
    }
    if is_console {
        // SAFETY: the handle remains live and original_mode came from GetConsoleMode.
        if unsafe { SetConsoleMode(input.as_raw_handle(), original_mode) } == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let quoted_history = history.replace('\'', "''");
    let setup = format!(
        "Import-Module PSReadLine -ErrorAction SilentlyContinue; if (Get-Module PSReadLine) {{ Set-PSReadLineOption -HistorySavePath '{quoted_history}' }}"
    );
    let system_root = std::env::var_os("SystemRoot")
        .ok_or_else(|| io::Error::other("Windows system directory is unavailable."))?;
    let powershell = Path::new(&system_root)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe");
    let status = Command::new(powershell)
        .args(["-NoLogo", "-NoProfile", "-NoExit", "-Command", &setup])
        .status()?;
    Ok(status.code().unwrap_or(1))
}

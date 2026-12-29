//! Compare a live process's image mapping against this Tiller executable.
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io,
    os::windows::{
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
};
use windows_sys::Win32::{
    Foundation::STILL_ACTIVE,
    Storage::FileSystem::{FILE_EXECUTE, FILE_SHARE_READ, SYNCHRONIZE},
    System::Threading::{
        GetCurrentProcess, GetExitCodeProcess, OpenProcess, PROCESS_QUERY_INFORMATION,
    },
};

// ProcessImageFileMapping compares the given file handle with the kernel's
// executable image mapping. It is a Windows NT interface; an unsupported or
// unexpected status must never be treated as an authenticated peer.
const PROCESS_IMAGE_FILE_MAPPING: u32 = 44;
const STATUS_UNSUCCESSFUL: i32 = 0xc000_0001_u32 as i32;

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationProcess(
        process: *mut c_void,
        class: u32,
        information: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
}

fn open_image(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .access_mode(FILE_EXECUTE | SYNCHRONIZE)
        .share_mode(FILE_SHARE_READ)
        .open(path)
}

fn matches_image(process: *mut c_void, image: &File) -> io::Result<bool> {
    let mut image_handle = image.as_raw_handle();
    // SAFETY: both handles remain live; the kernel reads one HANDLE from the buffer.
    let status = unsafe {
        NtQueryInformationProcess(
            process,
            PROCESS_IMAGE_FILE_MAPPING,
            (&mut image_handle as *mut std::os::windows::io::RawHandle).cast(),
            std::mem::size_of_val(&image_handle) as u32,
            ptr::null_mut(),
        )
    };
    match status {
        0 => Ok(true),
        STATUS_UNSUCCESSFUL => Ok(false),
        _ => Err(io::Error::other(format!(
            "Unable to verify process image (NTSTATUS {status:#x})"
        ))),
    }
}

/// Return a live handle when the PID and this process were created from the
/// same file. Keep the handle while using the connection to prevent PID reuse.
pub fn matching_process(pid: u32) -> io::Result<Option<OwnedHandle>> {
    let image = open_image(&std::env::current_exe()?)?;
    // SAFETY: the pseudo-handle and image handle are valid for this call.
    if !matches_image(unsafe { GetCurrentProcess() }, &image)? {
        return Err(io::Error::other(
            "The running executable no longer matches its file",
        ));
    }
    // SAFETY: OpenProcess returns either null or a new owned process handle.
    let raw = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | SYNCHRONIZE, 0, pid) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut exit_code = 0;
    // SAFETY: the process handle is live and exit_code is writable.
    if unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut exit_code) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if exit_code != STILL_ACTIVE as u32 {
        return Ok(None);
    }
    if matches_image(process.as_raw_handle(), &image)? {
        Ok(Some(process))
    } else {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_current_image_and_rejects_another_executable() {
        assert!(matching_process(std::process::id()).unwrap().is_some());
        let root = std::env::var_os("SystemRoot").unwrap();
        let other = open_image(&std::path::PathBuf::from(root).join("System32/cmd.exe")).unwrap();
        assert!(!matches_image(unsafe { GetCurrentProcess() }, &other).unwrap());
    }
}

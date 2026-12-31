//! Publish a completed directory without replacing an existing destination.
use std::{io, path::Path};

#[cfg(target_os = "linux")]
pub(super) fn directory(source: &Path, destination: &Path) -> io::Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE).map_err(Into::into)
}

#[cfg(target_os = "macos")]
pub(super) fn directory(source: &Path, destination: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    const RENAME_EXCL: u32 = 0x0000_0004;
    let encode = |path: &Path| {
        CString::new(path.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Invalid directory path"))
    };
    let source = encode(source)?;
    let destination = encode(destination)?;
    // SAFETY: both paths are live NUL-terminated strings for this synchronous call.
    if unsafe { renamex_np(source.as_ptr(), destination.as_ptr(), RENAME_EXCL) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn directory(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(existing: *const u16, new: *const u16) -> i32;
    }
    let encode = |path: &Path| -> io::Result<Vec<u16>> {
        let mut value: Vec<_> = path.as_os_str().encode_wide().collect();
        if value.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid directory path",
            ));
        }
        value.push(0);
        Ok(value)
    };
    let source = encode(source)?;
    let destination = encode(destination)?;
    // SAFETY: both paths are live NUL-terminated strings for this synchronous call.
    if unsafe { MoveFileW(source.as_ptr(), destination.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn publishes_complete_directory_without_replacing_existing_directory() {
        let base = std::env::temp_dir().join(format!(
            "tiller-publish-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&base).unwrap();
        let source = base.join("staging");
        let target = base.join("published");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("evidence"), b"first").unwrap();
        directory(&source, &target).unwrap();
        assert_eq!(fs::read(target.join("evidence")).unwrap(), b"first");
        fs::create_dir(&source).unwrap();
        fs::write(source.join("evidence"), b"second").unwrap();
        assert_eq!(
            directory(&source, &target).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(target.join("evidence")).unwrap(), b"first");
        assert_eq!(fs::read(source.join("evidence")).unwrap(), b"second");
        fs::remove_dir_all(base).unwrap();
    }
}

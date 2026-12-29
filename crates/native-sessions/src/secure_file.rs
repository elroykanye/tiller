//! Open session evidence without following a final-component link.
use std::{
    fs::{File, OpenOptions},
    io,
    path::Path,
};

#[cfg(unix)]
pub(crate) fn open_single_link_read(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(io::Error::other("Expected a regular single-link file"));
    }
    Ok(file)
}

#[cfg(windows)]
pub(crate) fn open_single_link_read(path: &Path) -> io::Result<File> {
    open_no_follow(OpenOptions::new().read(true), path)
}

#[cfg(unix)]
pub(crate) fn open_no_follow(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = options
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("Expected a regular session file"));
    }
    Ok(file)
}

#[cfg(windows)]
pub(crate) fn open_no_follow(options: &mut OpenOptions, path: &Path) -> io::Result<File> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    // Open the reparse point itself, then check the opened handle before any
    // caller reads or writes. Do not use this helper with truncate(true).
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    let file = options
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !single_link(&file)?
    {
        return Err(io::Error::other("Expected a regular session file"));
    }
    Ok(file)
}

#[cfg(windows)]
pub(crate) fn single_link(file: &File) -> io::Result<bool> {
    use std::{ffi::c_void, mem::MaybeUninit, os::windows::io::AsRawHandle};
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    struct FileInformation {
        attributes: u32,
        created: FileTime,
        accessed: FileTime,
        written: FileTime,
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandle(
            handle: *mut c_void,
            information: *mut FileInformation,
        ) -> i32;
    }
    let mut information = MaybeUninit::<FileInformation>::uninit();
    // SAFETY: the file owns the handle and the output points to a full native structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: success initialized the whole output structure.
    Ok(unsafe { information.assume_init() }.links == 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn session_lock_excludes_other_openers_and_rejects_links() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("writer.lock");
        let first = crate::open_session_lock(&path).unwrap();
        first.try_lock().unwrap();
        let second = crate::open_session_lock(&path).unwrap();
        assert!(second.try_lock().is_err());
        drop(first);
        second.try_lock().unwrap();
        drop(second);
        let alias = dir.path().join("alias");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&path, &alias).unwrap();
            assert!(crate::open_session_lock(&alias).is_err());
        }
        #[cfg(windows)]
        {
            std::fs::hard_link(&path, &alias).unwrap();
            assert!(crate::open_session_lock(&alias).is_err());
        }
    }

    #[test]
    fn private_append_creates_a_restricted_regular_file() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("activity.jsonl");
        let mut file = crate::open_private_append_no_follow(&path).unwrap();
        file.write_all(b"record\n").unwrap();
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o077,
                0
            );
        }
        let alias = dir.path().join("alias");
        std::fs::hard_link(&path, &alias).unwrap();
        assert!(crate::open_private_append_no_follow(&path).is_err());
    }

    #[test]
    fn opens_regular_files_and_rejects_unsafe_aliases() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("evidence");
        std::fs::write(&original, b"receipt").unwrap();
        let mut file = open_no_follow(OpenOptions::new().read(true), &original).unwrap();
        let mut contents = String::new();
        file.read_to_string(&mut contents).unwrap();
        assert_eq!(contents, "receipt");
        drop(file);
        assert!(open_single_link_read(&original).is_ok());
        assert_eq!(
            crate::read_single_link_limited(&original, 7).unwrap(),
            b"receipt"
        );
        assert!(crate::read_single_link_limited(&original, 6).is_err());
        #[cfg(unix)]
        {
            let link = dir.path().join("symbolic");
            std::os::unix::fs::symlink(&original, &link).unwrap();
            assert!(open_no_follow(OpenOptions::new().read(true), &link).is_err());
            assert!(open_single_link_read(&link).is_err());
            assert!(crate::read_single_link_limited(&link, 100).is_err());
            let hardlink = dir.path().join("hardlink");
            std::fs::hard_link(&original, &hardlink).unwrap();
            assert!(open_single_link_read(&original).is_err());
            assert!(crate::read_single_link_limited(&original, 100).is_err());
        }
        #[cfg(windows)]
        {
            let symbolic = dir.path().join("symbolic");
            match std::os::windows::fs::symlink_file(&original, &symbolic) {
                Ok(()) => {
                    assert!(open_no_follow(OpenOptions::new().read(true), &symbolic).is_err())
                }
                Err(error) if error.kind() == io::ErrorKind::PermissionDenied => (),
                Err(error) => panic!("Could not create the symbolic-link fixture: {error}"),
            }
            let link = dir.path().join("hardlink");
            std::fs::hard_link(&original, &link).unwrap();
            assert!(open_no_follow(OpenOptions::new().read(true), &link).is_err());
            assert!(open_single_link_read(&original).is_err());
            assert!(crate::read_single_link_limited(&original, 100).is_err());
            assert_eq!(std::fs::read(&original).unwrap(), b"receipt");
        }
    }
}

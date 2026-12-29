//! Reject aliases at the project configuration paths Pi may modify.
use std::{io, path::Path};

#[cfg(unix)]
pub(crate) fn is_unsafe(path: &Path) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    match path.symlink_metadata() {
        Ok(metadata) => {
            Ok(metadata.file_type().is_symlink() || metadata.is_file() && metadata.nlink() > 1)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
pub(crate) fn is_unsafe(path: &Path) -> io::Result<bool> {
    use std::{
        ffi::c_void,
        mem::MaybeUninit,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    };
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
    const FILE_READ_ATTRIBUTES: u32 = 0x80;
    const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    const REPARSE_POINT: u32 = 0x400;
    const DIRECTORY: u32 = 0x10;
    let file = match std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let mut information = MaybeUninit::<FileInformation>::uninit();
    // SAFETY: the file owns a live handle and the buffer matches the native structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the successful call initialized the output structure.
    let information = unsafe { information.assume_init() };
    Ok(information.attributes & REPARSE_POINT != 0
        || information.attributes & DIRECTORY == 0 && information.links > 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_aliases_but_accepts_normal_and_missing_paths() {
        let root = std::env::temp_dir().join(format!(
            "tiller-config-paths-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let original = root.join("settings.json");
        assert!(!is_unsafe(&root).unwrap());
        assert!(!is_unsafe(&original).unwrap());
        std::fs::write(&original, "{}").unwrap();
        assert!(!is_unsafe(&original).unwrap());
        std::fs::hard_link(&original, root.join("alias")).unwrap();
        assert!(is_unsafe(&original).unwrap());
        #[cfg(windows)]
        {
            let junction = root.join("junction");
            let status = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(&junction)
                .arg(&root)
                .status()
                .unwrap();
            assert!(status.success());
            assert!(is_unsafe(&junction).unwrap());
            std::fs::remove_dir(junction).unwrap();
        }
        #[cfg(unix)]
        {
            let link = root.join("symlink");
            std::os::unix::fs::symlink(&original, &link).unwrap();
            assert!(is_unsafe(&link).unwrap());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}

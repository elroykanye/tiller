//! A revision changes when a transcript is replaced or its metadata changes.
use std::{io, path::Path};

#[cfg(unix)]
pub(crate) fn revision(path: &Path) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(path)?;
    Ok(format!(
        "{}-{}-{}-{}",
        m.ino(),
        m.size(),
        m.mtime(),
        m.mtime_nsec()
    ))
}

#[cfg(windows)]
pub(crate) fn revision(path: &Path) -> io::Result<String> {
    use std::{ffi::c_void, fs::File, mem::MaybeUninit, os::windows::io::AsRawHandle};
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
    let file = File::open(path)?;
    let mut information = MaybeUninit::<FileInformation>::uninit();
    // SAFETY: the file owns the handle and the output points to a full native structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), information.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: the successful call initialized the complete structure.
    let m = unsafe { information.assume_init() };
    Ok(format!(
        "{}-{}-{}-{}-{}-{}-{}",
        m.volume, m.index_high, m.index_low, m.size_high, m.size_low, m.written.high, m.written.low
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_for_appends_and_replacements() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("transcript");
        std::fs::write(&path, b"one").unwrap();
        let before = revision(&path).unwrap();
        std::fs::write(&path, b"a longer transcript").unwrap();
        let after = revision(&path).unwrap();
        assert_ne!(before, after);
        let old = dir.path().join("old");
        std::fs::rename(&path, old).unwrap();
        std::fs::write(&path, b"a longer transcript").unwrap();
        assert_ne!(after, revision(&path).unwrap());
    }
}

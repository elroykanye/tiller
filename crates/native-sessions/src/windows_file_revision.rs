//! Identity and change time from the exact opened Windows file.
use std::{ffi::c_void, io, mem::MaybeUninit, os::windows::io::AsRawHandle};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileRevision {
    volume: u32,
    index: u64,
    size: u64,
    changed: i64,
    written: i64,
    attributes: u32,
    links: u32,
}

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
#[repr(C)]
struct BasicInformation {
    created: i64,
    accessed: i64,
    written: i64,
    changed: i64,
    attributes: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFileInformationByHandle(handle: *mut c_void, information: *mut FileInformation) -> i32;
    fn GetFileInformationByHandleEx(
        handle: *mut c_void,
        class: i32,
        information: *mut c_void,
        size: u32,
    ) -> i32;
}

impl FileRevision {
    pub fn same_object(&self, other: &Self) -> bool {
        self.volume != 0
            && self.index != 0
            && self.volume == other.volume
            && self.index == other.index
    }
}

pub fn read(file: &impl AsRawHandle) -> io::Result<FileRevision> {
    let mut info = MaybeUninit::<FileInformation>::uninit();
    let mut basic = MaybeUninit::<BasicInformation>::uninit();
    // SAFETY: the file and both correctly sized output buffers remain live.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0
        || unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                0,
                basic.as_mut_ptr().cast(),
                std::mem::size_of::<BasicInformation>() as u32,
            )
        } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let (info, basic) = unsafe { (info.assume_init(), basic.assume_init()) };
    Ok(FileRevision {
        volume: info.volume,
        index: (u64::from(info.index_high) << 32) | u64::from(info.index_low),
        size: (u64::from(info.size_high) << 32) | u64::from(info.size_low),
        changed: basic.changed,
        written: basic.written,
        attributes: basic.attributes,
        links: info.links,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;
    #[test]
    fn revision_changes_after_a_same_size_edit_and_a_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("document.txt");
        std::fs::write(&path, b"first").unwrap();
        let before = read(&File::open(&path).unwrap()).unwrap();
        std::fs::write(&path, b"other").unwrap();
        let edited = read(&File::open(&path).unwrap()).unwrap();
        assert_ne!(before, edited);
        std::fs::rename(&path, dir.path().join("old.txt")).unwrap();
        std::fs::write(&path, b"other").unwrap();
        assert_ne!(edited, read(&File::open(&path).unwrap()).unwrap());
    }
}

//! Identity and revision of resources loaded by a parked Pi worker.
use std::path::Path;

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct FileStamp {
    device: u64,
    inode: u64,
    size: u64,
    changed: i64,
    changed_nsec: i64,
    modified: i64,
    modified_nsec: i64,
    mode: u32,
}

impl FileStamp {
    #[cfg(unix)]
    pub(crate) fn read(path: &Path) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(path).ok()?;
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            changed: metadata.ctime(),
            changed_nsec: metadata.ctime_nsec(),
            modified: metadata.mtime(),
            modified_nsec: metadata.mtime_nsec(),
            mode: metadata.mode(),
        })
    }

    #[cfg(windows)]
    pub(crate) fn read(path: &Path) -> Option<Self> {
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
            fn GetFileInformationByHandle(
                handle: *mut c_void,
                information: *mut FileInformation,
            ) -> i32;
            fn GetFileInformationByHandleEx(
                handle: *mut c_void,
                class: i32,
                information: *mut c_void,
                size: u32,
            ) -> i32;
        }
        // Read attributes from the opened object, including directories. This follows
        // links like Node's fs.stat; a replacement gets a different file index.
        const FILE_READ_ATTRIBUTES: u32 = 0x80;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        let file = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
            .ok()?;
        let mut info = MaybeUninit::<FileInformation>::uninit();
        let mut basic = MaybeUninit::<BasicInformation>::uninit();
        // SAFETY: the handle is live and both buffers have the native structure sizes.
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
            return None;
        }
        // SAFETY: both successful calls initialized their entire output structures.
        let (info, basic) = unsafe { (info.assume_init(), basic.assume_init()) };
        fn unix_time(ticks: i64) -> Option<(i64, i64)> {
            // Windows counts 100 ns intervals from 1601; Node reports Unix nanoseconds.
            let ticks = i128::from(ticks) - 116_444_736_000_000_000i128;
            Some((
                ticks.div_euclid(10_000_000).try_into().ok()?,
                (ticks.rem_euclid(10_000_000) * 100).try_into().ok()?,
            ))
        }
        let (changed, changed_nsec) = unix_time(basic.changed)?;
        let (modified, modified_nsec) = unix_time(basic.written)?;
        Some(Self {
            device: u64::from(info.volume),
            inode: (u64::from(info.index_high) << 32) | u64::from(info.index_low),
            size: (u64::from(info.size_high) << 32) | u64::from(info.size_low),
            changed,
            changed_nsec,
            modified,
            modified_nsec,
            mode: basic.attributes,
        })
    }

    pub(crate) fn node_stamp(&self) -> String {
        let changed = i128::from(self.changed) * 1_000_000_000 + i128::from(self.changed_nsec);
        format!("{}:{}:{changed}", self.device, self.inode)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn node_identity_matches_and_replacements_invalidate_the_stamp() {
        use std::{
            fs,
            process::Command,
            time::{SystemTime, UNIX_EPOCH},
        };
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "tiller-source-stamp-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("AGENTS.md");
        fs::write(&path, "first").unwrap();
        for item in [&path, &dir] {
            let stamp = FileStamp::read(item).unwrap();
            let output = Command::new("node").args(["-e", "const s=require('fs').statSync(process.argv[1],{bigint:true}); process.stdout.write(`${s.dev}:${s.ino}:${s.ctimeNs}`)"]).arg(item).output().unwrap();
            assert!(output.status.success());
            assert_eq!(
                stamp.node_stamp(),
                String::from_utf8(output.stdout).unwrap()
            );
        }
        let before = FileStamp::read(&path).unwrap();
        fs::rename(&path, dir.join("old")).unwrap();
        fs::write(&path, "first").unwrap();
        assert_ne!(before, FileStamp::read(&path).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }
}

//! Atomic no-replace rename of a verified child relative to held directories.
use std::{
    ffi::{OsStr, c_void},
    io,
    mem::{MaybeUninit, offset_of},
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Component, Path},
    ptr,
};

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *mut u16,
}
#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root: *mut c_void,
    name: *mut UnicodeString,
    attributes: u32,
    security: *mut c_void,
    qos: *mut c_void,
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
struct RenameInfo {
    replace: u8,
    root: *mut c_void,
    name_bytes: u32,
    name: [u16; 1],
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtCreateFile(
        handle: *mut *mut c_void,
        access: u32,
        attributes: *const ObjectAttributes,
        status: *mut usize,
        allocation: *const i64,
        file_attributes: u32,
        share: u32,
        disposition: u32,
        options: u32,
        ea: *const c_void,
        ea_length: u32,
    ) -> i32;
    fn RtlNtStatusToDosError(status: i32) -> u32;
    fn NtSetInformationFile(
        handle: *mut c_void,
        status: *mut usize,
        info: *const c_void,
        size: u32,
        class: u32,
    ) -> i32;
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetFileInformationByHandle(handle: *mut c_void, info: *mut FileInformation) -> i32;
    fn GetFileType(handle: *mut c_void) -> u32;
}

fn component(name: &OsStr) -> io::Result<Vec<u16>> {
    let mut parts = Path::new(name).components();
    if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
        return Err(io::Error::other("Invalid project item"));
    }
    let wide: Vec<u16> = name.encode_wide().collect();
    if wide.is_empty()
        || wide.contains(&0)
        || wide.contains(&(b':' as u16))
        || wide.len() > u16::MAX as usize / 2
    {
        return Err(io::Error::other("Invalid project item"));
    }
    Ok(wide)
}

pub(crate) fn directory_identity(dir: &cap_std::fs::Dir) -> io::Result<(u32, u64)> {
    let mut info = MaybeUninit::<FileInformation>::uninit();
    // SAFETY: dir holds a live handle and info points to writable storage.
    if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    if info.attributes & 0x410 != 0x10 {
        return Err(io::Error::other("Expected an ordinary directory"));
    }
    Ok((
        info.volume,
        (u64::from(info.index_high) << 32) | u64::from(info.index_low),
    ))
}

/// Remove a held child without following reparse points. A failure can leave a
/// partially removed tree; the caller must report that to the user.
pub(crate) fn remove_tree(parent: &cap_std::fs::Dir, name: &OsStr) -> io::Result<()> {
    remove_tree_inner(parent, name, false)
}

pub(crate) fn remove_checkout_tree(parent: &cap_std::fs::Dir, name: &OsStr) -> io::Result<()> {
    remove_tree_inner(parent, name, true)
}

fn remove_tree_inner(
    parent: &cap_std::fs::Dir,
    name: &OsStr,
    remove_links: bool,
) -> io::Result<()> {
    fn remove(
        parent: &cap_std::fs::Dir,
        name: &OsStr,
        depth: usize,
        count: &mut usize,
        remove_links: bool,
    ) -> io::Result<()> {
        *count += 1;
        if depth > 128 || *count > 100_000 {
            return Err(io::Error::other("Deletion safety limit reached"));
        }
        let mut wide = component(name)?;
        let bytes = (wide.len() * 2) as u16;
        let mut name = UnicodeString {
            length: bytes,
            maximum_length: bytes,
            buffer: wide.as_mut_ptr(),
        };
        let attrs = ObjectAttributes {
            length: std::mem::size_of::<ObjectAttributes>() as u32,
            root: parent.as_raw_handle(),
            name: &mut name,
            // The final component is opened as a reparse point itself below;
            // there are no untrusted intermediate components in this call.
            attributes: 0x40,
            security: ptr::null_mut(),
            qos: ptr::null_mut(),
        };
        let mut raw = ptr::null_mut();
        let mut status = [0usize; 2];
        // Hold the exact child without delete sharing while traversing it.
        let result = unsafe {
            NtCreateFile(
                &mut raw,
                0x0001_0000 | 0x80 | 1 | 0x0010_0000,
                &attrs,
                status.as_mut_ptr(),
                ptr::null(),
                0,
                1 | 2,
                1,
                0x0020_0000 | 0x20,
                ptr::null(),
                0,
            )
        };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(
                unsafe { RtlNtStatusToDosError(result) } as i32,
            ));
        }
        if raw.is_null() {
            return Err(io::Error::other("Item did not open"));
        }
        // SAFETY: NtCreateFile returned an owned handle; it is closed on every exit.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if result == 0x103 {
            return Err(io::Error::other("Item did not open synchronously"));
        }
        let mut info = MaybeUninit::<FileInformation>::uninit();
        if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), info.as_mut_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let info = unsafe { info.assume_init() };
        let link = info.attributes & 0x400 != 0;
        if (link && !remove_links) || unsafe { GetFileType(handle.as_raw_handle()) } != 1 {
            return Err(io::Error::other("Cannot remove a link or special item"));
        }
        if !link && info.attributes & 0x10 != 0 {
            let directory =
                cap_std::fs::Dir::from_std_file(std::fs::File::from(handle.try_clone()?));
            for child in directory.entries()? {
                let child = child?;
                remove(
                    &directory,
                    &child.file_name(),
                    depth + 1,
                    count,
                    remove_links,
                )?;
            }
        }
        let delete: u8 = 1;
        let mut completion = [0usize; 2];
        // SAFETY: the synchronous handle, disposition and status live for the call.
        let result = unsafe {
            NtSetInformationFile(
                handle.as_raw_handle(),
                completion.as_mut_ptr(),
                (&delete as *const u8).cast(),
                1,
                13,
            )
        };
        if result < 0 {
            return Err(io::Error::from_raw_os_error(
                unsafe { RtlNtStatusToDosError(result) } as i32,
            ));
        }
        if result == 0x103 {
            return Err(io::Error::other("Deletion did not complete synchronously"));
        }
        Ok(())
    }
    remove(parent, name, 0, &mut 0, remove_links)
}

/// Open the same held directory with write access for a metadata flush.
pub(crate) fn open_directory_for_sync(dir: &cap_std::fs::Dir) -> io::Result<OwnedHandle> {
    let mut name = UnicodeString {
        length: 0,
        maximum_length: 0,
        buffer: ptr::null_mut(),
    };
    let attributes = ObjectAttributes {
        length: std::mem::size_of::<ObjectAttributes>() as u32,
        root: dir.as_raw_handle(),
        name: &mut name,
        attributes: 0x40 | 0x1000,
        security: ptr::null_mut(),
        qos: ptr::null_mut(),
    };
    let mut raw = ptr::null_mut();
    let mut status = [0usize; 2];
    // SAFETY: the held directory and writable outputs live through the call.
    let result = unsafe {
        NtCreateFile(
            &mut raw,
            0x0002 | 0x80 | 0x0010_0000,
            &attributes,
            status.as_mut_ptr(),
            ptr::null(),
            0,
            1 | 2 | 4,
            1,
            0x0020_0000 | 0x20 | 1,
            ptr::null(),
            0,
        )
    };
    if result < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(result) } as i32,
        ));
    }
    if raw.is_null() || result == 0x103 {
        return Err(io::Error::other("Directory did not open synchronously"));
    }
    // SAFETY: a successful synchronous NtCreateFile returned a new owned handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub(crate) fn sync_directory(dir: &cap_std::fs::Dir) -> io::Result<()> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FlushFileBuffers(handle: *mut c_void) -> i32;
    }
    let handle = open_directory_for_sync(dir)?;
    // SAFETY: the handle owns the retained directory throughout the call.
    if unsafe { FlushFileBuffers(handle.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn rename_noreplace(
    from: &cap_std::fs::Dir,
    source: &OsStr,
    to: &cap_std::fs::Dir,
    target: &OsStr,
) -> io::Result<()> {
    let mut source = component(source)?;
    let target = component(target)?;
    let size = (source.len() * 2) as u16;
    let mut name = UnicodeString {
        length: size,
        maximum_length: size,
        buffer: source.as_mut_ptr(),
    };
    let attributes = ObjectAttributes {
        length: std::mem::size_of::<ObjectAttributes>() as u32,
        root: from.as_raw_handle(),
        name: &mut name,
        attributes: 0x40 | 0x1000,
        security: ptr::null_mut(),
        qos: ptr::null_mut(),
    };
    let mut raw = ptr::null_mut();
    let mut status = [0usize; 2];
    // SAFETY: the parent handle and all input buffers remain live for the call.
    let result = unsafe {
        NtCreateFile(
            &mut raw,
            0x0001_0000 | 0x80 | 0x0010_0000,
            &attributes,
            status.as_mut_ptr(),
            ptr::null(),
            0,
            1 | 2 | 4,
            1,
            0x0020_0000 | 0x20,
            ptr::null(),
            0,
        )
    };
    if result < 0 {
        let error = io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(result) } as i32);
        return Err(io::Error::other(format!(
            "opening the source failed: {error}"
        )));
    }
    if raw.is_null() {
        return Err(io::Error::other("Project item did not open"));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if result == 0x103 {
        return Err(io::Error::other("Project item did not open"));
    }
    let mut info = MaybeUninit::<FileInformation>::uninit();
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    if info.attributes & 0x400 != 0 || unsafe { GetFileType(handle.as_raw_handle()) } != 1 {
        return Err(io::Error::other("Choose a regular file or folder"));
    }
    let byte_count = target
        .len()
        .checked_mul(2)
        .ok_or_else(|| io::Error::other("Name is too long"))?;
    let buffer_size = offset_of!(RenameInfo, name)
        .checked_add(byte_count + 2)
        .ok_or_else(|| io::Error::other("Name is too long"))?;
    let mut buffer = vec![0usize; buffer_size.div_ceil(std::mem::size_of::<usize>())];
    let rename = buffer.as_mut_ptr().cast::<RenameInfo>();
    // SAFETY: the aligned buffer has room for the header, name and terminator.
    unsafe {
        (*rename).replace = 0;
        (*rename).root = to.as_raw_handle();
        (*rename).name_bytes = byte_count as u32;
        ptr::copy_nonoverlapping(target.as_ptr(), (*rename).name.as_mut_ptr(), target.len());
        let mut completion = [0usize; 2];
        let result = NtSetInformationFile(
            handle.as_raw_handle(),
            completion.as_mut_ptr(),
            rename.cast(),
            buffer_size as u32,
            10, // FileRenameInformation
        );
        if result < 0 {
            return Err(io::Error::other(format!(
                "renaming the source failed: {}",
                io::Error::from_raw_os_error(RtlNtStatusToDosError(result) as i32)
            )));
        }
        if result == 0x103 {
            return Err(io::Error::other("Rename did not complete synchronously"));
        }
    }
    Ok(())
}

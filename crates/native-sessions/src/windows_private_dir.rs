//! A user-only Windows directory whose ACL is inherited by ordinary child writers.
//!
//! This primitive retains and validates the final directory. Windows can still
//! rename a directory while its handle is open, so the handle does not secure
//! later pathname lookups. Callers need a separate path-ownership boundary or
//! handle-relative operations; do not use this as a pathname lock.
use std::{
    ffi::c_void,
    io,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    ptr,
};
use windows_sys::Win32::{
    Foundation::{INVALID_HANDLE_VALUE, LocalFree},
    Security::{
        ACCESS_ALLOWED_ACE, ACE_HEADER, ACL,
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            GetSecurityInfo, SE_FILE_OBJECT,
        },
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, EqualSid, GetAce,
        GetSecurityDescriptorControl, GetSidLengthRequired, GetTokenInformation, INHERITED_ACE,
        IsValidAcl, IsValidSid, OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID, SE_DACL_PRESENT, SE_DACL_PROTECTED, SECURITY_ATTRIBUTES, SID,
        TOKEN_QUERY, TOKEN_USER, TokenUser,
    },
    Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateDirectoryW, CreateFileW, FILE_ADD_FILE, FILE_ALL_ACCESS,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FILE_TRAVERSE, GetFileInformationByHandle, OPEN_EXISTING, READ_CONTROL,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

struct LocalMemory(*mut c_void);
impl Drop for LocalMemory {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                LocalFree(self.0);
            }
        }
    }
}

fn token_user() -> io::Result<Vec<usize>> {
    let mut token = ptr::null_mut();
    // SAFETY: valid current-process pseudo handle and writable token output.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: OpenProcessToken returned a new owned handle.
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut bytes = 0;
    unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            ptr::null_mut(),
            0,
            &mut bytes,
        );
    }
    if bytes < std::mem::size_of::<TOKEN_USER>() as u32 {
        return Err(io::Error::last_os_error());
    }
    let mut user = vec![0usize; (bytes as usize).div_ceil(std::mem::size_of::<usize>())];
    // SAFETY: user is aligned and has at least bytes writable bytes.
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            user.as_mut_ptr().cast(),
            bytes,
            &mut bytes,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(user)
}

fn token_sid(user: &[usize]) -> PSID {
    // SAFETY: the buffer is the live successful TokenUser result.
    unsafe { (*(user.as_ptr().cast::<TOKEN_USER>())).User.Sid }
}

fn descriptor(sid: PSID) -> io::Result<LocalMemory> {
    let mut text = ptr::null_mut();
    // SAFETY: sid is a live token SID and text is a writable result pointer.
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let owned = LocalMemory(text.cast());
    let mut length = 0;
    while unsafe { *text.add(length) } != 0 {
        length += 1;
    }
    let sid = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, length) });
    drop(owned);
    let sddl: Vec<u16> = format!("O:{sid}D:P(A;OICI;FA;;;{sid})")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut result: PSECURITY_DESCRIPTOR = ptr::null_mut();
    // SAFETY: SDDL is NUL-terminated and result is writable.
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut result,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(LocalMemory(result))
}

/// Creates or verifies the final directory without changing an existing ACL.
/// The returned handle retains the object but does not prevent a rename.
pub(crate) fn ensure(path: &Path) -> io::Result<OwnedHandle> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected an absolute private directory",
        ));
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    if wide[..wide.len() - 1].contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid private directory",
        ));
    }
    let user = token_user()?;
    let sid = token_sid(&user);
    let security = descriptor(sid)?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: security.0,
        bInheritHandle: 0,
    };
    // SAFETY: path and descriptor remain valid through CreateDirectoryW.
    if unsafe { CreateDirectoryW(wide.as_ptr(), &attributes) } == 0 {
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error);
        }
    }
    // Do not share deletion. This retains the object, but does not prevent
    // every supported Windows rename operation from changing its pathname.
    let raw = unsafe {
        CreateFileW(
            wide.as_ptr(),
            READ_CONTROL
                | FILE_READ_ATTRIBUTES
                | FILE_LIST_DIRECTORY
                | FILE_ADD_FILE
                | FILE_TRAVERSE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            ptr::null_mut(),
        )
    };
    if raw == INVALID_HANDLE_VALUE {
        return Err(io::Error::last_os_error());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Private directory is not a real directory",
        ));
    }
    verify_acl(&handle, sid, false)?;
    Ok(handle)
}

fn verify_acl(handle: &OwnedHandle, sid: PSID, child_file: bool) -> io::Result<()> {
    let mut owner = ptr::null_mut();
    let mut acl: *mut ACL = ptr::null_mut();
    let mut security: PSECURITY_DESCRIPTOR = ptr::null_mut();
    // SAFETY: handle is live and all result pointers are writable.
    let status = unsafe {
        GetSecurityInfo(
            handle.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut security,
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32));
    }
    let _security = LocalMemory(security);
    let mut control = 0;
    let mut revision = 0;
    let invalid = || {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Private directory permissions are not owner-only and inheritable",
        )
    };
    if security.is_null()
        || owner.is_null()
        || acl.is_null()
        || unsafe {
            IsValidSid(owner) == 0
                || EqualSid(owner, sid) == 0
                || GetSecurityDescriptorControl(security, &mut control, &mut revision) == 0
                || IsValidAcl(acl) == 0
        }
    {
        return Err(invalid());
    }
    let required = if child_file {
        SE_DACL_PRESENT
    } else {
        SE_DACL_PRESENT | SE_DACL_PROTECTED
    };
    if control & required != required || unsafe { (*acl).AceCount != 1 } {
        return Err(invalid());
    }
    let mut raw = ptr::null_mut();
    if unsafe { GetAce(acl, 0, &mut raw) } == 0 || raw.is_null() {
        return Err(invalid());
    }
    // Check the fixed SID header and its length before asking Windows to inspect it.
    let header = unsafe { &*raw.cast::<ACE_HEADER>() };
    let offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
    let flags = if child_file {
        INHERITED_ACE
    } else {
        OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    };
    if header.AceType != 0
        || header.AceFlags as u32 != flags
        || (header.AceSize as usize) < offset + std::mem::offset_of!(SID, SubAuthority)
    {
        return Err(invalid());
    }
    let ace = unsafe { &*raw.cast::<ACCESS_ALLOWED_ACE>() };
    let ace_sid = unsafe { raw.cast::<u8>().add(offset).cast::<SID>() };
    if ace.Mask != FILE_ALL_ACCESS
        || unsafe {
            GetSidLengthRequired((*ace_sid).SubAuthorityCount) as usize
                != header.AceSize as usize - offset
                || IsValidSid(ace_sid.cast()) == 0
                || EqualSid(ace_sid.cast(), sid) == 0
        }
    {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protects_inherited_files_and_refuses_existing_unsafe_directories() {
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        let guard = ensure(&private).unwrap();
        let second_guard = ensure(&private).unwrap();
        drop(second_guard);
        let child = private.join("child.txt");
        std::fs::write(&child, b"private").unwrap();
        let file: OwnedHandle = std::fs::File::open(&child).unwrap().into();
        let user = token_user().unwrap();
        verify_acl(&file, token_sid(&user), true).unwrap();
        drop(file);
        let nested = private.join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("child.txt"), b"private").unwrap();
        let nested_file: OwnedHandle = std::fs::File::open(nested.join("child.txt"))
            .unwrap()
            .into();
        verify_acl(&nested_file, token_sid(&user), true).unwrap();
        drop(nested_file);
        let public = root.path().join("public");
        std::fs::create_dir(&public).unwrap();
        let granted = std::process::Command::new("icacls")
            .arg(&public)
            .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
            .status()
            .unwrap();
        assert!(granted.success());
        assert!(ensure(&public).is_err());
        let junction = root.path().join("junction");
        let created = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&public)
            .status()
            .unwrap();
        assert!(created.success());
        assert!(ensure(&junction).is_err());
        std::fs::remove_dir(&junction).unwrap();
        drop(guard);
    }

    #[test]
    fn held_directory_cannot_be_renamed() {
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        let guard = ensure(&private).unwrap();
        assert!(std::fs::rename(&private, root.path().join("moved")).is_err());
        let attempted = std::process::Command::new("cmd.exe")
            .args(["/C", "move", "/Y"])
            .arg(&private)
            .arg(root.path().join("moved"))
            .output()
            .unwrap();
        assert!(
            !attempted.status.success(),
            "another process renamed the held directory"
        );
        drop(guard);
        std::fs::rename(&private, root.path().join("moved")).unwrap();
    }

    #[test]
    fn held_directory_parent_cannot_be_renamed() {
        let root = tempfile::tempdir().unwrap();
        let parent = root.path().join("parent");
        std::fs::create_dir(&parent).unwrap();
        let guard = ensure(&parent.join("private")).unwrap();
        assert!(std::fs::rename(&parent, root.path().join("moved-parent")).is_err());
        drop(guard);
        std::fs::rename(&parent, root.path().join("moved-parent")).unwrap();
    }

    #[test]
    fn relative_access_keeps_the_private_directory_and_blocks_replacement() {
        use std::io::{Read, Write};
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        let moved = root.path().join("moved");
        let guard = ensure(&private).unwrap();
        std::fs::write(private.join("message"), b"original").unwrap();
        let dir = cap_std::fs::Dir::from_std_file(std::fs::File::from(guard));
        assert!(std::fs::rename(&private, &moved).is_err());
        let mut content = Vec::new();
        dir.open("message")
            .unwrap()
            .read_to_end(&mut content)
            .unwrap();
        assert_eq!(content, b"original");
        dir.create("new")
            .unwrap()
            .write_all(b"original directory")
            .unwrap();
        assert_eq!(
            std::fs::read(private.join("new")).unwrap(),
            b"original directory"
        );
        drop(dir);
        std::fs::rename(&private, &moved).unwrap();
    }
}

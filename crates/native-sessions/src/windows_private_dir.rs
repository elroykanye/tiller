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
    path::{Component, Path, PathBuf},
    ptr,
};
use windows_sys::{
    Wdk::{
        Foundation::OBJECT_ATTRIBUTES,
        Storage::FileSystem::{
            FILE_CREATE, FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_IF,
            FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, NtCreateFile,
        },
    },
    Win32::{
        Foundation::{
            LocalFree, OBJ_CASE_INSENSITIVE, OBJ_DONT_REPARSE, RtlNtStatusToDosError,
            UNICODE_STRING,
        },
        Security::{
            ACCESS_ALLOWED_ACE, ACE_HEADER, ACL,
            Authorization::{
                ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
                GetSecurityInfo, SE_FILE_OBJECT,
            },
            CONTAINER_INHERIT_ACE, CreateWellKnownSid, DACL_SECURITY_INFORMATION, EqualSid,
            GROUP_SECURITY_INFORMATION, GetAce, GetSecurityDescriptorControl, GetSidLengthRequired,
            GetTokenInformation, INHERITED_ACE, IsValidAcl, IsValidSid, OBJECT_INHERIT_ACE,
            OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PRESENT,
            SE_DACL_PROTECTED, SECURITY_ATTRIBUTES, SID, TOKEN_INFORMATION_CLASS, TOKEN_OWNER,
            TOKEN_QUERY, TOKEN_USER, TokenOwner, TokenUser, WinBuiltinAdministratorsSid,
        },
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY,
            FILE_ALL_ACCESS, FILE_APPEND_DATA, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ,
            FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_WRITE_DATA, FileDispositionInfo,
            FlushFileBuffers, GetFileInformationByHandle, GetFinalPathNameByHandleW, READ_CONTROL,
            SYNCHRONIZE, SetFileInformationByHandle, VOLUME_NAME_DOS, VOLUME_NAME_GUID,
        },
        System::IO::IO_STATUS_BLOCK,
        System::Threading::{GetCurrentProcess, OpenProcessToken},
    },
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

/// Return whether replacing `original` with `replacement` would retain its owner,
/// group, DACL and descriptor control flags. Refuse when either descriptor cannot
/// be inspected; an inherited temporary ACL may otherwise broaden access.
pub fn same_file_security(
    original: &std::fs::File,
    replacement: &std::fs::File,
) -> io::Result<bool> {
    struct Descriptor {
        _memory: LocalMemory,
        owner: PSID,
        group: PSID,
        acl: *mut ACL,
        control: u16,
    }
    fn read(file: &std::fs::File) -> io::Result<Descriptor> {
        let mut owner = ptr::null_mut();
        let mut group = ptr::null_mut();
        let mut acl = ptr::null_mut();
        let mut security = ptr::null_mut();
        // SAFETY: the file handle is live and the output pointers are writable.
        let status = unsafe {
            GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                &mut group,
                &mut acl,
                ptr::null_mut(),
                &mut security,
            )
        };
        if status != 0 {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        let memory = LocalMemory(security);
        let mut control = 0;
        let mut revision = 0;
        if security.is_null()
            || owner.is_null()
            || group.is_null()
            || acl.is_null()
            || unsafe {
                IsValidSid(owner) == 0
                    || IsValidSid(group) == 0
                    || IsValidAcl(acl) == 0
                    || GetSecurityDescriptorControl(security, &mut control, &mut revision) == 0
            }
        {
            return Err(io::Error::other(
                "Cannot inspect project settings permissions",
            ));
        }
        Ok(Descriptor {
            _memory: memory,
            owner,
            group,
            acl,
            control,
        })
    }
    let first = read(original)?;
    let second = read(replacement)?;
    // SAFETY: both descriptors own validated SIDs and ACL buffers until the comparison ends.
    Ok(unsafe {
        first.control == second.control
            && EqualSid(first.owner, second.owner) != 0
            && EqualSid(first.group, second.group) != 0
            && (*first.acl).AclSize == (*second.acl).AclSize
            && std::slice::from_raw_parts(first.acl.cast::<u8>(), (*first.acl).AclSize as usize)
                == std::slice::from_raw_parts(
                    second.acl.cast::<u8>(),
                    (*second.acl).AclSize as usize,
                )
    })
}

fn token_user() -> io::Result<Vec<usize>> {
    token_information(TokenUser, std::mem::size_of::<TOKEN_USER>())
}

fn token_information(class: TOKEN_INFORMATION_CLASS, minimum: usize) -> io::Result<Vec<usize>> {
    let mut token = ptr::null_mut();
    // SAFETY: valid current-process pseudo handle and writable token output.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: OpenProcessToken returned a new owned handle.
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut bytes = 0;
    unsafe {
        GetTokenInformation(token.as_raw_handle(), class, ptr::null_mut(), 0, &mut bytes);
    }
    if bytes < minimum as u32 {
        return Err(io::Error::last_os_error());
    }
    let mut user = vec![0usize; (bytes as usize).div_ceil(std::mem::size_of::<usize>())];
    // SAFETY: user is aligned and has at least bytes writable bytes.
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            class,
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

/// Run an object-creation operation with a non-inheritable, user-only ACL.
/// The descriptor and token identity remain alive throughout the callback.
pub fn with_user_only_security_attributes<T>(
    create: impl FnOnce(&SECURITY_ATTRIBUTES) -> io::Result<T>,
) -> io::Result<T> {
    let user = token_user()?;
    let security = descriptor(token_sid(&user))?;
    let attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: security.0,
        bInheritHandle: 0,
    };
    create(&attributes)
}

/// Creates or verifies the final directory without changing an existing ACL.
/// The returned handle retains the object but does not prevent a rename.
pub(crate) fn ensure(path: &Path) -> io::Result<OwnedHandle> {
    let user = token_user()?;
    let sid = token_sid(&user);
    let security = descriptor(sid)?;
    let handle = open_directory(path, Some(&security), false)?;
    verify_acl(&handle, sid, AclKind::Root)?;
    Ok(handle)
}

/// Create a new private directory atomically, failing if the name already exists.
pub fn create_new(path: &Path) -> io::Result<OwnedHandle> {
    let user = token_user()?;
    let sid = token_sid(&user);
    let security = descriptor(sid)?;
    let handle = open_directory(path, Some(&security), true)?;
    verify_acl(&handle, sid, AclKind::Root)?;
    Ok(handle)
}

/// Open an existing private directory without creating a missing one.
pub fn open_existing(path: &Path) -> io::Result<OwnedHandle> {
    let user = token_user()?;
    let sid = token_sid(&user);
    let handle = open_directory(path, None, false)?;
    verify_acl(&handle, sid, AclKind::Root)?;
    Ok(handle)
}

/// Retain an existing private session directory, accepting either a protected
/// root descriptor or the user-only descriptor inherited from its parent.
pub fn open_session_directory(path: &Path) -> io::Result<OwnedHandle> {
    let user = token_user()?;
    let sid = token_sid(&user);
    let handle = open_directory(path, None, false)?;
    if verify_acl(&handle, sid, AclKind::Root).is_err() {
        verify_acl(&handle, sid, AclKind::ChildDirectory)?;
    }
    Ok(handle)
}

/// Open a private child directory through its retained parent without following links.
pub(crate) fn open_session_child(
    parent: &OwnedHandle,
    child: &std::ffi::OsStr,
) -> io::Result<OwnedHandle> {
    let user = token_user()?;
    let sid = token_sid(&user);
    if verify_acl(parent, sid, AclKind::Root).is_err() {
        verify_acl(parent, sid, AclKind::ChildDirectory)?;
    }
    let mut parts = Path::new(child).components();
    if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid session directory",
        ));
    }
    let mut wide: Vec<u16> = child.encode_wide().collect();
    if wide.is_empty()
        || wide.contains(&0)
        || wide.contains(&(b':' as u16))
        || wide.len() > u16::MAX as usize / 2
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid session directory",
        ));
    }
    let length = (wide.len() * 2) as u16;
    let name = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attrs = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        SecurityDescriptor: ptr::null(),
        SecurityQualityOfService: ptr::null(),
    };
    let mut raw = ptr::null_mut();
    let mut status_block = IO_STATUS_BLOCK::default();
    let status = unsafe {
        NtCreateFile(
            &mut raw,
            READ_CONTROL
                | FILE_READ_ATTRIBUTES
                | FILE_LIST_DIRECTORY
                | FILE_ADD_FILE
                | FILE_ADD_SUBDIRECTORY
                | FILE_TRAVERSE
                | SYNCHRONIZE,
            &attrs,
            &mut status_block,
            ptr::null(),
            FILE_ATTRIBUTE_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            FILE_OPEN,
            FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            ptr::null(),
            0,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    if raw.is_null() {
        return Err(io::Error::other("Session directory did not open"));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if status == 0x103 {
        return Err(io::Error::other("Session directory did not open"));
    }
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(io::Error::other("Invalid session directory"));
    }
    verify_acl(&handle, sid, AclKind::ChildDirectory)?;
    Ok(handle)
}

/// Create a new output file relative to a retained, verified private directory.
pub fn create_new_file(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Create)
}

pub(crate) fn create_session_file(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::SessionStage)
}

/// Create a reservation marker whose retained handle can remove an incomplete write.
pub(crate) fn create_session_marker(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Marker)
}

/// Open a session lock through an already retained private directory handle.
/// The handle is opened without delete sharing and must remain alive while
/// the caller holds the lock. This does not make unrelated path-based access
/// safe if the directory itself is moved.
pub fn open_lock_file(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Lock)
}

/// Append and flush an existing, single-link session file through its retained
/// directory. The caller must hold the corresponding managed writer guard.
pub(crate) fn append_existing_file(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
    bytes: &[u8],
) -> io::Result<()> {
    use std::io::Write;
    let mut file = open_private_file_relative(directory, name, PrivateFileMode::Append)?;
    file.write_all(bytes)?;
    file.sync_all()
}

pub(crate) fn open_history_for_recovery(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Recovery)
}

pub(crate) fn open_session_file_for_read(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Read)
}

/// Open the exact private session file for reading and handle-based removal.
pub(crate) fn open_session_file_for_removal(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
) -> io::Result<std::fs::File> {
    open_private_file_relative(directory, name, PrivateFileMode::Remove)
}

pub(crate) fn remove_held_file(file: &std::fs::File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: the file handle is live and the disposition has the required layout.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PrivateFileMode {
    Create,
    SessionStage,
    Marker,
    Lock,
    Append,
    Recovery,
    Read,
    Remove,
}

fn open_private_file_relative(
    directory: &OwnedHandle,
    name: &std::ffi::OsStr,
    mode: PrivateFileMode,
) -> io::Result<std::fs::File> {
    let user = token_user()?;
    let sid = token_sid(&user);
    match verify_acl(directory, sid, AclKind::Root) {
        Ok(()) => (),
        Err(error) if mode == PrivateFileMode::Create => return Err(error),
        Err(_) => verify_acl(directory, sid, AclKind::ChildDirectory)?,
    }
    let mut components = Path::new(name).components();
    if !matches!(components.next(), Some(Component::Normal(_))) || components.next().is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid private file name",
        ));
    }
    let mut wide: Vec<u16> = name.encode_wide().collect();
    if wide.is_empty()
        || wide.contains(&0)
        || wide.contains(&(b':' as u16))
        || wide.len() > u16::MAX as usize / 2
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid private file name",
        ));
    }
    let length = (wide.len() * 2) as u16;
    let name = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: directory.as_raw_handle(),
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        SecurityDescriptor: ptr::null(),
        SecurityQualityOfService: ptr::null(),
    };
    let mut raw = ptr::null_mut();
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: the retained directory and all buffers remain live through creation.
    let status = unsafe {
        NtCreateFile(
            &mut raw,
            (if matches!(mode, PrivateFileMode::Read | PrivateFileMode::Remove) {
                0
            } else if mode == PrivateFileMode::Append {
                FILE_APPEND_DATA
            } else {
                FILE_WRITE_DATA
            }) | FILE_READ_ATTRIBUTES
                | READ_CONTROL
                | SYNCHRONIZE
                | if matches!(
                    mode,
                    PrivateFileMode::Lock
                        | PrivateFileMode::Recovery
                        | PrivateFileMode::Read
                        | PrivateFileMode::Remove
                ) {
                    FILE_READ_DATA
                } else {
                    0
                }
                | if matches!(mode, PrivateFileMode::Remove | PrivateFileMode::Marker) {
                    DELETE
                } else {
                    0
                },
            &attributes,
            &mut status_block,
            ptr::null(),
            FILE_ATTRIBUTE_NORMAL,
            if matches!(
                mode,
                PrivateFileMode::Create
                    | PrivateFileMode::SessionStage
                    | PrivateFileMode::Marker
                    | PrivateFileMode::Remove
            ) {
                FILE_SHARE_READ
            } else {
                FILE_SHARE_READ | FILE_SHARE_WRITE
            },
            match mode {
                PrivateFileMode::Create
                | PrivateFileMode::SessionStage
                | PrivateFileMode::Marker => FILE_CREATE,
                PrivateFileMode::Lock => FILE_OPEN_IF,
                PrivateFileMode::Append
                | PrivateFileMode::Recovery
                | PrivateFileMode::Read
                | PrivateFileMode::Remove => FILE_OPEN,
            },
            FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            ptr::null(),
            0,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    if raw.is_null() {
        return Err(io::Error::other("Private file creation did not complete"));
    }
    // SAFETY: successful creation returned a new owned handle.
    let file = unsafe { OwnedHandle::from_raw_handle(raw) };
    if status == 0x103 {
        return Err(io::Error::other("Private file creation did not complete"));
    }
    verify_acl(&file, token_sid(&user), AclKind::ChildFile)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: file is live and info is writable.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || info.nNumberOfLinks != 1
    {
        return Err(io::Error::other(
            "Private output is not a regular single-link file",
        ));
    }
    Ok(std::fs::File::from(file))
}

pub(crate) fn sync_held_directory(directory: &OwnedHandle) -> io::Result<()> {
    if unsafe { FlushFileBuffers(directory.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Verify an existing private file's identity and inherited user-only ACL.
pub fn verify_private_file(path: &Path) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let handle: OwnedHandle = file.into();
    let user = token_user()?;
    verify_acl(&handle, token_sid(&user), AclKind::ChildFile)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle is live and info is writable.
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT) != 0
        || info.nNumberOfLinks != 1
    {
        return Err(io::Error::other("Expected a private single-link file"));
    }
    Ok(())
}

/// Return the filesystem identity of an existing, verified private directory.
pub fn directory_identity(path: &Path) -> io::Result<(u32, u64)> {
    let directory = open_existing(path)?;
    identity(&directory)
}

pub(crate) fn identity(directory: &OwnedHandle) -> io::Result<(u32, u64)> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: directory is a live handle and info is writable.
    if unsafe { GetFileInformationByHandle(directory.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let file_id = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if file_id == 0 {
        return Err(io::Error::other(
            "Private directory has no stable file identity",
        ));
    }
    Ok((info.dwVolumeSerialNumber, file_id))
}

/// Name an endpoint using both the resolved directory path and file identity.
/// This distinguishes cloned volumes with matching serial numbers and file IDs.
pub fn directory_endpoint_key(path: &Path) -> io::Result<String> {
    use sha2::{Digest, Sha256};
    let directory = open_existing(path)?;
    let (volume, file) = identity(&directory)?;
    // Prefer a volume GUID so drive-letter aliases name the same endpoint.
    // Network filesystems without a GUID can use their normalized UNC name.
    let path = match final_directory_path(&directory, VOLUME_NAME_GUID) {
        Ok(path) => path,
        Err(error) if matches!(error.raw_os_error(), Some(3 | 50 | 87)) => {
            final_directory_path(&directory, VOLUME_NAME_DOS)?
        }
        Err(error) => return Err(error),
    };
    let mut digest = Sha256::new();
    digest.update(b"tiller-desktop-endpoint-v1\0");
    digest.update(volume.to_le_bytes());
    digest.update(file.to_le_bytes());
    for unit in path {
        digest.update(unit.to_le_bytes());
    }
    Ok(format!("{:x}", digest.finalize()))
}

/// Named endpoints used by the native session's authenticated services.
#[derive(Clone, Copy)]
pub enum NativeEndpoint {
    Service,
    Live,
}

/// Resolve a per-profile pipe name from the verified private profile identity.
pub fn native_endpoint(profile: &Path, endpoint: NativeEndpoint) -> io::Result<PathBuf> {
    let key = directory_endpoint_key(profile)?;
    let kind = match endpoint {
        NativeEndpoint::Service => "service",
        NativeEndpoint::Live => "live",
    };
    Ok(PathBuf::from(format!(
        r"\\.\pipe\Tiller-native-v1-{kind}-{key}"
    )))
}

fn final_directory_path(directory: &OwnedHandle, flags: u32) -> io::Result<Vec<u16>> {
    // SAFETY: the handle is live; a null buffer requests the required length.
    let needed =
        unsafe { GetFinalPathNameByHandleW(directory.as_raw_handle(), ptr::null_mut(), 0, flags) };
    if needed == 0 {
        return Err(io::Error::last_os_error());
    }
    if needed > 32_768 {
        return Err(io::Error::other("Private directory path is too long"));
    }
    let mut path = vec![0u16; needed as usize + 1];
    // SAFETY: path is writable for its stated size and the handle is live.
    let length = unsafe {
        GetFinalPathNameByHandleW(
            directory.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            flags,
        )
    };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length as usize >= path.len() {
        return Err(io::Error::other(
            "Unable to resolve private directory identity",
        ));
    }
    path.truncate(length as usize);
    Ok(path)
}

fn open_directory(
    path: &Path,
    security: Option<&LocalMemory>,
    exclusive: bool,
) -> io::Result<OwnedHandle> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected an absolute private directory",
        ));
    }
    let name = path.file_name().unwrap();
    let mut wide: Vec<u16> = name.encode_wide().collect();
    if wide.is_empty()
        || wide.contains(&0)
        || wide.contains(&(b':' as u16))
        || wide.len() > u16::MAX as usize / 2
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid private directory",
        ));
    }
    let parent = open_parent(path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing private directory parent",
        )
    })?)?;
    let length = (wide.len() * 2) as u16;
    let name = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: std::mem::size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &name,
        Attributes: OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE,
        SecurityDescriptor: security.map_or(ptr::null(), |value| value.0.cast()),
        SecurityQualityOfService: ptr::null(),
    };
    let mut raw = ptr::null_mut();
    let mut status_block = IO_STATUS_BLOCK::default();
    // SAFETY: the retained parent handle and every pointed-to buffer remain live
    // through this synchronous call. The final component is opened without
    // following reparse points and creation returns the very same handle.
    let status = unsafe {
        NtCreateFile(
            &mut raw,
            READ_CONTROL
                | FILE_READ_ATTRIBUTES
                | FILE_LIST_DIRECTORY
                | FILE_ADD_FILE
                | FILE_ADD_SUBDIRECTORY
                | FILE_TRAVERSE
                | SYNCHRONIZE,
            &attributes,
            &mut status_block,
            ptr::null(),
            FILE_ATTRIBUTE_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            if exclusive {
                FILE_CREATE
            } else if security.is_some() {
                FILE_OPEN_IF
            } else {
                FILE_OPEN
            },
            FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT | FILE_SYNCHRONOUS_IO_NONALERT,
            ptr::null(),
            0,
        )
    };
    if status < 0 {
        return Err(io::Error::from_raw_os_error(
            unsafe { RtlNtStatusToDosError(status) } as i32,
        ));
    }
    if raw.is_null() {
        return Err(io::Error::other(
            "Private directory did not return a handle",
        ));
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    if status == 0x103 {
        return Err(io::Error::other(
            "Private directory creation did not complete",
        ));
    }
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
    Ok(handle)
}

/// Flush an existing private directory after a durable namespace change.
pub fn sync_directory(path: &Path) -> io::Result<()> {
    let handle = open_directory(path, None, false)?;
    let user = token_user()?;
    let sid = token_sid(&user);
    if verify_acl(&handle, sid, AclKind::Root).is_err() {
        verify_acl(&handle, sid, AclKind::ChildDirectory)?;
    }
    // SAFETY: handle is live and has directory write access.
    if unsafe { FlushFileBuffers(handle.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn open_parent(path: &Path) -> io::Result<cap_std::fs::Dir> {
    use cap_fs_ext::DirExt;
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected an absolute directory",
        ));
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected an absolute directory",
        ));
    }
    let mut anchor = prefix.as_os_str().to_os_string();
    anchor.push("\\");
    let mut dir =
        cap_std::fs::Dir::open_ambient_dir(PathBuf::from(anchor), cap_std::ambient_authority())?;
    for component in components {
        match component {
            Component::Normal(name) => dir = dir.open_dir_nofollow(name)?,
            Component::CurDir => (),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Invalid directory component",
                ));
            }
        }
    }
    Ok(dir)
}

/// Create a missing private profile path without weakening existing parents.
/// Retain all returned handles while path-based child processes use it.
pub fn ensure_tree(path: &Path) -> io::Result<Vec<OwnedHandle>> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
        || path.file_name().is_none()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected an absolute private directory",
        ));
    }
    let mut missing = Vec::new();
    let mut cursor = path;
    loop {
        match std::fs::symlink_metadata(cursor) {
            Ok(_) => break,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                missing.push(cursor.to_path_buf());
                cursor = cursor.parent().ok_or_else(|| {
                    io::Error::new(io::ErrorKind::InvalidInput, "Missing profile parent")
                })?;
            }
            Err(error) => return Err(error),
        }
    }
    if missing.is_empty() {
        missing.push(path.to_path_buf());
    }
    let mut handles = Vec::with_capacity(missing.len());
    for directory in missing.into_iter().rev() {
        handles.push(ensure(&directory)?);
    }
    Ok(handles)
}

#[derive(Clone, Copy)]
enum AclKind {
    Root,
    ChildDirectory,
    ChildFile,
}

fn allowed_owner(owner: PSID, user: PSID, kind: AclKind) -> io::Result<bool> {
    // SAFETY: both SIDs are live and have been validated by the caller.
    if unsafe { EqualSid(owner, user) } != 0 {
        return Ok(true);
    }
    if matches!(kind, AclKind::Root) {
        return Ok(false);
    }
    // An elevated administrator token can make Administrators the owner of
    // files it creates, despite the inherited ACL granting only this user.
    // Accept exactly that default owner; never accept an arbitrary group.
    let default_owner = token_information(TokenOwner, std::mem::size_of::<TOKEN_OWNER>())?;
    // SAFETY: this buffer is a live, successful TokenOwner result.
    let default_sid = unsafe { (*(default_owner.as_ptr().cast::<TOKEN_OWNER>())).Owner };
    if default_sid.is_null() || unsafe { IsValidSid(default_sid) } == 0 {
        return Err(io::Error::other("Invalid Windows token owner"));
    }
    let mut admin = [0u32; 17];
    let mut length = std::mem::size_of_val(&admin) as u32;
    // SAFETY: admin is aligned writable storage for SECURITY_MAX_SID_SIZE.
    if unsafe {
        CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            ptr::null_mut(),
            admin.as_mut_ptr().cast(),
            &mut length,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: all three SIDs remain valid for these comparisons.
    Ok(unsafe {
        EqualSid(owner, admin.as_mut_ptr().cast()) != 0
            && EqualSid(default_sid, admin.as_mut_ptr().cast()) != 0
    })
}

fn verify_acl(handle: &OwnedHandle, sid: PSID, kind: AclKind) -> io::Result<()> {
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
                || GetSecurityDescriptorControl(security, &mut control, &mut revision) == 0
                || IsValidAcl(acl) == 0
        }
    {
        return Err(invalid());
    }
    if !allowed_owner(owner, sid, kind)? {
        return Err(invalid());
    }
    let required = if matches!(kind, AclKind::Root) {
        SE_DACL_PRESENT | SE_DACL_PROTECTED
    } else {
        SE_DACL_PRESENT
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
    let flags = match kind {
        AclKind::Root => OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE,
        AclKind::ChildDirectory => OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE | INHERITED_ACE,
        AclKind::ChildFile => INHERITED_ACE,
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
    fn relative_lock_excludes_another_writer_and_rejects_hard_links() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let _profile = ensure_tree(&profile).unwrap();
        let stage = profile.join("stage");
        let directory = create_new(&stage).unwrap();
        let name = std::ffi::OsStr::new("writer.lock");
        let first = open_lock_file(&directory, name).unwrap();
        first.try_lock().unwrap();
        let second = open_lock_file(&directory, name).unwrap();
        assert!(second.try_lock().is_err());
        drop(first);
        second.try_lock().unwrap();
        drop(second);
        let lock_path = stage.join(name);
        std::fs::write(&lock_path, b"keep").unwrap();
        std::fs::hard_link(&lock_path, stage.join("alias.lock")).unwrap();
        assert!(open_lock_file(&directory, name).is_err());
        assert_eq!(std::fs::read(lock_path).unwrap(), b"keep");
        assert!(open_lock_file(&directory, std::ffi::OsStr::new("../outside")).is_err());
    }

    #[test]
    fn inherited_session_directory_can_hold_a_relative_lock() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let _profile = ensure_tree(&profile).unwrap();
        let session = profile.join("session");
        std::fs::create_dir(&session).unwrap();
        let directory = open_session_directory(&session).unwrap();
        let lock = open_lock_file(&directory, std::ffi::OsStr::new("writer.lock")).unwrap();
        lock.try_lock().unwrap();
        assert!(std::fs::rename(&session, profile.join("replacement")).is_err());
    }

    #[test]
    fn exclusive_private_directory_never_reuses_existing_content() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let _profile = ensure_tree(&profile).unwrap();
        let stage = profile.join("stage");
        let guard = create_new(&stage).unwrap();
        std::fs::write(stage.join("retained"), b"existing").unwrap();
        assert!(create_new(&stage).is_err());
        assert_eq!(std::fs::read(stage.join("retained")).unwrap(), b"existing");
        drop(guard);
        let reopened = open_existing(&stage).unwrap();
        drop(reopened);
        assert_eq!(
            directory_identity(&stage).unwrap(),
            directory_identity(&stage).unwrap()
        );
        assert_ne!(
            directory_identity(&profile).unwrap(),
            directory_identity(&stage).unwrap()
        );
        assert_eq!(
            directory_endpoint_key(&stage).unwrap(),
            directory_endpoint_key(&stage.canonicalize().unwrap()).unwrap()
        );
        assert_ne!(
            directory_endpoint_key(&profile).unwrap(),
            directory_endpoint_key(&stage).unwrap()
        );
        let service = native_endpoint(&profile, NativeEndpoint::Service).unwrap();
        let live = native_endpoint(&profile, NativeEndpoint::Live).unwrap();
        assert_ne!(service, live);
        assert_eq!(
            service,
            native_endpoint(&profile.canonicalize().unwrap(), NativeEndpoint::Service).unwrap()
        );
        assert_ne!(
            service,
            native_endpoint(&stage, NativeEndpoint::Service).unwrap()
        );
        let missing = profile.join("missing");
        assert!(open_existing(&missing).is_err());
        assert!(!missing.exists());
    }

    #[test]
    fn child_owner_exception_never_accepts_everyone_or_an_administrator_owned_root() {
        use windows_sys::Win32::Security::WinWorldSid;
        let user = token_user().unwrap();
        let mut world = [0u32; 17];
        let mut world_len = std::mem::size_of_val(&world) as u32;
        assert_ne!(
            unsafe {
                CreateWellKnownSid(
                    WinWorldSid,
                    ptr::null_mut(),
                    world.as_mut_ptr().cast(),
                    &mut world_len,
                )
            },
            0
        );
        assert!(
            !allowed_owner(
                world.as_mut_ptr().cast(),
                token_sid(&user),
                AclKind::ChildFile
            )
            .unwrap()
        );
        let mut admin = [0u32; 17];
        let mut admin_len = std::mem::size_of_val(&admin) as u32;
        assert_ne!(
            unsafe {
                CreateWellKnownSid(
                    WinBuiltinAdministratorsSid,
                    ptr::null_mut(),
                    admin.as_mut_ptr().cast(),
                    &mut admin_len,
                )
            },
            0
        );
        if unsafe { EqualSid(admin.as_mut_ptr().cast(), token_sid(&user)) } == 0 {
            assert!(
                !allowed_owner(admin.as_mut_ptr().cast(), token_sid(&user), AclKind::Root).unwrap()
            );
        }
    }

    fn assert_child_acl(file: &OwnedHandle, user: &[usize], path: &Path) {
        if let Err(error) = verify_acl(file, token_sid(user), AclKind::ChildFile) {
            let _ = std::process::Command::new("icacls").arg(path).status();
            let mut owner = ptr::null_mut();
            let mut acl: *mut ACL = ptr::null_mut();
            let mut security: PSECURITY_DESCRIPTOR = ptr::null_mut();
            let status = unsafe {
                GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    &mut owner,
                    ptr::null_mut(),
                    &mut acl,
                    ptr::null_mut(),
                    &mut security,
                )
            };
            let _security = LocalMemory(security);
            if status == 0 && !owner.is_null() && !acl.is_null() {
                use windows_sys::Win32::Security::{
                    CreateWellKnownSid, WinBuiltinAdministratorsSid, WinLocalSystemSid,
                };
                let is_owner = |kind| {
                    let mut buffer = [0u32; 17];
                    let mut length = std::mem::size_of_val(&buffer) as u32;
                    unsafe {
                        CreateWellKnownSid(
                            kind,
                            ptr::null_mut(),
                            buffer.as_mut_ptr().cast(),
                            &mut length,
                        ) != 0
                            && EqualSid(owner, buffer.as_mut_ptr().cast()) != 0
                    }
                };
                let mut control = 0;
                let mut revision = 0;
                unsafe {
                    GetSecurityDescriptorControl(security, &mut control, &mut revision);
                }
                let mut raw = ptr::null_mut();
                let got_ace = unsafe { GetAce(acl, 0, &mut raw) } != 0 && !raw.is_null();
                eprintln!(
                    "ACL diagnostics: owner_matches={}, owner_is_admin={}, owner_is_system={}, control={control:#x}, ace_count={}, first_ace_flags={:?}",
                    unsafe { EqualSid(owner, token_sid(user)) != 0 },
                    is_owner(WinBuiltinAdministratorsSid),
                    is_owner(WinLocalSystemSid),
                    unsafe { (*acl).AceCount },
                    if got_ace {
                        Some(unsafe { (*raw.cast::<ACE_HEADER>()).AceFlags })
                    } else {
                        None
                    }
                );
            }
            panic!("Created file did not satisfy the private ACL check: {error}");
        }
    }

    #[test]
    fn creates_and_pins_missing_private_profile_parents() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("new").join("nested").join("profile");
        let guards = ensure_tree(&profile).unwrap();
        assert_eq!(guards.len(), 3);
        let reopened = ensure_tree(&profile).unwrap();
        assert_eq!(reopened.len(), 1);
        drop(reopened);
        let child = profile.join("child");
        std::fs::write(&child, b"private").unwrap();
        let file: OwnedHandle = std::fs::File::open(&child).unwrap().into();
        let user = token_user().unwrap();
        assert_child_acl(&file, &user, &child);
        drop(file);
        assert!(std::fs::rename(root.path().join("new"), root.path().join("moved")).is_err());
        drop(guards);
        std::fs::rename(root.path().join("new"), root.path().join("moved")).unwrap();
    }

    #[test]
    fn child_process_inherits_private_file_permissions() {
        if let Some(directory) = std::env::var_os("TILLER_PRIVATE_DIR_CHILD") {
            std::fs::write(PathBuf::from(directory).join("from-child"), b"private").unwrap();
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        let guard = ensure(&private).unwrap();
        let test_name = format!(
            "{}::child_process_inherits_private_file_permissions",
            module_path!().split_once("::").unwrap().1
        );
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("--exact")
            .arg(test_name)
            .env("TILLER_PRIVATE_DIR_CHILD", &private)
            .status()
            .unwrap();
        assert!(result.success());
        let file: OwnedHandle = std::fs::File::open(private.join("from-child"))
            .unwrap()
            .into();
        let user = token_user().unwrap();
        assert_child_acl(&file, &user, &private.join("from-child"));
        drop(file);
        drop(guard);
    }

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
        assert_child_acl(&file, &user, &child);
        drop(file);
        let nested = private.join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("child.txt"), b"private").unwrap();
        let nested_file: OwnedHandle = std::fs::File::open(nested.join("child.txt"))
            .unwrap()
            .into();
        assert_child_acl(&nested_file, &user, &nested.join("child.txt"));
        drop(nested_file);
        sync_directory(&private).unwrap();
        sync_directory(&nested).unwrap();
        assert!(sync_directory(&private.join("missing")).is_err());
        assert!(!private.join("missing").exists());
        let public = root.path().join("public");
        std::fs::create_dir(&public).unwrap();
        let granted = std::process::Command::new("icacls")
            .arg(&public)
            .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
            .status()
            .unwrap();
        assert!(granted.success());
        assert!(ensure(&public).is_err());
        assert!(sync_directory(&public).is_err());
        let junction = root.path().join("junction");
        let created = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&public)
            .status()
            .unwrap();
        assert!(created.success());
        assert!(ensure(&junction).is_err());
        assert!(ensure(&junction.join("child")).is_err());
        assert!(ensure_tree(&junction.join("one").join("two")).is_err());
        assert!(!public.join("child").exists());
        assert!(!public.join("one").exists());
        std::fs::remove_dir(&junction).unwrap();
        drop(guard);
    }

    #[test]
    fn held_directory_cannot_be_renamed() {
        use windows_sys::Win32::{
            Foundation::INVALID_HANDLE_VALUE,
            Storage::FileSystem::{
                CreateFileW, DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, OPEN_EXISTING,
            },
        };
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("private");
        let guard = ensure(&private).unwrap();
        let path: Vec<u16> = private.as_os_str().encode_wide().chain(Some(0)).collect();
        let open_for_delete = || unsafe {
            CreateFileW(
                path.as_ptr(),
                DELETE | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                ptr::null_mut(),
            )
        };
        let raw = open_for_delete();
        if raw != INVALID_HANDLE_VALUE {
            drop(unsafe { OwnedHandle::from_raw_handle(raw) });
            panic!("another handle obtained delete access to the held directory");
        }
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
        let raw = open_for_delete();
        assert_ne!(
            raw, INVALID_HANDLE_VALUE,
            "delete access remained unavailable after release"
        );
        drop(unsafe { OwnedHandle::from_raw_handle(raw) });
        std::fs::rename(&private, root.path().join("moved")).unwrap();
    }

    #[test]
    fn held_directory_parent_cannot_be_renamed() {
        let root = tempfile::tempdir().unwrap();
        let grandparent = root.path().join("grandparent");
        let parent = grandparent.join("parent");
        std::fs::create_dir_all(&parent).unwrap();
        let guard = ensure(&parent.join("private")).unwrap();
        assert!(std::fs::rename(&parent, root.path().join("moved-parent")).is_err());
        assert!(std::fs::rename(&grandparent, root.path().join("moved-grandparent")).is_err());
        drop(guard);
        std::fs::rename(&grandparent, root.path().join("moved-grandparent")).unwrap();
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

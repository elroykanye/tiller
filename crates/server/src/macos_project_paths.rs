//! macOS directory-relative traversal without following symbolic links.
use rustix::{
    fd::{AsFd, OwnedFd},
    fs::{CWD, Mode, OFlags, fstat, openat},
};
use std::{
    io,
    path::{Component, Path},
};

fn directory_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

/// Open every component of an absolute project root without following links.
pub(crate) fn open_root(path: &Path) -> io::Result<OwnedFd> {
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(io::Error::other("Project path is not absolute"));
    }
    let mut current = openat(CWD, "/", directory_flags(), Mode::empty())?;
    for part in components {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid project path"));
        };
        current = openat(&current, name, directory_flags(), Mode::empty())?;
    }
    Ok(current)
}

/// Keep grants on ordinary working filesystems rather than system pseudo-filesystems.
pub(crate) fn supported_filesystem(dir: impl AsFd) -> io::Result<bool> {
    use std::{mem::MaybeUninit, os::fd::AsRawFd};
    let mut info = MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: dir is live and info points to writable statfs storage.
    if unsafe { libc::fstatfs(dir.as_fd().as_raw_fd(), info.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    let bytes: Vec<u8> = info
        .f_fstypename
        .iter()
        .take_while(|&&byte| byte != 0)
        .map(|&byte| byte as u8)
        .collect();
    Ok(matches!(
        bytes.as_slice(),
        b"apfs" | b"hfs" | b"nfs" | b"smbfs" | b"exfat" | b"msdos" | b"fusefs" | b"macfuse"
    ))
}

/// Open a relative child, rejecting links and optionally crossing a filesystem.
pub(crate) fn open_beneath(
    root: impl AsFd,
    path: &Path,
    final_flags: OFlags,
    same_volume: bool,
) -> io::Result<OwnedFd> {
    let original_device = fstat(&root)?.st_dev;
    let mut current = openat(&root, ".", directory_flags(), Mode::empty())?;
    let mut parts = path.components().peekable();
    if path == Path::new(".") || path.as_os_str().is_empty() {
        return Ok(current);
    }
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid project path"));
        };
        let flags = if parts.peek().is_some() {
            directory_flags()
        } else {
            final_flags | OFlags::CLOEXEC | OFlags::NOFOLLOW
        };
        let next = openat(&current, name, flags, Mode::empty())?;
        if same_volume && fstat(&next)?.st_dev != original_device {
            return Err(io::Error::other("Project path crosses a filesystem"));
        }
        current = next;
    }
    Ok(current)
}

pub(crate) fn open_directory(
    root: impl AsFd,
    path: &Path,
    same_volume: bool,
) -> io::Result<OwnedFd> {
    open_beneath(root, path, OFlags::RDONLY | OFlags::DIRECTORY, same_volume)
}

/// Rename relative to held directories without replacing an existing entry.
pub(crate) fn rename_exclusive(
    from: impl AsFd,
    source: &std::ffi::OsStr,
    to: impl AsFd,
    destination: &std::ffi::OsStr,
) -> io::Result<()> {
    use std::{
        ffi::CString,
        os::unix::{ffi::OsStrExt, io::AsRawFd},
    };
    unsafe extern "C" {
        fn renameatx_np(
            from_dir: i32,
            from: *const std::ffi::c_char,
            to_dir: i32,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    let source =
        CString::new(source.as_bytes()).map_err(|_| io::Error::other("Invalid source name"))?;
    let destination = CString::new(destination.as_bytes())
        .map_err(|_| io::Error::other("Invalid destination name"))?;
    // SAFETY: held descriptors and both NUL-terminated names remain live for the call.
    if unsafe {
        renameatx_np(
            from.as_fd().as_raw_fd(),
            source.as_ptr(),
            to.as_fd().as_raw_fd(),
            destination.as_ptr(),
            4,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Read, os::unix::fs::symlink};

    #[test]
    fn held_project_paths_reject_links_and_parent_traversal() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        fs::create_dir(base.join("src")).unwrap();
        fs::write(base.join("src/file.txt"), b"inside").unwrap();
        fs::write(outside.path().join("secret"), b"outside").unwrap();
        symlink(outside.path(), base.join("link")).unwrap();
        let dir = open_root(&base).unwrap();
        assert!(supported_filesystem(&dir).unwrap());
        let mut text = String::new();
        fs::File::from(
            open_beneath(&dir, Path::new("src/file.txt"), OFlags::RDONLY, true).unwrap(),
        )
        .read_to_string(&mut text)
        .unwrap();
        assert_eq!(text, "inside");
        assert!(open_directory(&dir, Path::new("src"), true).is_ok());
        assert!(open_beneath(&dir, Path::new("../secret"), OFlags::RDONLY, true).is_err());
        assert!(open_beneath(&dir, Path::new("link/secret"), OFlags::RDONLY, true).is_err());
        assert!(open_root(&base.join("link")).is_err());
    }

    #[test]
    fn rename_does_not_replace_existing_destination() {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        fs::write(base.join("source"), b"source").unwrap();
        fs::write(base.join("target"), b"target").unwrap();
        let dir = open_root(&base).unwrap();
        assert!(rename_exclusive(&dir, "source".as_ref(), &dir, "target".as_ref()).is_err());
        assert_eq!(fs::read(base.join("source")).unwrap(), b"source");
        assert_eq!(fs::read(base.join("target")).unwrap(), b"target");
        rename_exclusive(&dir, "source".as_ref(), &dir, "new".as_ref()).unwrap();
        assert_eq!(fs::read(base.join("new")).unwrap(), b"source");
    }
}

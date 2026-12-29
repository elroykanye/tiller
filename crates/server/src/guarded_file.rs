//! Open an absolute file path without following links in any component.
use std::{fs::File, io, path::Path};

pub(super) fn open(path: &Path) -> io::Result<File> {
    open_impl(path, true)
}

pub(crate) fn open_regular(path: &Path) -> io::Result<File> {
    open_impl(path, false)
}

#[cfg(target_os = "linux")]
fn open_impl(path: &Path, require_single_link: bool) -> io::Result<File> {
    use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
    let fd = openat2(
        CWD,
        path,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )?;
    check(File::from(fd), require_single_link)
}

#[cfg(target_os = "macos")]
fn open_impl(path: &Path, require_single_link: bool) -> io::Result<File> {
    use rustix::fs::{CWD, Mode, OFlags, openat};
    use std::path::Component;
    if !path.is_absolute() {
        return Err(io::Error::other("Capture path is not absolute"));
    }
    let mut parts = path.components().peekable();
    if !matches!(parts.next(), Some(Component::RootDir)) {
        return Err(io::Error::other("Invalid capture path"));
    }
    let mut parent = openat(
        CWD,
        "/",
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW,
        Mode::empty(),
    )?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid capture path"));
        };
        let flags = OFlags::RDONLY
            | OFlags::CLOEXEC
            | OFlags::NOFOLLOW
            | if parts.peek().is_some() {
                OFlags::DIRECTORY
            } else {
                OFlags::NONBLOCK
            };
        let fd = openat(&parent, name, flags, Mode::empty())?;
        if parts.peek().is_none() {
            return check(File::from(fd), require_single_link);
        }
        parent = fd;
    }
    Err(io::Error::other("Missing capture file"))
}

#[cfg(windows)]
fn open_impl(path: &Path, require_single_link: bool) -> io::Result<File> {
    use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
    use std::path::{Component, PathBuf};
    let mut parts = path.components().peekable();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(io::Error::other("Capture path is not absolute"));
    };
    if !matches!(parts.next(), Some(Component::RootDir)) {
        return Err(io::Error::other("Capture path is not absolute"));
    }
    let mut anchor = prefix.as_os_str().to_os_string();
    anchor.push("\\");
    let mut dir =
        cap_std::fs::Dir::open_ambient_dir(PathBuf::from(anchor), cap_std::ambient_authority())?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid capture path"));
        };
        if parts.peek().is_none() {
            let mut options = cap_std::fs::OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No);
            return check(
                dir.open_with(name, &options)?.into_std(),
                require_single_link,
            );
        }
        dir = dir.open_dir_nofollow(name)?;
    }
    Err(io::Error::other("Missing capture file"))
}

fn check(file: File, require_single_link: bool) -> io::Result<File> {
    let metadata = file.metadata()?;
    #[cfg(unix)]
    let regular = {
        use std::os::unix::fs::MetadataExt;
        !require_single_link || metadata.nlink() == 1
    };
    #[cfg(windows)]
    let regular = {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
            && (!require_single_link || tiller_native_sessions::has_one_link(&file)?)
    };
    if !metadata.is_file() || !regular {
        return Err(io::Error::other("Invalid Pi context capture"));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn opens_regular_capture_and_rejects_a_hard_link() {
        let root = tempfile::tempdir().unwrap();
        let capture = root.path().canonicalize().unwrap().join("capture.json");
        fs::write(&capture, b"[]").unwrap();
        assert!(open(&capture).is_ok());
        fs::hard_link(&capture, capture.parent().unwrap().join("alias.json")).unwrap();
        assert!(open(&capture).is_err());
        assert!(open_regular(&capture).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_a_linked_parent() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("capture.json"), b"[]").unwrap();
        let root = root.path().canonicalize().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("redirect")).unwrap();
        assert!(open(&root.join("redirect/capture.json")).is_err());
        assert!(open_regular(&root.join("redirect/capture.json")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn rejects_a_junction_parent() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("capture.json"), b"[]").unwrap();
        let shell = std::env::var_os("COMSPEC").expect("Windows command interpreter");
        let output = std::process::Command::new(shell)
            .args(["/D", "/C", "mklink", "/J"])
            .arg(root.path().join("redirect"))
            .arg(outside.path())
            .output()
            .unwrap();
        assert!(output.status.success(), "Could not create junction fixture");
        assert!(open(&root.path().join("redirect/capture.json")).is_err());
        assert!(open_regular(&root.path().join("redirect/capture.json")).is_err());
    }
}

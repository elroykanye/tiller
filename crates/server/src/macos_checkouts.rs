//! Checkout operations using held, no-follow macOS directory descriptors.
use rustix::{
    fd::{AsFd, OwnedFd},
    fs::{AtFlags, Dir, FileType, Mode, fsync, mkdirat, statat, unlinkat},
    io::Errno,
};
use std::{ffi::OsStr, io, os::unix::ffi::OsStrExt, path::Path, time::Duration};

fn storage_parent(path: &Path, create: bool) -> io::Result<OwnedFd> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing checkout parent"))?;
    let runtime = parent
        .parent()
        .ok_or_else(|| io::Error::other("Missing checkout runtime"))?;
    let name = parent
        .file_name()
        .ok_or_else(|| io::Error::other("Missing checkout storage name"))?;
    let root = crate::macos_project_paths::open_root(runtime)?;
    if create {
        match mkdirat(&root, name, Mode::RWXU) {
            Ok(()) => fsync(&root)?,
            Err(Errno::EXIST) => (),
            Err(error) => return Err(error.into()),
        }
    }
    crate::macos_project_paths::open_directory(&root, Path::new(name), true)
}

pub(super) fn move_checkout(from: &Path, to: &Path) -> io::Result<()> {
    let source = storage_parent(from, false)?;
    let destination = storage_parent(to, true)?;
    let from_name = from
        .file_name()
        .ok_or_else(|| io::Error::other("Missing checkout ID"))?;
    let to_name = to
        .file_name()
        .ok_or_else(|| io::Error::other("Missing checkout ID"))?;
    crate::macos_project_paths::open_directory(&source, Path::new(from_name), true)?;
    crate::macos_project_paths::rename_exclusive(&source, from_name, &destination, to_name)?;
    let _ = fsync(&source);
    let _ = fsync(&destination);
    Ok(())
}

fn remove(parent: impl AsFd, name: &OsStr, depth: usize, count: &mut usize) -> io::Result<()> {
    *count += 1;
    if depth > 128 || *count > 100_000 {
        return Err(io::Error::other("Checkout cleanup safety limit reached"));
    }
    let info = statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(info.st_mode) != FileType::Directory {
        unlinkat(&parent, name, AtFlags::empty())?;
        return Ok(());
    }
    let directory = crate::macos_project_paths::open_directory(&parent, Path::new(name), true)?;
    for entry in Dir::read_from(&directory)? {
        let entry = entry?;
        let bytes = entry.file_name().to_bytes();
        if bytes == b"." || bytes == b".." {
            continue;
        }
        remove(&directory, OsStr::from_bytes(bytes), depth + 1, count)?;
    }
    unlinkat(parent, name, AtFlags::REMOVEDIR)?;
    Ok(())
}

pub(super) fn remove_checkout(path: &Path) -> io::Result<()> {
    let parent = storage_parent(path, false)?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("Missing checkout ID"))?;
    let info = statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(info.st_mode) != FileType::Directory {
        return Err(io::Error::other("Checkout is not a directory"));
    }
    remove(&parent, name, 0, &mut 0)?;
    let _ = fsync(parent);
    Ok(())
}

pub(super) async fn disk_bytes(path: &Path) -> Option<u64> {
    let output = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::process::Command::new("/usr/bin/du")
            .env_clear()
            .kill_on_drop(true)
            .arg("-skx")
            .arg(path)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    std::str::from_utf8(output.stdout.split(|byte| *byte == b'\t').next()?)
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()?
        .checked_mul(1024)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[tokio::test]
    async fn preserve_and_cleanup_do_not_follow_links() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        let live = root.join("runs/run-1");
        let saved = root.join("preserved-runs/run-1");
        let cleanup = root.join("checkout-cleanup/run-1");
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir_all(&live).unwrap();
        fs::write(live.join("work"), b"work").unwrap();
        fs::write(outside.path().join("keep"), b"keep").unwrap();
        symlink(outside.path(), live.join("outside")).unwrap();
        move_checkout(&live, &saved).unwrap();
        assert_eq!(fs::read(saved.join("work")).unwrap(), b"work");
        assert!(disk_bytes(&saved).await.is_some());
        fs::create_dir_all(&live).unwrap();
        fs::write(live.join("keep"), b"original").unwrap();
        assert!(move_checkout(&saved, &live).is_err());
        assert_eq!(fs::read(live.join("keep")).unwrap(), b"original");
        move_checkout(&saved, &cleanup).unwrap();
        remove_checkout(&cleanup).unwrap();
        assert!(!cleanup.exists());
        assert_eq!(fs::read(outside.path().join("keep")).unwrap(), b"keep");
    }
}

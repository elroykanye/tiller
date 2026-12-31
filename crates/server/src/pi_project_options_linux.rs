//! Linux file operations for project Pi settings.
use super::*;
use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Mode, OFlags, RenameFlags, ResolveFlags, mkdirat, openat2, renameat_with, unlinkat,
};
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};

pub(super) type Folder = OwnedFd;
pub(super) type FileMode = u32;

pub(super) fn open_folder(root: &FsPath, create: bool) -> io::Result<Option<Folder>> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC;
    let base = openat2(
        rustix::fs::CWD,
        root,
        flags,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )?;
    if create {
        match mkdirat(&base, ".pi", Mode::RWXU) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => (),
            Err(e) => return Err(e.into()),
        }
    }
    match openat2(
        &base,
        ".pi",
        flags,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    ) {
        Ok(fd) => Ok(Some(fd)),
        Err(rustix::io::Errno::NOENT) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub(super) fn read_file(dir: Option<&Folder>) -> io::Result<(Value, String, Option<FileMode>)> {
    let missing = || (json!({}), "absent".to_string(), None);
    let Some(dir) = dir else { return Ok(missing()) };
    let fd = match openat2(
        dir,
        "settings.json",
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    ) {
        Err(rustix::io::Errno::NOENT) => return Ok(missing()),
        result => result?,
    };
    let file = fs::File::from(fd);
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > 1024 * 1024 {
        return Err(io::Error::other(
            "Expected a regular project settings file under 1 MiB.",
        ));
    }
    let mut bytes = Vec::new();
    file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 1024 * 1024 {
        return Err(io::Error::other("Project settings exceed 1 MiB."));
    }
    let doc = serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    Ok((
        doc,
        format!("{:x}", Sha256::digest(&bytes)),
        Some(meta.mode()),
    ))
}

pub(super) fn write_file(
    dir: &Folder,
    doc: &Value,
    version: &str,
    mode: Option<FileMode>,
) -> io::Result<()> {
    let name = format!(".tiller-settings-{}", Uuid::new_v4());
    if mode.is_some_and(|m| m & 0o222 == 0) {
        return Err(io::Error::other("Project settings are read-only."));
    }
    let fd = rustix::fs::openat(
        dir,
        name.as_str(),
        OFlags::WRONLY | OFlags::EXCL | OFlags::CREATE | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?;
    let write = || -> io::Result<()> {
        let mut file = fs::File::from(fd);
        serde_json::to_writer_pretty(&mut file, doc)?;
        file.write_all(b"\n")?;
        if let Some(mode) = mode {
            file.set_permissions(fs::Permissions::from_mode(mode & 0o777))?;
        }
        file.sync_all()?;
        if read_file(Some(dir))?.1 != version {
            return Err(io::Error::other("Project settings changed while saving."));
        }
        renameat_with(
            dir,
            name.as_str(),
            dir,
            "settings.json",
            if mode.is_none() {
                RenameFlags::NOREPLACE
            } else {
                RenameFlags::empty()
            },
        )?;
        rustix::fs::fsync(dir)?;
        Ok(())
    };
    if let Err(e) = write() {
        let _ = unlinkat(dir, name.as_str(), AtFlags::empty());
        return Err(e);
    }
    Ok(())
}

pub(super) fn lock(dir: &Folder) -> io::Result<()> {
    mkdirat(dir, "settings.json.lock", Mode::RWXU).map_err(Into::into)
}

pub(super) fn unlock(dir: &Folder) -> io::Result<()> {
    unlinkat(dir, "settings.json.lock", AtFlags::REMOVEDIR).map_err(Into::into)
}

//! Handle-relative Windows operations for project Pi settings.
use super::*;
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use std::io::{Read, Write};
use std::os::windows::fs::MetadataExt;
use std::path::Component;

pub(super) type Folder = cap_std::fs::Dir;
pub(super) type FileMode = bool;

pub(super) fn open_folder(root: &FsPath, create: bool) -> io::Result<Option<Folder>> {
    let mut components = root.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Err(io::Error::other("Project path is not absolute"));
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return Err(io::Error::other("Project path is not absolute"));
    }
    let mut anchor = prefix.as_os_str().to_os_string();
    anchor.push("\\");
    let mut dir = Folder::open_ambient_dir(PathBuf::from(anchor), cap_std::ambient_authority())?;
    for component in components {
        match component {
            Component::Normal(name) => dir = dir.open_dir_nofollow(name)?,
            _ => return Err(io::Error::other("Invalid project path")),
        }
    }
    if create {
        match dir.create_dir(".pi") {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
    }
    match dir.open_dir_nofollow(".pi") {
        Ok(dir) => Ok(Some(dir)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(super) fn read_file(dir: Option<&Folder>) -> io::Result<(Value, String, Option<FileMode>)> {
    let Some(dir) = dir else {
        return Ok((json!({}), "absent".into(), None));
    };
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    let file = match dir.open_with("settings.json", &options) {
        Ok(file) => file.into_std(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok((json!({}), "absent".into(), None));
        }
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    if !metadata.is_file()
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !tiller_native_sessions::has_one_link(&file)?
        || metadata.len() > 1024 * 1024
    {
        return Err(io::Error::other(
            "Expected a regular single-link project settings file under 1 MiB.",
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
        Some(metadata.permissions().readonly()),
    ))
}

pub(super) fn write_file(
    dir: &Folder,
    doc: &Value,
    version: &str,
    mode: Option<FileMode>,
) -> io::Result<()> {
    if mode == Some(true) {
        return Err(io::Error::other("Project settings are read-only."));
    }
    let name = format!(".tiller-settings-{}", Uuid::new_v4());
    let mut options = cap_std::fs::OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    let mut file = dir.open_with(&name, &options)?.into_std();
    let write = (|| -> io::Result<()> {
        serde_json::to_writer_pretty(&mut file, doc)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        if mode.is_some() {
            let mut read_options = cap_std::fs::OpenOptions::new();
            read_options.read(true).follow(FollowSymlinks::No);
            let original = dir.open_with("settings.json", &read_options)?.into_std();
            let metadata = original.metadata()?;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
            if !metadata.is_file()
                || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || !tiller_native_sessions::has_one_link(&original)?
                || !tiller_native_sessions::windows_private_dir::same_file_security(
                    &original, &file,
                )?
            {
                return Err(io::Error::other(
                    "Cannot safely preserve the current project settings permissions.",
                ));
            }
        }
        drop(file);
        if read_file(Some(dir))?.1 != version {
            return Err(io::Error::other("Project settings changed while saving."));
        }
        if mode.is_none() {
            dir.hard_link(&name, dir, "settings.json")?;
            dir.remove_file(&name)?;
        } else {
            dir.rename(&name, dir, "settings.json")?;
        }
        Ok(())
    })();
    if write.is_err() {
        let _ = dir.remove_file(&name);
    }
    write
}

pub(super) fn lock(dir: &Folder) -> io::Result<()> {
    dir.create_dir("settings.json.lock")
}
pub(super) fn unlock(dir: &Folder) -> io::Result<()> {
    dir.remove_dir("settings.json.lock")
}

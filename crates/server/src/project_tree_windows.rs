//! Windows project tree traversal through retained directory handles.
use super::{TreeEntry, ignored_folders, safe_name};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::{Component, Path},
};

fn parent<'a>(
    root: &Path,
    requested: &'a str,
) -> Result<(cap_std::fs::Dir, &'a std::ffi::OsStr), String> {
    let path = Path::new(requested);
    if !safe_name(path) {
        return Err("Choose a path inside the working project.".into());
    }
    let mut dir = crate::guarded_dir::open_absolute(root)
        .map_err(|_| "The working project could not be opened.")?;
    if let Some(folder) = path.parent() {
        for part in folder.components() {
            let Component::Normal(name) = part else {
                return Err("The parent folder could not be opened.".into());
            };
            dir = dir
                .open_dir_nofollow(name)
                .map_err(|_| "The parent folder could not be opened.")?;
        }
    }
    Ok((
        dir,
        path.file_name().ok_or("Choose a file or folder name.")?,
    ))
}

fn open_sync_directory(dir: &cap_std::fs::Dir) -> io::Result<OwnedHandle> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ReOpenFile(
            handle: *mut std::ffi::c_void,
            access: u32,
            share: u32,
            flags: u32,
        ) -> *mut std::ffi::c_void;
    }
    // Reopen the already-validated directory itself, not its potentially replaced path.
    // FILE_ADD_FILE supplies the write access needed to flush directory metadata.
    let handle = unsafe { ReOpenFile(dir.as_raw_handle(), 0x0002, 0x7, 0x0220_0000) };
    if handle as isize == -1 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: ReOpenFile returned a new owned handle.
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn sync_directory(dir: &OwnedHandle) -> io::Result<()> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FlushFileBuffers(handle: *mut std::ffi::c_void) -> i32;
    }
    // SAFETY: the owned handle remains open throughout the call.
    if unsafe { FlushFileBuffers(dir.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(crate) fn tree_create(root: &Path, path: &str, directory: bool) -> Result<(), String> {
    let (parent, name) = parent(root, path)?;
    let sync = open_sync_directory(&parent)
        .map_err(|error| format!("The parent folder could not be opened for syncing: {error}"))?;
    if directory {
        parent
            .create_dir(name)
            .map_err(|_| "Could not create the folder. It may already exist or be read-only.")?;
    } else {
        let mut options = cap_std::fs::OpenOptions::new();
        options
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No);
        let file = parent
            .open_with(name, &options)
            .map_err(|_| "Could not create the file. It may already exist or be read-only.")?;
        file.into_std()
            .sync_all()
            .map_err(|_| "The file was created, but its contents could not be synced.")?;
    }
    sync_directory(&sync)
        .map_err(|_| "The item was created, but the folder could not be synced.".to_owned())
}

pub(crate) fn tree_rename(root: &Path, source: &str, destination: &str) -> Result<(), String> {
    let (from, name) = parent(root, source)?;
    let (to, target) = parent(root, destination)?;
    let from_sync = open_sync_directory(&from)
        .map_err(|error| format!("The source folder could not be opened for syncing: {error}"))?;
    let to_sync = open_sync_directory(&to).map_err(|error| {
        format!("The destination folder could not be opened for syncing: {error}")
    })?;
    crate::windows_rename::rename_noreplace(&from, name, &to, target)
        .map_err(|_| "Could not rename the item. The destination may exist or be read-only.")?;
    sync_directory(&from_sync)
        .and_then(|_| sync_directory(&to_sync))
        .map_err(|_| "The item was renamed, but its folders could not be synced.".to_owned())
}

pub(crate) fn tree(root: &Path, folder: &str) -> Result<Vec<TreeEntry>, String> {
    let unavailable = || "This project folder could not be read.".to_owned();
    if !folder.is_empty() && !safe_name(Path::new(folder)) {
        return Err(unavailable());
    }
    let mut dir = crate::guarded_dir::open_absolute(root).map_err(|_| unavailable())?;
    if !folder.is_empty() {
        for component in Path::new(folder).components() {
            let Component::Normal(name) = component else {
                return Err(unavailable());
            };
            dir = dir.open_dir_nofollow(name).map_err(|_| unavailable())?;
        }
    }
    let mut entries = Vec::new();
    for entry in dir.entries().map_err(|_| unavailable())? {
        let entry = entry.map_err(|_| unavailable())?;
        let name = entry.file_name().into_string().map_err(|_| {
            "This folder contains a filename that cannot be displayed as UTF-8.".to_owned()
        })?;
        let path = Path::new(folder).join(&name);
        if !safe_name(&path) {
            continue;
        }
        let kind = entry.file_type().map_err(|_| unavailable())?;
        let kind = if kind.is_dir() {
            if dir.open_dir_nofollow(&name).is_err() {
                continue;
            }
            "directory"
        } else if kind.is_file() {
            if crate::guarded_dir::open_regular(&dir, Path::new(&name), u64::MAX, false).is_err() {
                continue;
            }
            "file"
        } else {
            continue;
        };
        if let Some(path) = path.to_str() {
            entries.push(TreeEntry {
                path: path.to_owned(),
                kind,
            });
        }
    }
    let ignored = ignored_folders(
        root,
        entries
            .iter()
            .filter(|entry| entry.kind == "directory")
            .map(|entry| entry.path.as_str()),
    );
    entries.retain(|entry| entry.kind != "directory" || !ignored.contains(&entry.path));
    entries.sort_by(|left, right| {
        (left.kind != "directory")
            .cmp(&(right.kind != "directory"))
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(entries)
}

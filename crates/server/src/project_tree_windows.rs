//! Windows project tree traversal through retained directory handles.
use super::{TreeEntry, ignored_folders, safe_name};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use std::{
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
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
    let sync = crate::windows_rename::open_directory_for_sync(&parent)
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
    let from_sync = crate::windows_rename::open_directory_for_sync(&from)
        .map_err(|error| format!("The source folder could not be opened for syncing: {error}"))?;
    let to_sync = crate::windows_rename::open_directory_for_sync(&to).map_err(|error| {
        format!("The destination folder could not be opened for syncing: {error}")
    })?;
    crate::windows_rename::rename_noreplace(&from, name, &to, target)
        .map_err(|error| format!("Could not rename the item: {error}"))?;
    sync_directory(&from_sync)
        .and_then(|_| sync_directory(&to_sync))
        .map_err(|_| "The item was renamed, but its folders could not be synced.".to_owned())
}

pub(crate) fn tree_delete(root: &Path, path: &str) -> Result<(), String> {
    let (parent, name) = parent(root, path)?;
    let sync = crate::windows_rename::open_directory_for_sync(&parent)
        .map_err(|error| format!("The parent folder could not be opened for syncing: {error}"))?;
    crate::windows_rename::remove_tree(&parent, name).map_err(|error| {
        format!("Could not delete the item; some items may already have been removed: {error}")
    })?;
    sync_directory(&sync)
        .map_err(|_| "The item was deleted, but the folder could not be synced.".to_owned())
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn project_tree_creates_renames_and_removes_without_escaping() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        fs::write(outside.path().join("keep.txt"), "outside").unwrap();

        tree_create(&root, "notes", true).unwrap();
        tree_create(&root, "notes/first.txt", false).unwrap();
        fs::write(root.join("notes/first.txt"), "first").unwrap();
        tree_create(&root, "notes/existing.txt", false).unwrap();
        assert!(tree_rename(&root, "notes/first.txt", "notes/existing.txt").is_err());
        assert_eq!(fs::read_to_string(root.join("notes/first.txt")).unwrap(), "first");
        tree_rename(&root, "notes/first.txt", "notes/renamed.txt").unwrap();
        assert!(tree_create(&root, "../keep.txt", false).is_err());
        assert!(tree_delete(&root, "../keep.txt").is_err());
        assert_eq!(fs::read_to_string(outside.path().join("keep.txt")).unwrap(), "outside");

        let entries = tree(&root, "notes").unwrap();
        assert!(entries.iter().any(|entry| entry.path.ends_with("renamed.txt")));
        tree_delete(&root, "notes").unwrap();
        assert!(!root.join("notes").exists());
    }
}

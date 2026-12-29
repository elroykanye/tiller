//! Windows project tree traversal through retained directory handles.
use super::{TreeEntry, ignored_folders, safe_name};
use cap_fs_ext::DirExt;
use std::path::{Component, Path};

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

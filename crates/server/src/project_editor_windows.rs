//! Windows editor access rooted in retained, non-link-following directories.
use super::{
    EDITOR_LIMIT, EDITOR_LIMIT_NOTICE, EditorError, EditorFile, editor_line_ending, image_mime,
    safe_name,
};
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
    os::windows::fs::MetadataExt,
    path::{Component, Path},
};
use tiller_native_sessions::windows_file_revision::{self, FileRevision};

fn parent<'a>(
    root: &Path,
    requested: &'a str,
) -> Result<(cap_std::fs::Dir, &'a std::ffi::OsStr), EditorError> {
    let path = Path::new(requested);
    let invalid = || EditorError::Unavailable("Choose a file inside the working project.");
    if !safe_name(path) || image_mime(requested).is_some() {
        return Err(invalid());
    }
    let name = path.file_name().ok_or_else(invalid)?;
    let mut dir = crate::guarded_dir::open_absolute(root)
        .map_err(|_| EditorError::Unavailable("The working project could not be opened."))?;
    if let Some(folder) = path.parent() {
        for component in folder.components() {
            let Component::Normal(name) = component else {
                return Err(invalid());
            };
            dir = dir.open_dir_nofollow(name).map_err(|_| invalid())?;
        }
    }
    Ok((dir, name))
}

fn contents(
    dir: &cap_std::fs::Dir,
    name: &std::ffi::OsStr,
    writable: bool,
) -> Result<(EditorFile, FileRevision, File), EditorError> {
    let unavailable = || EditorError::Unavailable(EDITOR_LIMIT_NOTICE);
    let mut options = cap_std::fs::OpenOptions::new();
    options
        .read(true)
        .write(writable)
        .follow(FollowSymlinks::No);
    let mut file = dir
        .open_with(name, &options)
        .map_err(|_| EditorError::Unavailable("The file no longer exists or is linked."))?
        .into_std();
    let metadata = file.metadata().map_err(|_| unavailable())?;
    if !metadata.is_file()
        || metadata.file_attributes() & 0x400 != 0
        || !tiller_native_sessions::has_one_link(&file).map_err(|_| unavailable())?
        || metadata.len() > EDITOR_LIMIT
    {
        return Err(unavailable());
    }
    if writable && metadata.permissions().readonly() {
        return Err(EditorError::Unavailable("This file is read-only."));
    }
    let revision = windows_file_revision::read(&file).map_err(|_| unavailable())?;
    let mut text = String::new();
    (&mut file)
        .take(EDITOR_LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| unavailable())?;
    if text.len() as u64 > EDITOR_LIMIT || text.contains('\0') {
        return Err(unavailable());
    }
    if windows_file_revision::read(&file).map_err(|_| unavailable())? != revision {
        return Err(EditorError::Conflict);
    }
    let line_ending = editor_line_ending(&text)?;
    let version = format!("{:x}", Sha256::digest(text.as_bytes()));
    Ok((
        EditorFile {
            text,
            version,
            line_ending,
        },
        revision,
        file,
    ))
}

pub(crate) fn editor_file(root: &Path, requested: &str) -> Result<EditorFile, EditorError> {
    let (dir, name) = parent(root, requested)?;
    contents(&dir, name, false).map(|(file, _, _)| file)
}

pub(crate) fn save_editor_file(
    root: &Path,
    requested: &str,
    version: &str,
    text: &str,
) -> Result<EditorFile, EditorError> {
    let failed = || {
        EditorError::Unavailable("Could not save this file. The editor still holds your changes.")
    };
    if text.len() as u64 > EDITOR_LIMIT || text.contains('\0') {
        return Err(EditorError::Unavailable(EDITOR_LIMIT_NOTICE));
    }
    let (dir, name) = parent(root, requested)?;
    let parent_revision = windows_file_revision::read(&dir).map_err(|_| failed())?;
    let (current, revision, original) = contents(&dir, name, true)?;
    if current.version != version {
        return Err(EditorError::Conflict);
    }
    let detected = editor_line_ending(text)?;
    let line_ending = if text.contains('\n') {
        detected
    } else {
        current.line_ending
    };
    if text.contains('\n') && current.text.contains('\n') && line_ending != current.line_ending {
        return Err(EditorError::Unavailable(
            "Save with the file’s original line endings.",
        ));
    }
    if text == current.text {
        return Ok(current);
    }
    let stage = format!(".tiller-edit-{}", uuid::Uuid::new_v4());
    let mut options = cap_std::fs::OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    let mut staged = dir
        .open_with(&stage, &options)
        .map_err(|_| failed())?
        .into_std();
    let result = (|| {
        staged.write_all(text.as_bytes()).map_err(|_| failed())?;
        staged.sync_all().map_err(|_| failed())?;
        if !tiller_native_sessions::windows_private_dir::same_file_security(&original, &staged)
            .map_err(|_| failed())?
        {
            return Err(failed());
        }
        let (reopened_parent, _) = parent(root, requested).map_err(|_| EditorError::Conflict)?;
        if !parent_revision.same_object(
            &windows_file_revision::read(&reopened_parent).map_err(|_| EditorError::Conflict)?,
        ) {
            return Err(EditorError::Conflict);
        }
        let (_, actual_revision, actual) =
            contents(&dir, name, true).map_err(|_| EditorError::Conflict)?;
        if actual_revision != revision
            || windows_file_revision::read(&original).map_err(|_| EditorError::Conflict)?
                != revision
        {
            return Err(EditorError::Conflict);
        }
        drop(actual);
        drop(original);
        drop(staged);
        dir.rename(&stage, &dir, name).map_err(|_| failed())?;
        Ok(EditorFile {
            text: text.to_owned(),
            version: format!("{:x}", Sha256::digest(text.as_bytes())),
            line_ending,
        })
    })();
    if result.is_err() {
        let _ = dir.remove_file(&stage);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn editor_keeps_newer_changes_and_the_original_line_endings() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let path = root.join("notes.txt");
        fs::write(&path, "first\r\nsecond\r\n").unwrap();
        let old = editor_file(&root, "notes.txt").unwrap();
        fs::write(&path, "newer\r\n").unwrap();
        assert!(matches!(
            save_editor_file(&root, "notes.txt", &old.version, "stale\r\n"),
            Err(EditorError::Conflict)
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), "newer\r\n");
        let current = editor_file(&root, "notes.txt").unwrap();
        assert!(save_editor_file(&root, "notes.txt", &current.version, "wrong\n").is_err());
        save_editor_file(&root, "notes.txt", &current.version, "saved\r\n").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "saved\r\n");
    }

    #[test]
    fn editor_rejects_hard_links_and_parent_paths() {
        let project = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        fs::write(root.join("original.txt"), "original").unwrap();
        fs::hard_link(root.join("original.txt"), root.join("alias.txt")).unwrap();
        assert!(editor_file(&root, "alias.txt").is_err());
        assert!(editor_file(&root, "../original.txt").is_err());
        assert_eq!(fs::read_to_string(root.join("original.txt")).unwrap(), "original");
    }
}

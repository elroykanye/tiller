//! Open a Windows directory by walking each component without following links.
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use std::{
    fs::File,
    io,
    path::{Component, Path, PathBuf},
};

pub(crate) fn open_absolute(path: &Path) -> io::Result<cap_std::fs::Dir> {
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else {
        return Err(io::Error::other("Directory path is not absolute"));
    };
    if !matches!(parts.next(), Some(Component::RootDir)) {
        return Err(io::Error::other("Directory path is not absolute"));
    }
    let mut anchor = prefix.as_os_str().to_os_string();
    anchor.push("\\");
    let mut dir =
        cap_std::fs::Dir::open_ambient_dir(PathBuf::from(anchor), cap_std::ambient_authority())?;
    for part in parts {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid directory component"));
        };
        dir = dir.open_dir_nofollow(name)?;
    }
    Ok(dir)
}

/// Open a regular file below an already held directory without following links.
pub(crate) fn open_regular(
    root: &cap_std::fs::Dir,
    path: &Path,
    limit: u64,
    single_link: bool,
) -> io::Result<File> {
    use std::os::windows::fs::MetadataExt;
    let mut parts = path.components().peekable();
    let mut dir = root.try_clone()?;
    while let Some(part) = parts.next() {
        let Component::Normal(name) = part else {
            return Err(io::Error::other("Invalid file component"));
        };
        let text = name.to_string_lossy();
        if text.contains(':') || text.ends_with('.') || text.ends_with(' ') {
            return Err(io::Error::other("Invalid file component"));
        }
        if parts.peek().is_none() {
            let mut options = cap_std::fs::OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No);
            let file = dir.open_with(name, &options)?.into_std();
            let metadata = file.metadata()?;
            if !metadata.is_file()
                || metadata.file_attributes() & 0x400 != 0
                || metadata.len() > limit
                || (single_link && !tiller_native_sessions::has_one_link(&file)?)
            {
                return Err(io::Error::other("Invalid project file"));
            }
            return Ok(file);
        }
        dir = dir.open_dir_nofollow(name)?;
    }
    Err(io::Error::other("Missing file name"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn guarded_child_read_rejects_aliases_and_hard_links() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        std::fs::create_dir(root.join("nested")).unwrap();
        let file = root.join("nested/file.txt");
        std::fs::write(&file, b"hello").unwrap();
        let dir = open_absolute(&root).unwrap();
        let mut read = String::new();
        open_regular(&dir, Path::new("nested/file.txt"), 5, true)
            .unwrap()
            .read_to_string(&mut read)
            .unwrap();
        assert_eq!(read, "hello");
        assert!(open_regular(&dir, Path::new("nested/file.txt"), 4, true).is_err());
        assert!(open_regular(&dir, Path::new("../outside"), 100, true).is_err());
        assert!(open_regular(&dir, Path::new("nested/file.txt:stream"), 100, true).is_err());
        std::fs::hard_link(&file, root.join("nested/alias.txt")).unwrap();
        assert!(open_regular(&dir, Path::new("nested/file.txt"), 100, true).is_err());
    }
}

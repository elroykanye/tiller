//! Open a Windows directory by walking each component without following links.
use cap_fs_ext::DirExt;
use std::{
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

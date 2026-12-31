//! Windows folder-grant operations over retained, non-reparse directory handles.
use cap_fs_ext::DirExt;
use std::{
    ffi::OsString,
    io,
    os::windows::ffi::OsStrExt,
    path::{Component, Path, PathBuf, Prefix},
};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CompareStringOrdinal(
        a: *const u16,
        a_len: i32,
        b: *const u16,
        b_len: i32,
        ignore_case: i32,
    ) -> i32;
}

fn equal(a: &std::ffi::OsStr, b: &std::ffi::OsStr) -> bool {
    let a: Vec<u16> = a.encode_wide().collect();
    let b: Vec<u16> = b.encode_wide().collect();
    if a.len() > i32::MAX as usize || b.len() > i32::MAX as usize {
        return false;
    }
    // SAFETY: both wide strings live throughout the call, with explicit lengths.
    unsafe { CompareStringOrdinal(a.as_ptr(), a.len() as i32, b.as_ptr(), b.len() as i32, 1) == 2 }
}

fn parts(path: &Path) -> Option<Vec<OsString>> {
    let mut components = path.components();
    let Component::Prefix(prefix) = components.next()? else {
        return None;
    };
    let volume = match prefix.kind() {
        Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
            OsString::from(format!("{}:", letter as char))
        }
        Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
            let mut value = OsString::from("\\\\");
            value.push(server);
            value.push("\\");
            value.push(share);
            value
        }
        _ => return None,
    };
    if !matches!(components.next(), Some(Component::RootDir)) {
        return None;
    }
    let mut parts = vec![volume];
    for component in components {
        let Component::Normal(name) = component else {
            return None;
        };
        parts.push(name.to_os_string());
    }
    Some(parts)
}

/// Compare Windows path components using Windows' ordinal case rules.
pub(crate) fn relative(root: &Path, path: &Path) -> Option<PathBuf> {
    let root = parts(root)?;
    let path = parts(path)?;
    if path.len() < root.len() || !root.iter().zip(&path).all(|(a, b)| equal(a, b)) {
        return None;
    }
    Some(path[root.len()..].iter().collect())
}

pub(crate) fn disjoint(a: &Path, b: &Path) -> bool {
    parts(a).is_some() && parts(b).is_some() && relative(a, b).is_none() && relative(b, a).is_none()
}

pub(crate) fn allowed(
    path: &Path,
    runtime: &Path,
    home: Option<&Path>,
    restricted: &[PathBuf],
) -> bool {
    let Some(items) = parts(path) else {
        return false;
    };
    if items.len() < 2
        || items[1..]
            .iter()
            .any(|part| !crate::project_path::safe_name(Path::new(part)))
    {
        return false;
    }
    if !disjoint(path, runtime) || home.is_some_and(|home| relative(path, home).is_some()) {
        return false;
    }
    restricted.iter().all(|folder| disjoint(path, folder))
}

pub(crate) fn open_folder(path: &Path) -> io::Result<cap_std::fs::Dir> {
    let canonical = path.canonicalize()?;
    if relative(path, &canonical).as_deref() != Some(Path::new("")) {
        return Err(io::Error::other("Choose a canonical folder"));
    }
    let dir = crate::guarded_dir::open_absolute(path)?;
    crate::windows_rename::directory_identity(&dir)?;
    Ok(dir)
}

pub(crate) fn identity(dir: &cap_std::fs::Dir) -> io::Result<(String, String)> {
    let (volume, index) = crate::windows_rename::directory_identity(dir)?;
    Ok((volume.to_string(), index.to_string()))
}

pub(crate) fn beneath(root: &cap_std::fs::Dir, path: &Path) -> bool {
    if path.as_os_str().is_empty() {
        return true;
    }
    if !crate::project_path::safe_name(path) {
        return false;
    }
    let Ok((volume, _)) = crate::windows_rename::directory_identity(root) else {
        return false;
    };
    let Ok(mut dir) = root.try_clone() else {
        return false;
    };
    let mut components = path.components().peekable();
    while let Some(Component::Normal(name)) = components.next() {
        match dir.open_dir_nofollow(name) {
            Ok(next) => {
                if !crate::windows_rename::directory_identity(&next)
                    .is_ok_and(|(device, _)| device == volume)
                {
                    return false;
                }
                dir = next;
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return dir
                    .symlink_metadata(name)
                    .is_err_and(|error| error.kind() == io::ErrorKind::NotFound);
            }
            Err(_) if components.peek().is_none() => {
                return crate::guarded_dir::open_regular(&dir, Path::new(name), u64::MAX, false)
                    .is_ok();
            }
            Err(_) => return false,
        }
    }
    true
}

//! Checkout storage operations relative to retained Windows directory handles.
use cap_fs_ext::DirExt;
use std::{io, path::Path};

fn sync(dir: &cap_std::fs::Dir) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FlushFileBuffers(handle: *mut std::ffi::c_void) -> i32;
    }
    let handle = crate::windows_rename::open_directory_for_sync(dir)?;
    // SAFETY: handle owns the retained directory for this call.
    if unsafe { FlushFileBuffers(handle.as_raw_handle()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn storage_parent(path: &Path, create: bool) -> io::Result<cap_std::fs::Dir> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::other("Missing checkout parent"))?;
    let runtime = parent
        .parent()
        .ok_or_else(|| io::Error::other("Missing checkout runtime"))?;
    let name = parent
        .file_name()
        .ok_or_else(|| io::Error::other("Missing storage name"))?;
    let root = crate::guarded_dir::open_absolute(runtime)?;
    if create {
        match root.create_dir(name) {
            Ok(()) => sync(&root)?,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
    }
    let folder = root.open_dir_nofollow(name)?;
    let (root_volume, _) = crate::windows_rename::directory_identity(&root)?;
    let (folder_volume, _) = crate::windows_rename::directory_identity(&folder)?;
    if root_volume != folder_volume {
        return Err(io::Error::other("Checkout storage crosses a volume"));
    }
    Ok(folder)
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
    let checkout = source.open_dir_nofollow(from_name)?;
    let (volume, _) = crate::windows_rename::directory_identity(&checkout)?;
    if crate::windows_rename::directory_identity(&source)?.0 != volume {
        return Err(io::Error::other("Checkout crosses a volume"));
    }
    drop(checkout);
    crate::windows_rename::rename_noreplace(&source, from_name, &destination, to_name)?;
    // The rename already happened: do not report a failed move after success.
    let _ = sync(&source);
    let _ = sync(&destination);
    Ok(())
}

pub(super) fn remove_checkout(path: &Path) -> io::Result<()> {
    let parent = storage_parent(path, false)?;
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("Missing checkout ID"))?;
    let root = parent.open_dir_nofollow(name)?;
    if crate::windows_rename::directory_identity(&root)?.0
        != crate::windows_rename::directory_identity(&parent)?.0
    {
        return Err(io::Error::other("Checkout crosses a volume"));
    }
    drop(root);
    crate::windows_rename::remove_checkout_tree(&parent, name)?;
    let _ = sync(&parent);
    Ok(())
}

pub(super) async fn disk_bytes(path: &Path) -> Option<u64> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || {
        let root = crate::guarded_dir::open_absolute(&path).ok()?;
        let volume = crate::windows_rename::directory_identity(&root).ok()?.0;
        let mut stack = vec![root];
        let mut count = 0usize;
        let mut bytes = 0u64;
        while let Some(dir) = stack.pop() {
            for entry in dir.entries().ok()? {
                let entry = entry.ok()?;
                count += 1;
                if count > 100_000 {
                    return None;
                }
                let kind = entry.file_type().ok()?;
                if kind.is_dir() {
                    let child = dir.open_dir_nofollow(entry.file_name()).ok()?;
                    if crate::windows_rename::directory_identity(&child).ok()?.0 != volume {
                        return None;
                    }
                    stack.push(child);
                } else if kind.is_file() {
                    let file = crate::guarded_dir::open_regular(
                        &dir,
                        Path::new(&entry.file_name()),
                        u64::MAX,
                        false,
                    )
                    .ok()?;
                    bytes = bytes.checked_add(file.metadata().ok()?.len())?;
                }
            }
        }
        Some(bytes)
    })
    .await
    .ok()
    .flatten()
}

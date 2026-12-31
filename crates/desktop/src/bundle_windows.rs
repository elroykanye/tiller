//! Windows permissions for the private Pi bundle cache and staging directory.
use std::{io, os::windows::io::OwnedHandle, path::Path};
use tiller_native_sessions::windows_private_dir;

pub(super) fn create_cache(path: &Path) -> io::Result<Vec<OwnedHandle>> {
    windows_private_dir::ensure_tree(&std::path::absolute(path)?)
}

pub(super) fn create_stage(path: &Path) -> io::Result<OwnedHandle> {
    windows_private_dir::create_new(&std::path::absolute(path)?)
}

pub(super) fn verify_root(path: &Path) -> io::Result<OwnedHandle> {
    windows_private_dir::open_existing(&std::path::absolute(path)?)
}

pub(super) fn remove_stale_stage(path: &Path) -> io::Result<()> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
        Ok(_) => {
            let guard = verify_root(path)?;
            drop(guard);
            std::fs::remove_dir_all(path)
        }
    }
}

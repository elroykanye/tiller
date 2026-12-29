//! Unix permissions for the private Pi bundle cache and staging directory.
use std::{fs, io, os::unix::fs::DirBuilderExt, path::Path};

pub(super) fn create_cache(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

pub(super) fn verify_root(_path: &Path) -> io::Result<()> {
    Ok(())
}

pub(super) fn remove_stale_stage(path: &Path) -> io::Result<()> {
    if path.is_dir() {
        fs::remove_dir_all(path)?;
    }
    Ok(())
}

pub(super) fn create_stage(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}

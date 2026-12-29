//! Unix permissions for the private Pi bundle cache and staging directory.
use std::{fs, io, os::unix::fs::DirBuilderExt, path::Path};

pub(super) fn create_cache(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

pub(super) fn create_stage(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}

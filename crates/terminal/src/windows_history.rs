//! Private history handles for the Windows terminal adapter.
use std::{fs::File, io, os::windows::io::OwnedHandle, path::Path};

pub(crate) struct HistoryGuard {
    _directories: Vec<OwnedHandle>,
    _file: File,
}

pub(crate) fn prepare(directory: &Path, history: &Path) -> io::Result<HistoryGuard> {
    if history.parent() != Some(directory) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid terminal history path.",
        ));
    }
    let directories = tiller_native_sessions::windows_private_dir::ensure_tree(directory)?;
    let file = tiller_native_sessions::open_private_append_no_follow(history)?;
    Ok(HistoryGuard {
        _directories: directories,
        _file: file,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_remains_private_and_rejects_hard_links() {
        let temp = tempfile::tempdir().unwrap();
        let profile = temp.path().join("profile");
        let _profile = tiller_native_sessions::windows_private_dir::ensure_tree(&profile).unwrap();
        let directory = profile.join("history");
        let path = directory.join("session.history");
        let guard = prepare(&directory, &path).unwrap();
        std::fs::hard_link(&path, directory.join("alias")).unwrap();
        assert!(prepare(&directory, &path).is_err());
        drop(guard);
    }
}

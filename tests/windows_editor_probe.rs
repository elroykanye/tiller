mod guarded_dir;
mod project_path;
mod project {
    pub(super) use crate::project_path::safe_name;
    use std::path::Path;
    const EDITOR_LIMIT: u64 = 128_000;
    const EDITOR_LIMIT_NOTICE: &str = "Choose a UTF-8 text file under 128 KB.";
    #[derive(Debug)]
    pub enum EditorError {
        Conflict,
        Unavailable(&'static str),
    }
    pub struct EditorFile {
        pub text: String,
        pub version: String,
        pub line_ending: &'static str,
    }
    fn image_mime(_: &str) -> Option<&'static str> {
        None
    }
    fn editor_line_ending(text: &str) -> Result<&'static str, EditorError> {
        if !text.contains('\r') {
            return Ok("\n");
        }
        if text.replace("\r\n", "").contains(['\r', '\n']) {
            return Err(EditorError::Unavailable("mixed"));
        }
        Ok("\r\n")
    }
    #[path = "editor.rs"]
    mod editor;
    pub(super) use editor::{editor_file, save_editor_file};
    pub(super) fn root(path: &Path) -> &Path {
        path
    }
}

#[test]
fn editor_saves_and_rejects_stale_or_linked_files() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().canonicalize().unwrap();
    let file = path.join("document.txt");
    std::fs::write(&file, b"first\r\n").unwrap();
    let initial = project::editor_file(project::root(&path), "document.txt").unwrap();
    assert_eq!(initial.text, "first\r\n");
    let saved =
        project::save_editor_file(&path, "document.txt", &initial.version, "second\r\n").unwrap();
    assert_eq!(saved.line_ending, "\r\n");
    assert_eq!(std::fs::read(&file).unwrap(), b"second\r\n");
    assert!(matches!(
        project::save_editor_file(&path, "document.txt", &initial.version, "stale\r\n"),
        Err(project::EditorError::Conflict)
    ));
    std::fs::hard_link(&file, path.join("alias.txt")).unwrap();
    assert!(project::editor_file(&path, "document.txt").is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"second\r\n");
}

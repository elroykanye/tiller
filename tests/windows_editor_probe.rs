mod checkouts_windows;
mod file_watch;
mod guarded_dir;
mod project_path;
mod windows_project_roots;
mod windows_rename;
use std::path::PathBuf;

#[tokio::test]
async fn windows_checkout_preserve_and_cleanup_do_not_follow_links() {
    let root = tempfile::tempdir().unwrap();
    let runtime = root.path().canonicalize().unwrap().join("runtime");
    let live = runtime.join("runs/run-1");
    let saved = runtime.join("preserved-runs/run-1");
    let cleanup = runtime.join("checkout-cleanup/run-1");
    let outside = root.path().join("outside");
    std::fs::create_dir_all(&live).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(live.join("work.txt"), b"work").unwrap();
    std::fs::write(outside.join("keep.txt"), b"keep").unwrap();
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(live.join("external"))
            .arg(&outside)
            .status()
            .unwrap()
            .success()
    );
    checkouts_windows::move_checkout(&live, &saved).unwrap();
    assert!(!live.exists());
    assert_eq!(std::fs::read(saved.join("work.txt")).unwrap(), b"work");
    assert_eq!(checkouts_windows::disk_bytes(&saved).await, Some(4));
    std::fs::create_dir_all(&live).unwrap();
    std::fs::write(live.join("keep.txt"), b"original").unwrap();
    assert!(checkouts_windows::move_checkout(&saved, &live).is_err());
    assert_eq!(std::fs::read(live.join("keep.txt")).unwrap(), b"original");
    checkouts_windows::move_checkout(&saved, &cleanup).unwrap();
    checkouts_windows::remove_checkout(&cleanup).unwrap();
    assert!(!cleanup.exists());
    assert_eq!(std::fs::read(outside.join("keep.txt")).unwrap(), b"keep");
}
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
    #[derive(Debug)]
    pub struct TreeEntry {
        pub path: String,
        pub kind: &'static str,
    }
    fn ignored_folders<'a>(
        _: &Path,
        _: impl Iterator<Item = &'a str>,
    ) -> std::collections::HashSet<String> {
        Default::default()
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
    #[path = "tree.rs"]
    mod tree_windows;
    pub(super) use tree_windows::{tree, tree_create, tree_delete, tree_rename};
    pub(super) fn root(path: &Path) -> &Path {
        path
    }
}

#[test]
fn windows_folder_grants_reject_private_paths_and_links() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path().canonicalize().unwrap();
    let project = base.join("Project");
    let runtime = base.join("Runtime");
    let private = base.join("Private");
    std::fs::create_dir_all(project.join("src")).unwrap();
    std::fs::create_dir_all(&runtime).unwrap();
    std::fs::create_dir_all(&private).unwrap();
    std::fs::write(project.join("src/file.txt"), b"ok").unwrap();
    let restricted = vec![private.clone()];
    assert!(windows_project_roots::allowed(
        &project,
        &runtime,
        Some(&base),
        &restricted
    ));
    assert!(!windows_project_roots::allowed(
        &base,
        &runtime,
        Some(&base),
        &restricted
    ));
    assert!(!windows_project_roots::allowed(
        &private,
        &runtime,
        Some(&base),
        &restricted
    ));
    assert!(!windows_project_roots::allowed(
        &base.join(".ssh"),
        &runtime,
        Some(&base),
        &restricted
    ));
    let upper = PathBuf::from(project.to_string_lossy().to_uppercase());
    assert_eq!(
        windows_project_roots::relative(&project, &upper),
        Some(PathBuf::new())
    );
    assert!(!windows_project_roots::disjoint(&project, &upper));
    let dir = windows_project_roots::open_folder(&project).unwrap();
    windows_rename::sync_directory(&dir).unwrap();
    let id = windows_project_roots::identity(&dir).unwrap();
    assert!(!id.0.is_empty() && !id.1.is_empty());
    assert!(windows_project_roots::beneath(
        &dir,
        std::path::Path::new("src/file.txt")
    ));
    assert!(windows_project_roots::beneath(
        &dir,
        std::path::Path::new("src/new.txt")
    ));
    assert!(!windows_project_roots::beneath(
        &dir,
        std::path::Path::new("../Private")
    ));
    let junction = project.join("outside");
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&private)
            .status()
            .unwrap()
            .success()
    );
    assert!(!windows_project_roots::beneath(
        &dir,
        std::path::Path::new("outside/secret")
    ));
    drop(dir);
    std::fs::rename(&project, base.join("OldProject")).unwrap();
    std::fs::create_dir(&project).unwrap();
    let replacement = windows_project_roots::open_folder(&project).unwrap();
    assert_ne!(id, windows_project_roots::identity(&replacement).unwrap());
}

#[test]
fn tree_ignores_secrets_and_junctions() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let path = root.path().canonicalize().unwrap();
    std::fs::create_dir(path.join("src")).unwrap();
    std::fs::write(path.join("src/main.txt"), b"ok").unwrap();
    std::fs::write(path.join(".env"), b"private").unwrap();
    let status = std::process::Command::new("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(path.join("outside"))
        .arg(outside.path())
        .status()
        .unwrap();
    assert!(status.success());
    let entries = project::tree(&path, "").unwrap();
    assert!(
        entries
            .iter()
            .any(|entry| entry.path == "src" && entry.kind == "directory")
    );
    assert!(
        !entries
            .iter()
            .any(|entry| entry.path == "outside" || entry.path == ".env")
    );
    let children = project::tree(&path, "src").unwrap();
    assert!(
        children
            .iter()
            .any(|entry| entry.path == "src\\main.txt" && entry.kind == "file")
    );
    assert!(project::tree(&path, "outside").is_err());
    std::fs::write(outside.path().join("keep.txt"), b"keep").unwrap();
    assert!(project::tree_delete(&path, "outside").is_err());
    assert!(project::tree_rename(&path, "outside", "renamed-link").is_err());
    assert_eq!(
        std::fs::read(outside.path().join("keep.txt")).unwrap(),
        b"keep"
    );
    std::fs::create_dir(path.join("nested")).unwrap();
    let nested_link = path.join("nested/link");
    let status = std::process::Command::new("cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&nested_link)
        .arg(outside.path())
        .status()
        .unwrap();
    assert!(status.success());
    assert!(project::tree_delete(&path, "nested").is_err());
    assert_eq!(
        std::fs::read(outside.path().join("keep.txt")).unwrap(),
        b"keep"
    );
}

#[test]
fn tree_creation_stays_inside_the_selected_project() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().canonicalize().unwrap();
    project::tree_create(&path, "folder", true).unwrap();
    project::tree_create(&path, "folder/new.txt", false).unwrap();
    assert!(path.join("folder/new.txt").is_file());
    assert!(project::tree_create(&path, "folder/new.txt", false).is_err());
    assert!(project::tree_create(&path, "../outside", false).is_err());
    std::fs::write(path.join("folder/occupied.txt"), b"existing").unwrap();
    assert!(project::tree_rename(&path, "folder/new.txt", "folder/occupied.txt").is_err());
    assert_eq!(
        std::fs::read(path.join("folder/occupied.txt")).unwrap(),
        b"existing"
    );
    assert!(path.join("folder/new.txt").is_file());
    project::tree_rename(&path, "folder/new.txt", "folder/renamed.txt").unwrap();
    assert!(path.join("folder/renamed.txt").is_file());
    project::tree_create(&path, "other", true).unwrap();
    project::tree_rename(&path, "folder/renamed.txt", "other/moved.txt").unwrap();
    assert!(!path.join("folder/renamed.txt").exists());
    assert!(path.join("other/moved.txt").is_file());
    project::tree_delete(&path, "other").unwrap();
    assert!(!path.join("other").exists());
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

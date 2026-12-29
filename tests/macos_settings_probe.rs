use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path as FsPath};
use uuid::Uuid;

mod platform;

#[test]
fn settings_edits_preserve_versions_and_reject_aliases() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    assert!(platform::open_folder(&project, false).unwrap().is_none());
    let dir = platform::open_folder(&project, true).unwrap().unwrap();
    let (_, version, mode) = platform::read_file(Some(&dir)).unwrap();
    assert_eq!(version, "absent");
    platform::lock(&dir).unwrap();
    assert!(platform::lock(&dir).is_err());
    platform::write_file(
        &dir,
        &json!({"compaction":{"enabled":true}}),
        &version,
        mode,
    )
    .unwrap();
    platform::unlock(&dir).unwrap();
    let (value, version, mode) = platform::read_file(Some(&dir)).unwrap();
    assert_eq!(value["compaction"]["enabled"], true);
    assert!(platform::write_file(&dir, &json!({}), "absent", mode).is_err());
    platform::write_file(&dir, &json!({"retry":{"enabled":true}}), &version, mode).unwrap();
    let path = project.join(".pi/settings.json");
    let outside = project.join("outside.json");
    fs::rename(&path, &outside).unwrap();
    std::os::unix::fs::symlink(&outside, &path).unwrap();
    assert!(platform::read_file(Some(&dir)).is_err());
    fs::remove_file(&path).unwrap();
    fs::hard_link(&outside, &path).unwrap();
    assert!(platform::read_file(Some(&dir)).is_err());
    assert_eq!(
        fs::read_to_string(&outside).unwrap().contains("retry"),
        true
    );
}

#[test]
fn settings_directory_cannot_redirect_outside_the_project() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), project.join(".pi")).unwrap();
    assert!(platform::open_folder(&project, true).is_err());
    assert!(!outside.path().join("settings.json").exists());
}

#[test]
fn read_only_settings_are_not_replaced() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let dir = platform::open_folder(&project, true).unwrap().unwrap();
    let path = project.join(".pi/settings.json");
    fs::write(&path, b"{\"compaction\":{\"enabled\":true}}\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
    let (_, version, mode) = platform::read_file(Some(&dir)).unwrap();
    assert!(platform::write_file(&dir, &json!({}), &version, mode).is_err());
    assert!(fs::read_to_string(&path).unwrap().contains("compaction"));
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o400
    );
}

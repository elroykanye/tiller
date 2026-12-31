use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path as FsPath, PathBuf},
};
use uuid::Uuid;

mod platform;

#[test]
fn settings_are_versioned_and_linked_files_are_rejected() {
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
    fs::hard_link(&outside, &path).unwrap();
    assert!(platform::read_file(Some(&dir)).is_err());
    assert!(fs::read_to_string(&outside).unwrap().contains("retry"));
}

#[test]
fn read_only_settings_are_not_replaced() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let dir = platform::open_folder(&project, true).unwrap().unwrap();
    let path = project.join(".pi/settings.json");
    fs::write(&path, b"{\"compaction\":{\"enabled\":true}}\n").unwrap();
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions).unwrap();
    let (_, version, mode) = platform::read_file(Some(&dir)).unwrap();
    assert!(platform::write_file(&dir, &json!({}), &version, mode).is_err());
    assert!(fs::read_to_string(&path).unwrap().contains("compaction"));
    let mut permissions = fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(false);
    fs::set_permissions(path, permissions).unwrap();
}

#[test]
fn custom_file_permissions_are_not_silently_replaced() {
    let root = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let dir = platform::open_folder(&project, true).unwrap().unwrap();
    let path = project.join(".pi/settings.json");
    fs::write(&path, b"{\"compaction\":{\"enabled\":true}}\n").unwrap();
    let output = std::process::Command::new("icacls.exe")
        .arg(&path)
        .arg("/inheritance:d")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "Could not configure ACL fixture: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let (_, version, mode) = platform::read_file(Some(&dir)).unwrap();
    assert!(platform::write_file(&dir, &json!({}), &version, mode).is_err());
    assert!(fs::read_to_string(&path).unwrap().contains("compaction"));
}

#[test]
fn settings_directory_does_not_follow_a_link() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    match std::os::windows::fs::symlink_dir(outside.path(), project.join(".pi")) {
        Ok(()) => {
            assert!(platform::open_folder(&project, true).is_err());
            assert!(!outside.path().join("settings.json").exists());
        }
        Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
            let shell = std::env::var_os("COMSPEC").expect("Windows command interpreter");
            let output = std::process::Command::new(shell)
                .args(["/D", "/C", "mklink", "/J"])
                .arg(project.join(".pi"))
                .arg(outside.path())
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "Could not create junction fixture: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(platform::open_folder(&project, true).is_err());
            assert!(!outside.path().join("settings.json").exists());
        }
        Err(error) => panic!("Could not create link fixture: {error}"),
    }
}

#[test]
fn settings_directory_does_not_follow_a_junction() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let project = root.path().canonicalize().unwrap();
    let shell = std::env::var_os("COMSPEC").expect("Windows command interpreter");
    let output = std::process::Command::new(shell)
        .args(["/D", "/C", "mklink", "/J"])
        .arg(project.join(".pi"))
        .arg(outside.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "Could not create junction fixture: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(platform::open_folder(&project, true).is_err());
    assert!(!outside.path().join("settings.json").exists());
}

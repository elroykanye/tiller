//! Hosted feasibility check only; this is not yet a Tiller runtime dependency.
use private_fs::PrivateDir;
use std::{
    io::{Read, Write},
    process::Command,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("profile");
    let dir = PrivateDir::ensure(&root)?;
    let mut file = dir.create("token")?;
    file.write_all(b"private")?;
    file.sync_all()?;
    drop(file);
    let mut contents = Vec::new();
    dir.open_file("token")?.read_to_end(&mut contents)?;
    assert_eq!(contents, b"private");
    dir.write_atomic_durable("state.json", b"durable")?;
    dir.sync_all()?;
    // Pi, npm and other existing components also create files themselves.
    // Check whether the directory keeps those files private without silently
    // assuming a protected parent implies private children on Windows.
    std::fs::write(root.join("native-child"), b"created by another component")?;
    if let Err(error) = dir.open_file("native-child") {
        let _ = Command::new("icacls")
            .arg(root.join("native-child"))
            .status();
        panic!("ordinary child creation did not meet the private-directory contract: {error}");
    }
    assert!(
        dir.create("token").is_err(),
        "exclusive creation must not replace a file"
    );
    let outside = temp.path().join("outside");
    std::fs::create_dir(&outside)?;
    let link = root.join("junction");
    let created = Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .status()?;
    assert!(created.success(), "junction fixture could not be created");
    assert!(dir.open_dir("junction").is_err(), "junction was accepted");
    std::fs::remove_dir(&link)?;
    let public = temp.path().join("public");
    std::fs::create_dir(&public)?;
    let granted = Command::new("icacls")
        .arg(&public)
        .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
        .status()?;
    assert!(granted.success(), "public ACL fixture could not be created");
    assert!(
        PrivateDir::open(&public).is_err(),
        "public directory was accepted"
    );
    drop(dir);
    println!("Private creation, durable publication, and unsafe directory rejection passed");
    Ok(())
}

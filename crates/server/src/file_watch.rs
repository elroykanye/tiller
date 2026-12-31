//! Trusted single-file observer for portable desktop background tasks.
use std::{
    ffi::OsString,
    io::{self, Write},
    path::{Component, Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

pub(crate) fn valid_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.chars().any(char::is_control)
        && crate::project_path::safe_name(Path::new(path))
        && Path::new(path).components().all(|part| match part {
            Component::Normal(name) => {
                let name = name.to_string_lossy().to_lowercase();
                !name.starts_with('.') && !name.contains("secret") && !name.contains("credential")
            }
            _ => false,
        })
}

#[cfg(windows)]
fn inspect(root: &Path, relative: &Path) -> io::Result<SystemTime> {
    let directory = crate::guarded_dir::open_absolute(root)?;
    let file = crate::guarded_dir::open_regular(&directory, relative, u64::MAX, true)?;
    file.metadata()?.modified()
}

#[cfg(target_os = "macos")]
fn inspect(root: &Path, relative: &Path) -> io::Result<SystemTime> {
    use std::os::unix::fs::MetadataExt;
    let directory = crate::macos_project_paths::open_root(root)?;
    let file = std::fs::File::from(crate::macos_project_paths::open_beneath(
        &directory,
        relative,
        rustix::fs::OFlags::RDONLY | rustix::fs::OFlags::NONBLOCK,
        true,
    )?);
    let info = file.metadata()?;
    if !info.is_file() || info.nlink() != 1 {
        return Err(io::Error::other(
            "The watched item is not a regular single-link file",
        ));
    }
    info.modified()
}

/// Run only the fixed observer; the caller supplies no executable or code.
pub fn run(args: &[OsString]) -> io::Result<i32> {
    if args.len() != 4 {
        return Err(io::Error::other("Invalid file-watch request"));
    }
    let root = PathBuf::from(&args[0]);
    let path = args[1]
        .to_str()
        .filter(|path| valid_path(path))
        .ok_or_else(|| io::Error::other("Invalid watched path"))?;
    let parse = |index: usize| {
        args[index]
            .to_str()
            .and_then(|value| value.parse::<u32>().ok())
    };
    let interval = parse(2)
        .filter(|value| (1..=300).contains(value))
        .ok_or_else(|| io::Error::other("Invalid watch interval"))?;
    let timeout = parse(3)
        .filter(|value| (1..=86400).contains(value))
        .ok_or_else(|| io::Error::other("Invalid watch timeout"))?;
    if !root.is_absolute() {
        return Err(io::Error::other("Invalid project folder"));
    }
    println!("Watching {path}");
    io::stdout().flush()?;
    let deadline = Instant::now() + Duration::from_secs(u64::from(timeout));
    loop {
        match inspect(&root, Path::new(path)) {
            Ok(modified) => {
                let modified: chrono::DateTime<chrono::Utc> = modified.into();
                println!("Source modification time: {}", modified.to_rfc3339());
                let observed: chrono::DateTime<chrono::Utc> = SystemTime::now().into();
                println!("Observed at: {}", observed.to_rfc3339());
                return Ok(0);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error),
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(124);
        }
        std::thread::sleep(remaining.min(Duration::from_secs(u64::from(interval))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn observes_regular_file_and_rejects_linked_or_private_paths() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join("src/file.txt"), b"inside").unwrap();
        fs::write(outside.path().join("file.txt"), b"outside").unwrap();
        assert!(valid_path("src/file.txt"));
        for forbidden in [
            "../file.txt",
            ".env",
            "src/private.key",
            "src/credentials.json",
        ] {
            assert!(!valid_path(forbidden), "{forbidden}");
        }
        assert_eq!(
            run(&[
                root.clone().into_os_string(),
                "src/file.txt".into(),
                "1".into(),
                "1".into()
            ])
            .unwrap(),
            0
        );
        fs::hard_link(root.join("src/file.txt"), root.join("src/alias.txt")).unwrap();
        assert!(inspect(&root, Path::new("src/file.txt")).is_err());
        #[cfg(target_os = "macos")]
        std::os::unix::fs::symlink(outside.path(), root.join("link")).unwrap();
        #[cfg(windows)]
        assert!(
            std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(root.join("link"))
                .arg(outside.path())
                .status()
                .unwrap()
                .success()
        );
        assert!(inspect(&root, Path::new("link/file.txt")).is_err());
    }
}

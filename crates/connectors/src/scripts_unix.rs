//! Unix executable identity and content checks for script approvals.
use super::*;
use std::os::unix::fs::MetadataExt;

pub(super) fn split(command: &str) -> Result<Vec<String>, String> {
    shell_words::split(command).map_err(|_| "The script command has invalid quoting.".into())
}

pub(super) fn fingerprint(path: &Path) -> Result<(u64, u64, String), String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "The script executable is unavailable.")?;
    if !meta.is_file()
        || meta.nlink() != 1
        || meta.mode() & 0o111 == 0
        || meta.len() > 64 * 1024 * 1024
        || path.canonicalize().ok().as_deref() != Some(path)
    {
        return Err("Choose a real, executable script file under 64 MiB.".into());
    }
    let mut file = fs::File::open(path).map_err(|_| "Could not read the script executable.")?;
    let opened = file
        .metadata()
        .map_err(|_| "Could not inspect the script executable.")?;
    if opened.dev() != meta.dev() || opened.ino() != meta.ino() {
        return Err("The script executable changed.".into());
    }
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    let mut total = 0u64;
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Could not read the script executable.")?;
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > 64 * 1024 * 1024 {
            return Err("The script executable is too large.".into());
        }
        hash.update(&buffer[..count]);
    }
    let after = file
        .metadata()
        .map_err(|_| "Could not inspect the script executable.")?;
    if after.dev() != opened.dev()
        || after.ino() != opened.ino()
        || after.len() != opened.len()
        || after.mtime() != opened.mtime()
        || after.mtime_nsec() != opened.mtime_nsec()
    {
        return Err("The script executable changed while it was checked.".into());
    }
    Ok((meta.dev(), meta.ino(), format!("{:x}", hash.finalize())))
}

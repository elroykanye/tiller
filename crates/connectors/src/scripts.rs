//! Reusable catalog and immutable execution fingerprints for user-owned scripts.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Script {
    pub name: String,
    pub command: String,
    pub keys: Vec<String>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub name: String,
    pub command: String,
    pub keys: Vec<String>,
    pub executable: String,
    pub device: u64,
    pub inode: u64,
    pub sha256: String,
}

fn key_name(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty()
        && b.len() <= 64
        && (b[0].is_ascii_uppercase() || b[0] == b'_')
        && b.iter()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == b'_')
        && !matches!(
            name,
            "PATH"
                | "HOME"
                | "SHELL"
                | "ENV"
                | "BASH_ENV"
                | "SHELLOPTS"
                | "NODE_OPTIONS"
                | "PYTHONPATH"
                | "PYTHONHOME"
                | "RUSTUP_HOME"
                | "CARGO_HOME"
        )
        && !name.starts_with("LD_")
        && !name.starts_with("DYLD_")
        && !name.starts_with("GIT_")
}
fn protected_path(value: &str) -> bool {
    Path::new(value).components().any(|part| {
        if let Component::Normal(name) = part {
            let name = name.to_string_lossy().to_ascii_lowercase();
            matches!(
                name.as_str(),
                ".secrets"
                    | ".elivo-secrets"
                    | ".ssh"
                    | ".gnupg"
                    | ".aws"
                    | "auth.json"
                    | "credentials.json"
                    | ".netrc"
                    | ".npmrc"
            ) || name == ".env"
                || name.starts_with(".env.")
        } else {
            false
        }
    })
}
impl Script {
    pub fn arguments(&self) -> Result<Vec<String>, String> {
        if self.name.is_empty()
            || self.name.len() > 48
            || !self
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            || self.command.len() > 4096
            || tiller_channel::private(&self.command)
            || self.keys.len() > 32
            || self.keys.iter().any(|key| !key_name(key))
            || self
                .keys
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len()
                != self.keys.len()
        {
            return Err(
                "Use a valid script name, credential-free command and distinct key names.".into(),
            );
        }
        let args = shell_words::split(&self.command)
            .map_err(|_| "The script command has invalid quoting.")?;
        if args.is_empty()
            || args.len() > 64
            || !Path::new(&args[0]).is_absolute()
            || args
                .iter()
                .any(|arg| arg.contains('\0') || protected_path(arg))
        {
            return Err(
                "Use an absolute script executable and arguments outside protected paths.".into(),
            );
        }
        Ok(args)
    }
    pub fn pin(&self) -> Result<Pin, String> {
        let args = self.arguments()?;
        let path = Path::new(&args[0]);
        let meta =
            fs::symlink_metadata(path).map_err(|_| "The script executable is unavailable.")?;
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
        Ok(Pin {
            name: self.name.clone(),
            command: self.command.clone(),
            keys: self.keys.clone(),
            executable: args[0].clone(),
            device: meta.dev(),
            inode: meta.ino(),
            sha256: format!("{:x}", hash.finalize()),
        })
    }
}

pub struct Catalog {
    root: PathBuf,
}
impl Catalog {
    pub fn at(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }
    pub fn list(&self) -> io::Result<Vec<Script>> {
        let path = self.root.join("scripts.json");
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.nlink() == 1 && meta.len() <= 1024 * 1024 => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Ok(_) => return Err(io::Error::other("The script catalog is invalid.")),
            Err(e) => return Err(e),
        }
        let scripts: Vec<Script> = serde_json::from_slice(&fs::read(path)?)?;
        if scripts.len() > 128
            || scripts.iter().any(|script| script.arguments().is_err())
            || scripts
                .iter()
                .map(|script| &script.name)
                .collect::<std::collections::HashSet<_>>()
                .len()
                != scripts.len()
        {
            return Err(io::Error::other("The script catalog is invalid."));
        }
        Ok(scripts)
    }
    fn update(&self, change: impl FnOnce(&mut Vec<Script>) -> io::Result<()>) -> io::Result<()> {
        fs::create_dir_all(&self.root)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.root.join("scripts.lock"))?;
        lock.lock()?;
        let mut scripts = self.list()?;
        change(&mut scripts)?;
        scripts.sort_by(|a, b| a.name.cmp(&b.name));
        super::atomic_json(&self.root.join("scripts.json"), &scripts)
    }
    pub fn save(&self, script: Script) -> io::Result<()> {
        script.arguments().map_err(io::Error::other)?;
        self.update(|scripts| {
            if let Some(existing) = scripts.iter_mut().find(|entry| entry.name == script.name) {
                *existing = script;
            } else {
                if scripts.len() >= 128 {
                    return Err(io::Error::other("At most 128 scripts are supported."));
                }
                scripts.push(script);
            }
            Ok(())
        })
    }
    pub fn delete(&self, name: &str) -> io::Result<bool> {
        let mut removed = false;
        self.update(|scripts| {
            let before = scripts.len();
            scripts.retain(|s| s.name != name);
            removed = scripts.len() != before;
            Ok(())
        })?;
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn catalog_pins_script_content_and_never_accepts_secret_commands() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("script");
        fs::write(&file, "#!/bin/sh\nprintf fixture\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "fixture".into(),
            command: format!("{} 'one argument'", file.display()),
            keys: vec!["JIRA_TOKEN".into()],
        };
        let catalog = Catalog::at(root.path().join("catalog"));
        catalog.save(script.clone()).unwrap();
        assert_eq!(
            catalog.list().unwrap().as_slice(),
            std::slice::from_ref(&script)
        );
        assert_eq!(script.arguments().unwrap()[1], "one argument");
        let before = script.pin().unwrap();
        fs::write(&file, "#!/bin/sh\nprintf changed\n").unwrap();
        assert_ne!(before.sha256, script.pin().unwrap().sha256);
        let mut bad = script.clone();
        bad.keys = vec!["PATH".into()];
        assert!(catalog.save(bad).is_err());
        let mut bad = script.clone();
        bad.command = format!(
            "{} {}",
            file.display(),
            ["sk", "-", "xxxxxxxxxxxxxxxxxxxx"].concat()
        );
        assert!(catalog.save(bad).is_err());
        assert!(catalog.delete("fixture").unwrap());
        assert!(catalog.list().unwrap().is_empty());
    }
}

/// Result of a bounded, explicitly approved script invocation. Output is redacted.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Execution {
    pub exit_code: Option<i32>,
    pub elapsed_ms: u128,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
}

async fn capture(mut input: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<(Vec<u8>, bool)> {
    use tokio::io::AsyncReadExt;
    let mut output = Vec::new();
    let mut buf = [0u8; 8192];
    let mut truncated = false;
    loop {
        let n = input.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        let remaining = 65536usize.saturating_sub(output.len());
        output.extend_from_slice(&buf[..n.min(remaining)]);
        truncated |= n > remaining;
    }
    Ok((output, truncated))
}

fn safe_output(captured: (Vec<u8>, bool), values: &[(String, String)]) -> String {
    if captured.1 {
        return "[output truncated and hidden]".into();
    }
    let mut output = String::from_utf8_lossy(&captured.0).into_owned();
    let mut secrets: Vec<&str> = values.iter().map(|(_, value)| value.as_str()).collect();
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    for secret in secrets {
        output = output.replace(secret, "[redacted]");
    }
    if tiller_channel::private(&output) {
        "[protected output hidden]".into()
    } else {
        output
    }
}

/// Execute the exact pinned script with only its declared secrets and a bounded runtime.
/// The host must authorize the precise invocation before calling this function.
pub async fn execute(
    script: &Script,
    pin: &Pin,
    extra: &[String],
    values: &[(String, String)],
    cwd: &Path,
    timeout: std::time::Duration,
) -> Result<Execution, String> {
    use std::process::Stdio;
    if script.pin()? != *pin {
        return Err("The approved script changed; approve it again.".into());
    }
    if extra.len() > 32
        || extra.iter().any(|arg| {
            arg.len() > 2048
                || arg.contains('\0')
                || protected_path(arg)
                || tiller_channel::private(arg)
        })
    {
        return Err("Invalid script arguments.".into());
    }
    let expected: std::collections::HashSet<_> = script.keys.iter().map(String::as_str).collect();
    let actual: std::collections::HashSet<_> =
        values.iter().map(|(name, _)| name.as_str()).collect();
    if expected != actual
        || actual.len() != values.len()
        || values.iter().any(|(_, value)| {
            value.is_empty()
                || value.len() > 16384
                || value.contains('\0')
                || extra.iter().any(|arg| arg.contains(value))
        })
    {
        return Err("The script's declared keys are unavailable or invalid.".into());
    }
    let cwd = cwd
        .canonicalize()
        .map_err(|_| "The project folder is unavailable.")?;
    if !cwd.is_dir() {
        return Err("The project folder is unavailable.".into());
    }
    let args = script.arguments()?;
    let mut command = tokio::process::Command::new(&pin.executable);
    command
        .args(&args[1..])
        .args(extra)
        .current_dir(cwd)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", "/nonexistent")
        .env("LANG", "C.UTF-8");
    for (name, value) in values {
        command.env(name, value);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0);
    let started = std::time::Instant::now();
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the approved script.")?;
    let pid = child.id().ok_or("Could not identify the script process.")? as i32;
    let stdout = tokio::spawn(capture(
        child
            .stdout
            .take()
            .ok_or("Could not capture script output.")?,
    ));
    let stderr = tokio::spawn(capture(
        child
            .stderr
            .take()
            .ok_or("Could not capture script output.")?,
    ));
    let (status, timed_out) = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => (Some(status), false),
        Ok(Err(_)) => (None, false),
        Err(_) => (None, true),
    };
    // Only this invocation's freshly-created process group is targeted.
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    if status.is_none() {
        let _ = child.wait().await;
    }
    let stdout = stdout
        .await
        .map_err(|_| "Could not capture script output.")?
        .map_err(|_| "Could not capture script output.")?;
    let stderr = stderr
        .await
        .map_err(|_| "Could not capture script output.")?
        .map_err(|_| "Could not capture script output.")?;
    Ok(Execution {
        exit_code: status.and_then(|s| s.code()),
        elapsed_ms: started.elapsed().as_millis(),
        stdout: safe_output(stdout, values),
        stderr: safe_output(stderr, values),
        timed_out,
    })
}

#[cfg(test)]
mod execution_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[tokio::test]
    async fn approved_script_redacts_secrets_and_detects_changed_executable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool");
        fs::write(
            &path,
            "#!/bin/sh\nprintf '%s' \"$EXAMPLE_KEY\"\nprintf '%s' \"$EXAMPLE_KEY\" >&2\n",
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "tool".into(),
            command: path.display().to_string(),
            keys: vec!["EXAMPLE_KEY".into()],
        };
        let pin = script.pin().unwrap();
        let keys = vec![("EXAMPLE_KEY".into(), "secret-fixture-value".into())];
        let result = execute(
            &script,
            &pin,
            &[],
            &keys,
            dir.path(),
            std::time::Duration::from_secs(2),
        )
        .await
        .unwrap();
        assert_eq!(result.exit_code, Some(0));
        assert_eq!(result.stdout, "[redacted]");
        assert_eq!(result.stderr, "[redacted]");
        fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        assert!(
            execute(
                &script,
                &pin,
                &[],
                &keys,
                dir.path(),
                std::time::Duration::from_secs(2)
            )
            .await
            .is_err()
        );
    }
    #[tokio::test]
    async fn timeout_stops_script_group() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool");
        fs::write(&path, "#!/bin/sh\nsleep 10 &\nwait\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "tool".into(),
            command: path.display().to_string(),
            keys: vec![],
        };
        let result = execute(
            &script,
            &script.pin().unwrap(),
            &[],
            &[],
            dir.path(),
            std::time::Duration::from_millis(100),
        )
        .await
        .unwrap();
        assert!(result.timed_out);
        assert!(result.elapsed_ms < 3000);
    }
}

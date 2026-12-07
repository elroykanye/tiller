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
        assert_eq!(catalog.list().unwrap(), [script.clone()]);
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

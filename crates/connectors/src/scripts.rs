//! Reusable catalog and immutable execution fingerprints for user-owned scripts.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
};

#[cfg(unix)]
#[path = "scripts_unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "scripts_windows.rs"]
mod platform;

pub const ATLASSIAN_NAME: &str = "atlassian";
#[cfg(unix)]
const ATLASSIAN_INTERPRETER: &str = "/usr/bin/python3";
const ATLASSIAN_SOURCE: &[u8] = include_bytes!("../assets/atlassian.py");
const ATLASSIAN_KEYS: &[&str] = &["ATLASSIAN_SITE", "ATLASSIAN_EMAIL", "ATLASSIAN_API_TOKEN"];

pub fn reserved_name(name: &str) -> bool {
    name.eq_ignore_ascii_case(ATLASSIAN_NAME)
}

/// The bundled Atlassian integration is listed alongside user scripts but is never stored in the
/// user script catalog. Its code bytes are compiled into this crate and executed from stdin.
pub fn builtin_atlassian() -> Script {
    #[cfg(unix)]
    {
        builtin_with(ATLASSIAN_INTERPRETER)
    }
    #[cfg(windows)]
    {
        let interpreter = std::env::var_os("PATH").and_then(|value| {
            std::env::split_paths(&value)
                .filter(|directory| directory.is_absolute())
                .flat_map(|directory| [directory.join("python3.exe"), directory.join("python.exe")])
                .find(|path| tiller_native_sessions::open_single_link_read(path).is_ok())
        });
        match interpreter.and_then(|path| path.to_str().map(str::to_owned)) {
            Some(path) => builtin_with(&path),
            None => Script {
                name: ATLASSIAN_NAME.into(),
                command: String::new(),
                keys: ATLASSIAN_KEYS.iter().map(|key| (*key).to_owned()).collect(),
                builtin: true,
                unavailable: Some("Needs Python 3 on PATH, which was not found.".into()),
            },
        }
    }
}

/// Without Python the connector is still listed, with the reason it cannot run, and nothing else is affected.
fn builtin_with(interpreter: &str) -> Script {
    let found = fs::canonicalize(interpreter).ok();
    let display = found
        .as_deref()
        .unwrap_or(Path::new(interpreter))
        .display()
        .to_string();
    #[cfg(unix)]
    let executable = shell_words::quote(&display).to_string();
    #[cfg(windows)]
    let executable = format!("\"{display}\"");
    Script {
        name: ATLASSIAN_NAME.into(),
        command: format!("{executable} -I -B -"),
        keys: ATLASSIAN_KEYS.iter().map(|key| (*key).to_owned()).collect(),
        builtin: true,
        unavailable: found
            .is_none()
            .then(|| format!("Needs Python 3 at {interpreter}, which is not installed.")),
    }
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Script {
    pub name: String,
    pub command: String,
    pub keys: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub builtin: bool,
    /// Why a built-in connector cannot run here. Never stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
}
fn is_false(value: &bool) -> bool {
    !value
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_sha256: Option<String>,
    /// The files named in the command, such as the script an interpreter runs, each with its digest.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<(String, String)>,
}

fn key_name(name: &str) -> bool {
    let b = name.as_bytes();
    #[cfg(windows)]
    if matches!(
        name,
        "SYSTEMROOT" | "WINDIR" | "COMSPEC" | "PATHEXT" | "USERPROFILE" | "TEMP" | "TMP"
    ) {
        return false;
    }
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
        if self.builtin != reserved_name(&self.name) {
            return Err("The built-in connector identity is invalid.".into());
        }
        if self.builtin && builtin_atlassian() != *self {
            return Err("The Atlassian connector name is reserved for the built-in script.".into());
        }
        if let Some(reason) = &self.unavailable {
            return Err(reason.clone());
        }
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
        let args = platform::split(&self.command)?;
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
        let (device, inode, digest) = platform::fingerprint(path)?;
        Ok(Pin {
            name: self.name.clone(),
            command: self.command.clone(),
            keys: self.keys.clone(),
            executable: args[0].clone(),
            device,
            inode,
            sha256: digest,
            asset_sha256: reserved_name(&self.name).then(|| sha256(ATLASSIAN_SOURCE)),
            files: if self.builtin {
                Vec::new()
            } else {
                named_files(&args)?
            },
        })
    }
}

/// Fingerprints what the executable is told to run. Approving "python3 /path/tool.py" approves tool.py as it is now.
fn named_files(args: &[String]) -> Result<Vec<(String, String)>, String> {
    let program = Path::new(&args[0])
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    #[cfg(windows)]
    let program_owned = program.to_ascii_lowercase();
    #[cfg(windows)]
    let program = program_owned.strip_suffix(".exe").unwrap_or(&program_owned);
    let interpreter = [
        "python", "node", "bash", "dash", "sh", "zsh", "ruby", "perl", "deno", "bun", "php",
    ]
    .iter()
    .any(|name| {
        program
            .strip_prefix(name)
            .is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_digit() || b == b'.'))
    });
    if interpreter
        && !args[1..]
            .iter()
            .any(|arg| Path::new(arg).is_absolute() && Path::new(arg).is_file())
    {
        return Err("Give the script's full path after the interpreter, so Tiller can check that it has not changed.".into());
    }
    let mut files = Vec::new();
    for arg in args[1..]
        .iter()
        .filter(|arg| Path::new(arg).is_absolute() && Path::new(arg).is_file())
    {
        let file = fs::File::open(arg)
            .map_err(|_| "Could not read a file named in the script command.")?;
        let mut bytes = Vec::new();
        file.take(64 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read a file named in the script command.")?;
        if bytes.len() > 64 * 1024 * 1024 {
            return Err("A file named in the script command is too large.".into());
        }
        files.push((arg.clone(), sha256(&bytes)));
    }
    Ok(files)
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
        let bytes = match tiller_native_sessions::read_single_link_limited(&path, 1024 * 1024) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(io::Error::other("The script catalog is invalid.")),
        };
        let scripts: Vec<Script> = serde_json::from_slice(&bytes)?;
        if scripts.len() > 128
            || scripts.iter().any(|script| script.arguments().is_err())
            || scripts.iter().any(|script| reserved_name(&script.name))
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
    pub fn list_all(&self) -> io::Result<Vec<Script>> {
        let mut scripts = self.list()?;
        scripts.push(builtin_atlassian());
        scripts.sort_by(|a, b| a.name.cmp(&b.name));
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
        if reserved_name(&script.name) {
            return Err(io::Error::other(
                "The Atlassian connector name is reserved for the built-in script.",
            ));
        }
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
        if reserved_name(name) {
            return Err(io::Error::other(
                "The Atlassian connector is built in and cannot be deleted.",
            ));
        }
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

#[cfg(all(test, unix))]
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
            builtin: false,
            unavailable: None,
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

        let reserved = Script {
            name: "AtLaSsIaN".into(),
            command: "/usr/bin/true".into(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        assert!(
            catalog.save(reserved).is_err(),
            "built-in name can be shadowed"
        );
        assert!(catalog.delete("fixture").unwrap());
        assert!(catalog.list().unwrap().is_empty());
    }

    #[test]
    fn a_missing_interpreter_marks_only_the_built_in_connector() {
        let missing = builtin_with("/no/such/python3");
        assert!(missing.unavailable.as_deref().unwrap().contains("Python 3"));
        assert!(missing.arguments().is_err());
        assert!(builtin_atlassian().unavailable.is_none());
        let root = tempfile::tempdir().unwrap();
        assert_eq!(Catalog::at(root.path()).list_all().unwrap().len(), 1);
    }

    #[test]
    fn bundled_atlassian_is_listed_reserved_and_has_its_own_asset_pin() {
        let root = tempfile::tempdir().unwrap();
        let catalog = Catalog::at(root.path().join("catalog"));
        let all = catalog.list_all().unwrap();
        let built_in = all
            .iter()
            .find(|script| script.name == ATLASSIAN_NAME)
            .unwrap();
        assert_eq!(
            built_in.keys,
            ATLASSIAN_KEYS
                .iter()
                .map(|key| (*key).to_owned())
                .collect::<Vec<_>>()
        );
        assert!(built_in.command.contains(" -I -B -"));
        let pin = built_in.pin().unwrap();
        assert_eq!(
            pin.asset_sha256.as_deref(),
            Some(sha256(ATLASSIAN_SOURCE).as_str())
        );
        assert!(catalog.delete("AtLaSsIaN").is_err());
        assert_eq!(catalog.list_all().unwrap().len(), 1);

        let mut tampered = pin;
        tampered.asset_sha256 = Some("0".repeat(64));
        let values = ATLASSIAN_KEYS
            .iter()
            .map(|key| ((*key).to_owned(), "fake fixture secret".to_owned()))
            .collect::<Vec<_>>();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = runtime.block_on(execute(
            built_in,
            &tampered,
            &[],
            &values,
            root.path(),
            std::time::Duration::from_secs(2),
        ));
        assert!(
            result.is_err(),
            "a changed bundled asset pin must be refused"
        );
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

/// A site's plain address is not a secret, and hiding it would break every link a connector returns. An address that
/// carries anything more, such as a webhook's path, is treated as one.
fn plain_address(value: &str) -> bool {
    url::Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && matches!(url.path(), "" | "/" | "/wiki" | "/wiki/")
    })
}

/// Replaces every saved value, as written, with %XX escapes or in Base64, with its key's name. The longest form wins,
/// and a replacement is never searched again. A word still encoded after the last round of decoding is hidden too.
fn redact_keys(text: &str, values: &[(String, String)]) -> String {
    use base64::{
        Engine,
        engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD},
    };
    let mut forms: Vec<(String, &str)> = Vec::new();
    for (name, value) in values
        .iter()
        .filter(|(_, value)| !value.is_empty() && !plain_address(value))
    {
        let encode =
            |text: &str| url::form_urlencoded::byte_serialize(text.as_bytes()).collect::<String>();
        // What a decoded reading leaves of a value with letters outside ASCII.
        let partly = value
            .chars()
            .map(|c| {
                if c.is_ascii() {
                    c.to_string()
                } else {
                    encode(&c.to_string())
                }
            })
            .collect();
        for form in [
            value.clone(),
            encode(value).replace('+', "%20"),
            encode(value),
            partly,
            STANDARD.encode(value),
            STANDARD_NO_PAD.encode(value),
            URL_SAFE.encode(value),
            URL_SAFE_NO_PAD.encode(value),
        ] {
            forms.push((form, name));
        }
    }
    forms.sort_by_key(|(form, _)| std::cmp::Reverse(form.len()));
    let find = |text: &str| {
        let (mut found, mut at) = (Vec::new(), 0);
        while let Some(next) = text[at..].chars().next() {
            let form = forms
                .iter()
                .find(|(form, _)| text[at..].starts_with(form.as_str()));
            if let Some((form, name)) = form {
                found.push((at, at + form.len(), format!("[redacted:{name}]")));
            }
            at += form.map_or(next.len_utf8(), |(form, _)| form.len());
        }
        found
    };
    let mut spans = find(text);
    for (reading, at) in tiller_channel::decoded(text) {
        spans.extend(
            find(&reading)
                .into_iter()
                .map(|(start, end, name)| (at[start], at[end], name)),
        );
    }
    // Still encoded after the last round: it could be any key.
    spans.extend(
        tiller_channel::undecoded(text)
            .into_iter()
            .map(|span| (span.start, span.end, "[redacted]".to_owned())),
    );
    spans.sort_by_key(|(start, end, _)| (*start, std::cmp::Reverse(*end)));
    let (mut output, mut done) = (String::with_capacity(text.len()), 0);
    for (start, end, mark) in spans {
        if end <= done {
            continue;
        }
        if start >= done {
            output.push_str(&text[done..start]);
            output.push_str(&mark);
        }
        done = end;
    }
    output.push_str(&text[done..]);
    output
}

fn safe_output(captured: (Vec<u8>, bool), values: &[(String, String)]) -> String {
    if captured.1 {
        return "[output truncated and hidden]".into();
    }
    let output = redact_keys(&String::from_utf8_lossy(&captured.0), values);
    if tiller_channel::private(&output) {
        "[protected output hidden]".into()
    } else {
        output
    }
}

/// Execute the exact pinned script with only its declared secrets and a bounded runtime.
/// The host must authorize the precise invocation before calling this function.
#[cfg(unix)]
struct ScriptProcessGroup(Option<i32>);
#[cfg(windows)]
struct ScriptProcessGroup(Option<tiller_native_sessions::windows_job::ProcessJob>);

impl ScriptProcessGroup {
    fn stop(&mut self) {
        if let Some(process) = self.0.take() {
            #[cfg(unix)]
            // Each script starts in its own freshly-created process group.
            unsafe {
                libc::kill(-process, libc::SIGKILL);
            }
            #[cfg(windows)]
            let _ = process.terminate();
        }
    }
}

impl Drop for ScriptProcessGroup {
    fn drop(&mut self) {
        self.stop();
    }
}

pub async fn execute(
    script: &Script,
    pin: &Pin,
    extra: &[String],
    values: &[(String, String)],
    cwd: &Path,
    timeout: std::time::Duration,
) -> Result<Execution, String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    if script.pin()? != *pin {
        return Err("The approved script changed; approve it again.".into());
    }
    let builtin_source = if reserved_name(&script.name) {
        if pin.asset_sha256.as_deref() != Some(sha256(ATLASSIAN_SOURCE).as_str()) {
            return Err("The built-in Atlassian script changed; approve it again.".into());
        }
        Some(ATLASSIAN_SOURCE)
    } else {
        None
    };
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
        .env_clear();
    #[cfg(unix)]
    command
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", "/nonexistent")
        .env("LANG", "C.UTF-8");
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or("Windows system directory is unavailable.")?;
        command
            .env("PATH", root.join("System32"))
            .env("SystemRoot", root);
    }
    for (name, value) in values {
        command.env(name, value);
    }
    command
        .stdin(if builtin_source.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x0000_0004); // CREATE_SUSPENDED; attach the job before execution.
    let started = std::time::Instant::now();
    let mut child = command
        .spawn()
        .map_err(|_| "Could not start the approved script.")?;
    #[cfg(unix)]
    let pid = child.id().ok_or("Could not identify the script process.")? as i32;
    #[cfg(unix)]
    let mut group = ScriptProcessGroup(Some(pid));
    #[cfg(windows)]
    let mut group = {
        use std::os::windows::io::BorrowedHandle;
        let raw = child
            .raw_handle()
            .ok_or("Could not identify the script process.")?;
        // SAFETY: this child was created suspended and is kept alive through attachment.
        match unsafe {
            tiller_native_sessions::windows_job::ProcessJob::attach_and_resume_suspended(
                BorrowedHandle::borrow_raw(raw),
            )
        } {
            Ok(job) => ScriptProcessGroup(Some(job)),
            Err(_) => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return Err("Could not safely contain the approved script.".into());
            }
        }
    };
    if let Some(source) = builtin_source {
        let mut stdin = child
            .stdin
            .take()
            .ok_or("Could not provide the built-in script.")?;
        stdin
            .write_all(source)
            .await
            .map_err(|_| "Could not provide the built-in script.")?;
    }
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
    group.stop();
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

#[cfg(all(test, unix))]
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
            builtin: false,
            unavailable: None,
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
        assert_eq!(result.stdout, "[redacted:EXAMPLE_KEY]");
        assert_eq!(result.stderr, "[redacted:EXAMPLE_KEY]");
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
    async fn the_built_in_atlassian_script_runs_from_its_pinned_bytes_with_only_its_keys() {
        let root = tempfile::tempdir().unwrap();
        let mut script = builtin_atlassian();
        let pin = script.pin().unwrap();
        let values: Vec<(String, String)> = [
            ("ATLASSIAN_SITE", "http://fixture.invalid"),
            ("ATLASSIAN_EMAIL", "fixture@example.test"),
            ("ATLASSIAN_API_TOKEN", "fake-token-0000"),
        ]
        .map(|(name, value)| (name.into(), value.into()))
        .into();
        // The script refuses a site without https before any call, so this proves it ran without needing a network.
        let result = execute(
            &script,
            &pin,
            &["whoami".into()],
            &values,
            root.path(),
            std::time::Duration::from_secs(10),
        )
        .await
        .unwrap();
        assert_eq!(result.exit_code, Some(1));
        assert!(
            result.stderr.contains("must be an https site address"),
            "{}",
            result.stderr
        );
        script.keys.clear();
        assert!(
            script.pin().is_err(),
            "the built-in script's keys are fixed"
        );
    }

    #[test]
    fn output_names_each_hidden_key_and_keeps_links_readable() {
        let values: Vec<(String, String)> = [
            ("ATLASSIAN_SITE", "https://fixture.atlassian.net"),
            ("HOOK_URL", "https://hooks.example.test/services/T0/secret"),
            ("ATLASSIAN_API_TOKEN", "tok FAKE/123"),
            ("OTHER", "ATLASSIAN"),
        ]
        .map(|(name, value)| (name.into(), value.into()))
        .into();
        assert_eq!(
            redact_keys(
                "https://fixture.atlassian.net/browse/A-1 tok FAKE/123 tok%20FAKE%2F123 tok+FAKE%2F123 dG9rIEZBS0UvMTIz https://hooks.example.test/services/T0/secret é",
                &values
            ),
            "https://fixture.atlassian.net/browse/A-1 [redacted:ATLASSIAN_API_TOKEN] [redacted:ATLASSIAN_API_TOKEN] [redacted:ATLASSIAN_API_TOKEN] [redacted:ATLASSIAN_API_TOKEN] [redacted:HOOK_URL] é"
        );
    }

    #[test]
    fn output_hides_a_key_however_it_is_encoded() {
        use base64::Engine;
        let key = "tok~~~FAKE?/123";
        let values = [("TOKEN".to_owned(), key.to_owned())];
        let escaped: String = key.bytes().map(|b| format!("%{b:02x}")).collect();
        let twice: String = escaped.bytes().map(|b| format!("%{b:02X}")).collect();
        for form in [
            escaped,
            twice,
            "tok~~~FAKE%3f/123".into(),
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(key),
        ] {
            assert_eq!(
                redact_keys(&format!("é {form} ok 5%"), &values),
                "é [redacted:TOKEN] ok 5%",
                "{form}"
            );
        }
        let layers = |n: usize| {
            (0..n).fold(key.to_owned(), |text, _| {
                text.bytes().map(|b| format!("%{b:02x}")).collect()
            })
        };
        for n in [4, 6] {
            assert_eq!(
                redact_keys(&format!("é {} ok", layers(n)), &values),
                "é [redacted:TOKEN] ok",
                "{n}"
            );
        }
        assert_eq!(
            redact_keys(&format!("é {} ok", layers(10)), &values),
            "é [redacted] ok"
        );
    }

    #[tokio::test]
    async fn a_script_run_by_an_interpreter_is_approved_again_when_its_file_changes() {
        let dir = tempfile::tempdir().unwrap();
        let tool = dir.path().join("tool.sh");
        fs::write(&tool, "echo one").unwrap();
        let shell = fs::canonicalize("/bin/sh").unwrap();
        let script = |command: String| Script {
            name: "tool".into(),
            command,
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        let ours = script(format!("{} {}", shell.display(), tool.display()));
        let pin = ours.pin().unwrap();
        let run = || {
            execute(
                &ours,
                &pin,
                &[],
                &[],
                dir.path(),
                std::time::Duration::from_secs(5),
            )
        };
        assert_eq!(run().await.unwrap().stdout, "one\n");
        fs::write(&tool, "echo two").unwrap();
        assert!(
            run()
                .await
                .is_err_and(|error| error.contains("approve it again"))
        );
        assert!(
            script(format!("{} tool.sh", shell.display()))
                .pin()
                .is_err(),
            "a relative script cannot be checked"
        );
    }

    #[tokio::test]
    async fn timeout_stops_script_group() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool");
        let effect = dir.path().join("simulated-remote-write");
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nprintf completed > '{}'\nsleep 10 &\nwait\n",
                effect.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "tool".into(),
            command: path.display().to_string(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        let result = execute(
            &script,
            &script.pin().unwrap(),
            &[],
            &[],
            dir.path(),
            std::time::Duration::from_millis(250),
        )
        .await
        .unwrap();
        assert!(result.timed_out);
        assert_eq!(
            fs::read_to_string(effect).unwrap(),
            "completed",
            "a timeout does not mean an earlier write was undone"
        );
        assert!(result.elapsed_ms < 3000);
    }

    #[tokio::test]
    async fn cancelling_execution_stops_its_child_process() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool");
        let pid_file = dir.path().join("child.pid");
        fs::write(
            &path,
            format!(
                "#!/bin/sh\nsleep 30 &\necho $! > '{}'\nwait\n",
                pid_file.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "tool".into(),
            command: path.display().to_string(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        let pin = script.pin().unwrap();
        let cwd = dir.path().to_owned();
        let execution = tokio::spawn(async move {
            execute(
                &script,
                &pin,
                &[],
                &[],
                &cwd,
                std::time::Duration::from_secs(60),
            )
            .await
        });
        let pid = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                if let Ok(value) = fs::read_to_string(&pid_file) {
                    if let Ok(pid) = value.trim().parse::<u32>() {
                        break pid;
                    }
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("script did not start its child");
        execution.abort();
        let _ = execution.await;
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let stat = fs::read_to_string(format!("/proc/{pid}/stat"));
                if stat.as_ref().is_err()
                    || stat
                        .as_ref()
                        .ok()
                        .and_then(|value| value.split_whitespace().nth(2))
                        == Some("Z")
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("script child survived cancellation");
    }

    #[tokio::test]
    #[ignore = "takes over one minute; run explicitly to exercise the former timeout"]
    async fn slow_script_can_finish_after_the_old_one_minute_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tool");
        fs::write(
            &path,
            "#!/bin/sh\nsleep 61\nprintf 'slow operation complete'\n",
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let script = Script {
            name: "tool".into(),
            command: path.display().to_string(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        let result = execute(
            &script,
            &script.pin().unwrap(),
            &[],
            &[],
            dir.path(),
            std::time::Duration::from_secs(75),
        )
        .await
        .unwrap();
        assert!(!result.timed_out);
        assert_eq!(result.exit_code, Some(0));
        assert_eq!(result.stdout, "slow operation complete");
        assert!(result.elapsed_ms >= 60_000);
    }
}

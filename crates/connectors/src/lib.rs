pub mod scripts;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::{NamedTempFile, TempDir};
use url::Url;

#[derive(Clone, Deserialize, Serialize)]
pub struct Server {
    pub name: String,
    #[serde(flatten)]
    pub transport: Transport,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Transport {
    Http {
        #[serde(
            default,
            rename = "piAccount",
            skip_serializing_if = "std::ops::Not::not"
        )]
        pi_account: bool,
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        oauth: Option<OAuth>,
        #[serde(
            default,
            rename = "headerKeyRefs",
            skip_serializing_if = "BTreeMap::is_empty"
        )]
        header_key_refs: BTreeMap<String, HeaderKeyRef>,
    },
    Stdio {
        command: String,
        args: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mounts: Vec<String>,
        #[serde(
            default,
            rename = "envKeyRefs",
            skip_serializing_if = "BTreeMap::is_empty"
        )]
        env_key_refs: BTreeMap<String, String>,
        /// Variables typed for this server alone. None: a secret, kept in the system keyring under this server's name.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        variables: BTreeMap<String, Option<String>>,
    },
    Pi {
        project: String,
        #[serde(rename = "piName")]
        pi_name: String,
        scope: String,
        kind: String,
        /// Keyed digest of the exact setup the user adopted; Pi's side checks it at every start.
        binding: String,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HeaderKeyRef {
    pub key: String,
    #[serde(default)]
    pub prefix: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub callback_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

pub fn browser_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https"
                || url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    })
}

impl Server {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.is_empty()
            || self.name.len() > 48
            || !self
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            return Err("Use 1–48 letters, numbers, hyphens or underscores for the name.");
        }
        match &self.transport {
            Transport::Pi {
                project,
                pi_name,
                scope,
                kind,
                binding,
            } => {
                let digest = binding.len() == 64
                    && binding
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
                if !valid_key(project)
                    || !valid_key(pi_name)
                    || !digest
                    || !matches!(scope.as_str(), "global" | "project")
                    || !matches!(kind.as_str(), "http" | "stdio")
                {
                    return Err("Invalid Pi connector reference.");
                }
                Ok(())
            }
            Transport::Http {
                url,
                oauth,
                header_key_refs,
                ..
            } => {
                if header_key_refs.len() > 32
                    || header_key_refs.iter().any(|(header, reference)| {
                        header.is_empty()
                            || header.len() > 128
                            || !header
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                            || !safe_key(&reference.key)
                            || !matches!(reference.prefix.as_str(), "" | "Bearer ")
                    })
                {
                    return Err("Use valid header names and named keys.");
                }
                if !browser_url(url) || url.len() > 2048 {
                    return Err("Use an HTTPS MCP server URL or an HTTP loopback URL.");
                }
                if let Some(oauth) = oauth {
                    if oauth.client_id.as_deref().is_some_and(|id| {
                        id.trim().is_empty() || id.len() > 256 || id.contains(char::is_control)
                    }) {
                        return Err("Enter a valid OAuth client ID.");
                    }
                    if oauth.callback_url.as_deref().is_some_and(|url| {
                        !browser_url(url) || !url.starts_with("http://") || url.len() > 2048
                    }) {
                        return Err("The OAuth callback must use a local HTTP URL.");
                    }
                    if oauth.scope.as_deref().is_some_and(|scope| {
                        scope.len() > 2048
                            || scope.split(' ').any(|token| {
                                token.is_empty()
                                    || !token.bytes().all(
                                        |byte| matches!(byte, b'!' | b'#'..=b'[' | b']'..=b'~'),
                                    )
                            })
                    }) {
                        return Err("Enter valid OAuth scopes separated by spaces.");
                    }
                }
                Ok(())
            }
            Transport::Stdio {
                command,
                args,
                mounts,
                env_key_refs,
                ..
            } if command.trim().is_empty()
                || command.contains(char::is_control)
                || command.len() > 512
                || mounts.len() > 20
                || mounts.iter().any(|path| {
                    path.len() > 2048
                        || !(path.starts_with('/') || path.starts_with("~/"))
                        || path.contains(char::is_control)
                })
                || args.len() > 32
                || args
                    .iter()
                    .any(|arg| arg.contains('\0') || arg.len() > 2048)
                || env_key_refs.len() > 32
                || env_key_refs
                    .iter()
                    .any(|(name, key)| !safe_key(name) || !safe_key(key)) =>
            {
                Err("Enter one executable and its arguments separately.")
            }
            Transport::Stdio {
                command,
                args,
                env_key_refs,
                variables,
                ..
            } => {
                if variables.len() > 32 {
                    return Err("A server can have up to 32 variables.");
                }
                for (name, value) in variables {
                    if let Some(problem) = variable_problem(name) {
                        return Err(problem);
                    }
                    if env_key_refs.contains_key(name) {
                        return Err("This server already gets a variable with this name.");
                    }
                    if value.as_ref().is_some_and(|value| !variable_value(value)) {
                        return Err(VARIABLE_VALUE);
                    }
                }
                package_pin_problem(command, args).map_or(Ok(()), Err)
            }
        }
    }

    /// The variables whose value is in the system keyring.
    pub fn secret_variables(&self) -> Vec<&str> {
        match &self.transport {
            Transport::Stdio { variables, .. } => variables
                .iter()
                .filter(|(_, value)| value.is_none())
                .map(|(name, _)| name.as_str())
                .collect(),
            _ => Vec::new(),
        }
    }

    fn config(&self) -> Value {
        serde_json::to_value(&self.transport).expect("serializable transport")
    }
}

pub const VARIABLE_VALUE: &str = "Enter the value on one line, under 8 KiB.";

/// Whether a variable can carry this value: not empty, on one line, at most 8 KiB.
pub fn variable_value(value: &str) -> bool {
    !value.is_empty() && value.len() <= 8192 && !value.contains(char::is_control)
}

/// Why an added server may not be given a variable of this name. The sandbox program itself also receives the
/// variables, outside the sandbox, so a name that loads code or steers Tiller, Pi or Git is refused.
/// tests/fixtures/mcp-variable-names.json holds this, mcp-secrets.mjs and the screen to the same answers.
pub fn variable_problem(name: &str) -> Option<&'static str> {
    let bytes = name.as_bytes();
    let starts = |prefixes: &[&str]| prefixes.iter().any(|prefix| name.starts_with(prefix));
    if bytes.is_empty()
        || bytes.len() > 64
        || bytes[0].is_ascii_digit()
        || !bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
    {
        return Some(
            "Use capital letters, numbers and underscores, starting with a letter or underscore, up to 64.",
        );
    }
    if starts(&["LD_", "DYLD_"]) || matches!(name, "GCONV_PATH" | "GLIBC_TUNABLES") {
        return Some("This name changes how programs load.");
    }
    if matches!(
        name,
        "NODE_OPTIONS"
            | "NODE_PATH"
            | "PYTHONPATH"
            | "PYTHONHOME"
            | "PYTHONSTARTUP"
            | "PERL5OPT"
            | "PERL5LIB"
            | "RUBYOPT"
            | "BASH_ENV"
            | "ENV"
            | "SHELLOPTS"
    ) {
        return Some("This name makes a program load other code.");
    }
    if matches!(
        name,
        "PATH"
            | "HOME"
            | "TMPDIR"
            | "PWD"
            | "SHELL"
            | "XDG_RUNTIME_DIR"
            | "DBUS_SESSION_BUS_ADDRESS"
            | "DISPLAY"
            | "WAYLAND_DISPLAY"
    ) {
        return Some("The sandbox sets this name itself.");
    }
    (starts(&["TILLER_", "WORKBENCH_", "PI_", "GIT_"])
        || matches!(name, "CARGO_HOME" | "RUSTUP_HOME"))
    .then_some("Tiller, Pi or Git uses this name.")
}

/// Whether Tiller refuses to run this local command. Servers adopted from Pi follow the same rule as saved ones.
pub fn runner_problem(command: &str, args: &[String]) -> Option<&'static str> {
    package_pin_problem(command, args)
}

/// Package runners fetch code at every start, and the process receives the connector's keys. Tiller runs one only when
/// it names an exact version and freezes the version's dependencies to a date (uvx --exclude-newer, npx --before), so a
/// later release cannot change what runs. uvx and npx cannot check a hash for the whole dependency tree, so a pin and
/// a date are the guarantee (ChatGPT review and owner decision, 16 Dec). Other runners are refused.
fn package_pin_problem(command: &str, args: &[String]) -> Option<&'static str> {
    let runner = base_name(command);
    let has = |words: &[&str]| args.iter().any(|arg| words.contains(&arg.as_str()));
    match runner {
        "uvx" => return uvx_problem(args),
        "npx" => return npx_problem(args),
        "uv" if has(&["tool", "run", "x"]) => return Some(REFUSED_RUNNER),
        "npm" if has(&["exec", "x", "init", "create"]) => return Some(REFUSED_RUNNER),
        "bunx" | "pnpx" | "pnpm" | "yarn" | "pipx" | "bun" => return Some(REFUSED_RUNNER),
        _ => {}
    }
    // Started through another program, such as env or a shell, its arguments cannot be checked. This reads what is
    // written in the command; a script the user wrote can still start a runner itself.
    let shell = matches!(
        runner,
        "sh" | "bash" | "dash" | "zsh" | "fish" | "ksh" | "busybox"
    );
    let names_runner = |word: &str| {
        matches!(
            base_name(word),
            "uvx" | "npx" | "npx-cli.js" | "bunx" | "pnpx" | "pnpm" | "pipx"
        )
    };
    args.iter()
        .any(|arg| {
            names_runner(arg)
                || shell
                    && arg
                        .split(|c: char| c.is_whitespace() || ";&|()`'\"$".contains(c))
                        .any(names_runner)
        })
        .then_some(WRAPPED_RUNNER)
}

fn base_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

const WRAPPED_RUNNER: &str = "Start uvx or npx directly, not through another command, so Tiller can check the package's version.";
const REFUSED_RUNNER: &str =
    "Tiller runs downloaded packages only through uvx or npx with an exact version.";
const UVX_PIN: &str =
    "Pin the package for uvx: --exclude-newer <date> --from <package>==<exact version>.";
const NPX_PIN: &str = "Pin the package for npx: --before=<date> <package>@<exact version>.";

/// A date or timestamp: YYYY-MM-DD, optionally followed by a time.
fn pin_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 10
        && bytes[..10].iter().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                *b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
        && (bytes.len() == 10
            || bytes[10] == b'T'
                && value[11..]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b":.+-".contains(&b)))
}

/// An exact release: starts with a digit, no wildcard, range or tag.
fn exact_version(value: &str) -> bool {
    value.starts_with(|c: char| c.is_ascii_digit())
        && value.contains('.')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
}

fn package_name(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Reads `--flag value` or `--flag=value`, returning the value and how many arguments it used.
fn flag_value<'a>(args: &'a [String], i: usize, flag: &str) -> Option<(&'a str, usize)> {
    let arg = &args[i];
    if arg == flag {
        return args.get(i + 1).map(|value| (value.as_str(), 2));
    }
    arg.strip_prefix(flag)
        .and_then(|rest| rest.strip_prefix('='))
        .map(|value| (value, 1))
}

fn uvx_problem(args: &[String]) -> Option<&'static str> {
    let (mut date, mut from, mut i) = (false, None, 0);
    while i < args.len() && args[i].starts_with('-') {
        if let Some((value, used)) = flag_value(args, i, "--exclude-newer") {
            date = pin_date(value);
            i += used;
        } else if let Some((value, used)) = flag_value(args, i, "--from") {
            from = Some(value);
            i += used;
        } else if let Some((_, used)) = flag_value(args, i, "--python") {
            i += used;
        } else if matches!(
            args[i].as_str(),
            "-q" | "--quiet" | "--isolated" | "--offline"
        ) {
            i += 1;
        } else {
            return Some(UVX_PIN);
        }
    }
    let tool = args.get(i)?;
    let pinned = |spec: &str| {
        spec.split_once("==")
            .is_some_and(|(name, version)| package_name(name) && exact_version(version))
    };
    let pinned_tool = tool
        .split_once('@')
        .is_some_and(|(name, version)| package_name(name) && exact_version(version));
    (!date || !(from.is_some_and(pinned) || from.is_none() && pinned_tool)).then_some(UVX_PIN)
}

fn npx_problem(args: &[String]) -> Option<&'static str> {
    let (mut date, mut i) = (false, 0);
    while i < args.len() && args[i].starts_with('-') {
        if let Some((value, used)) = flag_value(args, i, "--before") {
            date = pin_date(value);
            i += used;
        } else if matches!(args[i].as_str(), "-y" | "--yes" | "-q" | "--quiet") {
            i += 1;
        } else {
            return Some(NPX_PIN);
        }
    }
    let Some(spec) = args.get(i) else {
        return Some(NPX_PIN);
    };
    let rest = match spec.strip_prefix('@') {
        Some(scoped) => match scoped.split_once('/') {
            Some((scope, rest)) if package_name(scope) => rest,
            _ => return Some(NPX_PIN),
        },
        None => spec.as_str(),
    };
    let pinned = rest
        .split_once('@')
        .is_some_and(|(name, version)| package_name(name) && exact_version(version));
    (!date || !pinned).then_some(NPX_PIN)
}

fn safe_key(name: &str) -> bool {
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

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Catalog {
    pub servers: BTreeMap<String, Server>,
    /// Explicit general tool access; projects inherit unless they have an override.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub defaults: BTreeMap<String, Vec<String>>,
    pub projects: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    /// Script access defaults to the existing behavior: requests still require explicit approval.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub script_defaults: BTreeMap<String, bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub project_scripts: BTreeMap<String, BTreeMap<String, bool>>,
    /// Counts how often trust in a project was taken back.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub trust_epochs: BTreeMap<String, u64>,
}

impl Catalog {
    pub fn add(&mut self, server: Server) -> Result<(), &'static str> {
        server.validate()?;
        let namespace = server.name.replace('-', "_");
        if self
            .servers
            .keys()
            .any(|key| key.replace('-', "_") == namespace)
        {
            return Err("A server already uses this name.");
        }
        if self.servers.len() >= 64 {
            return Err("Remove a server before adding another.");
        }
        self.servers.insert(server.name.clone(), server);
        Ok(())
    }

    pub fn remove(&mut self, name: &str) {
        self.servers.remove(name);
        self.defaults.remove(name);
        for project in self.projects.values_mut() {
            project.remove(name);
        }
    }

    /// Missing script settings retain the existing per-run approval behavior.
    pub fn script_enabled(&self, project: &str, name: &str) -> bool {
        self.project_scripts
            .get(project)
            .and_then(|p| p.get(name))
            .or_else(|| self.script_defaults.get(name))
            .copied()
            .unwrap_or(true)
    }

    /// An explicit empty project list disables a server even if a general default exists.
    pub fn effective_tools(&self, project: &str, name: &str) -> Option<&Vec<String>> {
        self.projects
            .get(project)
            .and_then(|p| p.get(name))
            .or_else(|| self.defaults.get(name))
    }

    /// Servers this project may use whose saved setup breaks a rule made since, and the rule. They do not start.
    pub fn refused(&self, project: &str) -> Vec<(&str, &'static str)> {
        self.servers
            .iter()
            .filter_map(|(name, server)| {
                if matches!(&server.transport, Transport::Pi { project: source, scope, .. } if scope == "project" && source != project) {
                    return None;
                }
                if self
                    .effective_tools(project, name)
                    .is_some_and(Vec::is_empty)
                {
                    return None;
                }
                Some((name.as_str(), server.validate().err()?))
            })
            .collect()
    }

    pub fn session_config(&self, project: &str) -> Vec<Value> {
        self.servers.iter().filter_map(|(name, server)| {
            let tools = self.effective_tools(project, name);
            if tools.is_some_and(Vec::is_empty) || server.validate().is_err() { return None; }
            let mut config = server.config();
            if let Transport::Pi { project: source, scope, .. } = &server.transport && scope == "project" {
                if source != project { return None; }
                config["trustEpoch"] = json!(self.trust_epochs.get(project).copied().unwrap_or_default());
            }
            config["exposure"] = json!(if tools.is_some() { "hidden" } else { "direct" });
            if let Some(tools) = tools {
                config["toolExposure"] = Value::Object(
                    tools.iter().map(|name| (name.clone(), json!("direct"))).collect()
                );
            }
            Some(json!({"name": name, "config": config, "source": "Tiller", "scope": "extension"}))
        }).collect()
    }
}

pub struct Store {
    root: PathBuf,
    #[cfg(windows)]
    _directory_guards: Vec<std::os::windows::io::OwnedHandle>,
}

#[cfg(windows)]
fn private_store_guards(root: &Path) -> io::Result<Vec<std::os::windows::io::OwnedHandle>> {
    let root = std::path::absolute(root)?;
    let mut guards = tiller_native_sessions::windows_private_dir::ensure_tree(&root)?;
    for name in ["operations", "stdio", "history"] {
        guards.extend(tiller_native_sessions::windows_private_dir::ensure_tree(
            &root.join(name),
        )?);
    }
    Ok(guards)
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> io::Result<()> {
    fs::File::open(path)?.sync_all()
}

#[cfg(windows)]
fn sync_directory(path: &Path) -> io::Result<()> {
    tiller_native_sessions::windows_private_dir::sync_directory(path)
}

impl Store {
    pub fn open(root: PathBuf) -> io::Result<Self> {
        #[cfg(unix)]
        {
            fs::create_dir_all(root.join("operations"))?;
            fs::create_dir_all(root.join("stdio"))?;
            fs::create_dir_all(root.join("history"))?;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
            fs::set_permissions(root.join("operations"), fs::Permissions::from_mode(0o700))?;
            fs::set_permissions(root.join("stdio"), fs::Permissions::from_mode(0o700))?;
            fs::set_permissions(root.join("history"), fs::Permissions::from_mode(0o700))?;
        }
        #[cfg(windows)]
        let guards = private_store_guards(&root)?;
        // The desktop process holds the workspace lock before opening this store.
        for entry in fs::read_dir(root.join("operations"))? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(Self {
            root,
            #[cfg(windows)]
            _directory_guards: guards,
        })
    }

    /// Attach a managed terminal to the connector directory prepared by its daemon.
    pub fn attach(root: PathBuf) -> io::Result<Self> {
        if !root.join("operations").is_dir() {
            return Err(io::Error::other("Connector service is unavailable"));
        }
        #[cfg(windows)]
        let guards = private_store_guards(&root)?;
        Ok(Self {
            root,
            #[cfg(windows)]
            _directory_guards: guards,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn load(&self) -> io::Result<Catalog> {
        match fs::read(self.root.join("catalog.json")) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Catalog::default()),
            Err(error) => Err(error),
        }
    }

    pub fn save(&self, catalog: &Catalog) -> io::Result<()> {
        atomic_json(&self.root.join("catalog.json"), catalog)
    }

    /// The key that binds an adopted Pi server to its setup, created on first use. Losing it asks for a new adoption.
    pub fn ensure_adoption_key(&self) -> io::Result<()> {
        let path = self.root.join("pi-adoption.key");
        if path.exists() {
            return Ok(());
        }
        let mut random = [0u8; 32];
        getrandom::getrandom(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
        // NamedTempFile is created readable by this user only.
        let mut file = NamedTempFile::new_in(&self.root)?;
        for byte in random {
            write!(file, "{byte:02x}")?;
        }
        file.as_file().sync_all()?;
        match file.persist_noclobber(path) {
            Ok(_) => Ok(()),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            Err(error) => Err(error.error),
        }
    }

    /// Trust in a project was taken back: refuse what is waiting and stop running sessions from calling its Pi servers.
    /// A call that was already sent cannot be taken back.
    pub fn revoke_project(&self, project: &str) -> io::Result<()> {
        let mut catalog = self.load()?;
        *catalog.trust_epochs.entry(project.to_owned()).or_default() += 1;
        self.save(&catalog)?;
        for entry in fs::read_dir(self.root.join("operations"))? {
            let dir = entry?.path();
            let Ok(bytes) = fs::read(dir.join("session.json")) else {
                continue;
            };
            let session: Value = serde_json::from_slice(&bytes)?;
            let affected = session["project"] == project
                && session["servers"].as_array().is_some_and(|servers| {
                    servers
                        .iter()
                        .any(|s| s["config"]["type"] == "pi" && s["config"]["scope"] == "project")
                });
            // A session that ended meanwhile has no directory left to mark.
            if affected
                && let Err(error) = fs::write(dir.join("revoked"), b"")
                && error.kind() != io::ErrorKind::NotFound
            {
                return Err(error);
            }
        }
        Ok(())
    }

    pub fn probe(&self, server: &Server) -> io::Result<TempDir> {
        let dir = tempfile::tempdir_in(self.root.join("operations"))?;
        atomic_json(
            &dir.path().join("mcp.json"),
            &json!({
                "mcpServers": { (server.name.clone()): server.config() },
                "autoEnableCodemode": false
            }),
        )?;
        Ok(dir)
    }

    pub fn session(
        &self,
        config: &[Value],
        project: &str,
        owner: &str,
        kind: &str,
    ) -> io::Result<TempDir> {
        let dir = tempfile::tempdir_in(self.root.join("operations"))?;
        atomic_json(
            &dir.path().join("session.json"),
            &json!({
                "servers": config, "project": project, "owner": owner, "kind": kind
            }),
        )?;
        Ok(dir)
    }

    pub fn approvals(&self) -> io::Result<Vec<Approval>> {
        let mut result = Vec::new();
        for entry in fs::read_dir(self.root.join("operations"))? {
            let dir = entry?.path();
            let Some(id) = dir.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if let Some(approval) = self.approval(id) {
                result.push(approval);
            }
        }
        Ok(result)
    }

    fn approval(&self, id: &str) -> Option<Approval> {
        if !id.starts_with(".tmp") || !id[4..].bytes().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let dir = self.root.join("operations").join(id);
        let session: Value =
            serde_json::from_slice(&fs::read(dir.join("session.json")).ok()?).ok()?;
        let request: Value =
            serde_json::from_slice(&fs::read(dir.join("request.json")).ok()?).ok()?;
        if dir.join("decision.json").exists() {
            return None;
        }
        Some(Approval {
            id: id.to_owned(),
            project: session["project"].as_str()?.to_owned(),
            owner: session["owner"].as_str()?.to_owned(),
            kind: session["kind"].as_str()?.to_owned(),
            request,
        })
    }

    pub fn decide(&self, id: &str, nonce: &str, allow: bool) -> io::Result<bool> {
        let Some(approval) = self.approval(id) else {
            return Ok(false);
        };
        if approval.request["nonce"].as_str() != Some(nonce)
            || !valid_key(nonce)
            || !valid_key(&approval.project)
        {
            return Ok(false);
        }
        let dir = self.root.join("operations").join(id);
        if allow {
            let session: Value = serde_json::from_slice(&fs::read(dir.join("session.json"))?)?;
            if session["servers"] != json!(self.load()?.session_config(&approval.project)) {
                return Ok(false);
            }
        }
        let Some(tool) = approval.request["tool"]
            .as_str()
            .filter(|tool| tool.starts_with("mcp__"))
        else {
            return Ok(false);
        };
        let history = self.root.join("history").join(&approval.project);
        #[cfg(unix)]
        {
            fs::create_dir_all(&history)?;
            fs::set_permissions(&history, fs::Permissions::from_mode(0o700))?;
        }
        #[cfg(windows)]
        let _history_guard = tiller_native_sessions::windows_private_dir::ensure_tree(
            &std::path::absolute(&history)?,
        )?;
        let receipt = history.join(format!("{nonce}.json"));
        let entry = DecisionRecord {
            nonce: nonce.to_owned(),
            tool: tool.to_owned(),
            owner: approval.owner,
            kind: approval.kind,
            allow,
            timestamp_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            outcome: None,
        };
        let mut file = NamedTempFile::new_in(&history)?;
        serde_json::to_writer(&mut file, &entry)?;
        file.as_file().sync_all()?;
        match file.persist_noclobber(&receipt) {
            Ok(_) => {}
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => return Ok(false),
            Err(error) => return Err(error.error),
        }
        // The permission file is a hard link to the durable record. A tool cannot receive
        // permission before its decision has been written.
        sync_directory(&history)?;
        sync_directory(&self.root.join("history"))?;
        sync_directory(&self.root)?;
        match fs::hard_link(receipt, dir.join("decision.json")) {
            Ok(()) => Ok(true),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound
                ) =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    pub fn history(&self, project: &str) -> io::Result<Vec<DecisionRecord>> {
        if !valid_key(project) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid project ID.",
            ));
        }
        let directory = self.root.join("history").join(project);
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut records = Vec::new();
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name();
            let Some(nonce) = name
                .to_str()
                .and_then(|name| name.strip_suffix(".json"))
                .filter(|name| valid_key(name))
            else {
                continue;
            };
            let mut record: DecisionRecord = serde_json::from_slice(&fs::read(entry.path())?)?;
            if record.allow {
                record.outcome = match fs::read(directory.join(format!("{nonce}.result.json"))) {
                    Ok(bytes) => serde_json::from_slice(&bytes).ok(),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                    Err(error) => return Err(error),
                };
            }
            records.push(record);
        }
        records.sort_unstable_by(|left, right| {
            (right.timestamp_ms, &right.nonce).cmp(&(left.timestamp_ms, &left.nonce))
        });
        Ok(records)
    }
}

#[derive(Serialize)]
pub struct Approval {
    pub id: String,
    pub project: String,
    pub owner: String,
    pub kind: String,
    pub request: Value,
}

#[derive(Deserialize, Serialize)]
pub struct DecisionRecord {
    pub nonce: String,
    pub tool: String,
    pub owner: String,
    pub kind: String,
    pub allow: bool,
    pub timestamp_ms: u64,
    pub outcome: Option<Outcome>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    ReportedSuccess,
    ReportedError,
}

fn valid_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn atomic_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let mut file = NamedTempFile::new_in(path.parent().expect("path inside connector store"))?;
    serde_json::to_writer(&mut file, value)?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_failure_leaves_the_tool_without_permission() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(temp.path().join("connectors")).unwrap();
        let lease = store.session(&[], "project", "chat", "chat").unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({
                "nonce":"request", "tool":"mcp__fixture__send", "input":{}
            }),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        fs::write(store.root().join("history/project"), "unavailable").unwrap();
        assert!(store.decide(&approval.id, "request", true).is_err());
        assert!(!lease.path().join("decision.json").exists());
    }

    #[test]
    fn approval_history_survives_session_cleanup_and_omits_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("connectors");
        let store = Store::open(root.clone()).unwrap();
        let lease = store.session(&[], "project", "chat-id", "chat").unwrap();
        atomic_json(&lease.path().join("request.json"), &json!({
            "nonce":"unique-request", "tool":"mcp__fixture__send", "input":{"content":"private-payload"}
        })).unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        assert!(store.decide(&approval.id, "unique-request", true).unwrap());
        assert!(!store.decide(&approval.id, "unique-request", false).unwrap());
        drop(lease);
        let store = Store::open(root).unwrap();
        let history = serde_json::to_value(store.history("project").unwrap()).unwrap();
        assert_eq!(history[0]["tool"], "mcp__fixture__send");
        assert_eq!(history[0]["allow"], true);
        assert!(history[0]["outcome"].is_null());
        assert!(!history.to_string().contains("private-payload"));
        let disk =
            fs::read_to_string(store.root().join("history/project/unique-request.json")).unwrap();
        assert!(!disk.contains("private-payload"));
        assert!(store.history("different-project").unwrap().is_empty());
        atomic_json(
            &store
                .root()
                .join("history/project/unique-request.result.json"),
            &Outcome::ReportedError,
        )
        .unwrap();
        let outcomes = serde_json::to_value(store.history("project").unwrap()).unwrap();
        assert_eq!(outcomes[0]["outcome"], "reported_error");
        assert_eq!(outcomes[0]["allow"], true);
        fs::write(
            store
                .root()
                .join("history/project/unique-request.result.json"),
            "{bad",
        )
        .unwrap();
        assert!(store.history("project").unwrap()[0].outcome.is_none());
    }

    #[test]
    fn scope_only_oauth_reaches_pi_without_granting_any_tools() {
        let document = |scope: Value| json!({"name":"scoped", "type":"http", "url":"https://example.test/mcp", "oauth":{"scope":scope}});
        let server: Server =
            serde_json::from_value(document(json!("read:issues https://example.test/send")))
                .unwrap();
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let mut catalog = Catalog::default();
        catalog.add(server.clone()).unwrap();
        catalog.defaults.insert("scoped".into(), vec![]);
        assert!(catalog.session_config("first").is_empty());
        let lease = store.probe(&server).unwrap();
        let pi: Value =
            serde_json::from_slice(&fs::read(lease.path().join("mcp.json")).unwrap()).unwrap();
        assert_eq!(
            pi["mcpServers"]["scoped"]["oauth"],
            json!({"scope":"read:issues https://example.test/send"})
        );
        for invalid in ["", "read  send", "read\nsend", "\"read\"", "réad"] {
            let server: Server = serde_json::from_value(document(json!(invalid))).unwrap();
            assert!(
                server.validate().is_err(),
                "accepted an invalid scope: {invalid:?}"
            );
        }
    }

    fn stdio(command: &str, args: &[&str]) -> Server {
        Server {
            name: "pinned".into(),
            transport: Transport::Stdio {
                command: command.into(),
                args: args.iter().map(|arg| (*arg).into()).collect(),
                mounts: vec![],
                env_key_refs: BTreeMap::new(),
                variables: BTreeMap::new(),
            },
        }
    }

    // Package-runner policy (ChatGPT review, 16 Dec): uvx and npx fetch whatever version is newest at each start, and
    // the process receives the connector's keys. A package runner must name an exact version and freeze its
    // dependencies to a date, or Tiller refuses it, trusted or not.
    #[test]
    fn package_runners_must_pin_an_exact_version_and_a_dependency_date() {
        let pinned_uvx = [
            "--exclude-newer",
            "2026-12-11T00:00:00Z",
            "--from",
            "mcp-atlassian==0.24.10",
            "mcp-atlassian",
        ];
        let pinned_npx = [
            "-y",
            "--before=2026-12-16T00:00:00Z",
            "@aashari/mcp-server-atlassian-bitbucket@3.1.0",
        ];
        assert!(stdio("uvx", &pinned_uvx).validate().is_ok());
        assert!(stdio("/usr/bin/uvx", &pinned_uvx).validate().is_ok());
        assert!(stdio("npx", &pinned_npx).validate().is_ok());
        assert!(
            stdio(
                "npx",
                &["--yes", "--before", "2026-12-16", "plain-pkg@1.2.3-beta.1"]
            )
            .validate()
            .is_ok()
        );
        let refused: &[(&str, &[&str])] = &[
            ("uvx", &["mcp-atlassian"]),
            (
                "uvx",
                &["--from", "mcp-atlassian==0.24.10", "mcp-atlassian"],
            ),
            (
                "uvx",
                &[
                    "--exclude-newer",
                    "2026-12-11",
                    "--from",
                    "mcp-atlassian>=0.24",
                    "mcp-atlassian",
                ],
            ),
            (
                "uvx",
                &[
                    "--exclude-newer",
                    "2026-12-11",
                    "--from",
                    "mcp-atlassian==0.24.*",
                    "mcp-atlassian",
                ],
            ),
            (
                "uvx",
                &[
                    "--exclude-newer",
                    "2026-12-11",
                    "--from",
                    "mcp-atlassian==0.24.10",
                    "--with",
                    "requests",
                    "mcp-atlassian",
                ],
            ),
            ("uv", &["tool", "run", "mcp-atlassian"]),
            ("npx", &["-y", "@aashari/mcp-server-atlassian-bitbucket"]),
            (
                "npx",
                &["-y", "@aashari/mcp-server-atlassian-bitbucket@3.1.0"],
            ),
            ("npx", &["--before=2026-12-16", "pkg@latest"]),
            ("npx", &["--before=2026-12-16", "pkg@^3.1.0"]),
            (
                "npx",
                &[
                    "--before=2026-12-16",
                    "--registry",
                    "https://evil.test",
                    "pkg@3.1.0",
                ],
            ),
            ("npx", &["--before=2026-12-16", "-p", "pkg", "pkg@3.1.0"]),
            ("bunx", &["pkg@3.1.0"]),
            ("pnpm", &["dlx", "pkg@3.1.0"]),
            ("pipx", &["run", "pkg==1.0.0"]),
        ];
        for (command, args) in refused {
            assert!(
                stdio(command, args).validate().is_err(),
                "accepted {command} {args:?}"
            );
        }
        // The user's own executables are not package runners.
        assert!(
            stdio("/opt/tools/my-server", &["--port", "0"])
                .validate()
                .is_ok()
        );
        assert!(stdio("node", &["/home/me/server.js"]).validate().is_ok());
    }

    // Reviewer, 16 Dec: a full path to the runner must not get round the rule.
    #[test]
    fn a_full_path_to_a_package_runner_is_held_to_the_same_rule() {
        for command in [
            "/path/uvx",
            "/home/me/.local/bin/uvx",
            "./uvx",
            "/path/npx",
            "~/bin/npx",
        ] {
            assert!(
                stdio(command, &["some-server"]).validate().is_err(),
                "accepted {command}"
            );
        }
    }

    #[test]
    fn a_package_runner_behind_another_command_is_refused() {
        let cases: &[(&str, &[&str])] = &[
            ("/usr/bin/env", &["npx", "-y", "some-server"]),
            ("env", &["A=b", "/path/uvx", "some-server"]),
            ("uv", &["--quiet", "tool", "run", "some-server"]),
            ("npm", &["exec", "-y", "some-server"]),
            ("npm", &["--yes", "x", "some-server"]),
            ("/bin/sh", &["-c", "npx -y some-server"]),
            ("bash", &["-lc", "exec uvx some-server"]),
        ];
        let accepted: Vec<_> = cases
            .iter()
            .filter(|(command, args)| stdio(command, args).validate().is_ok())
            .collect();
        assert!(accepted.is_empty(), "accepted {accepted:?}");
        assert!(
            stdio("/bin/sh", &["/home/me/start-server.sh"])
                .validate()
                .is_ok()
        );
        assert!(
            stdio("env", &["PORT=1", "/home/me/server"])
                .validate()
                .is_ok()
        );
    }

    #[test]
    fn an_unpinned_runner_saved_before_the_policy_never_reaches_a_session() {
        let mut catalog = Catalog::default();
        let old = stdio("uvx", &["mcp-atlassian"]);
        catalog.servers.insert(old.name.clone(), old);
        catalog
            .projects
            .entry("p".into())
            .or_default()
            .insert("pinned".into(), vec!["jira_search".into()]);
        assert!(catalog.session_config("p").is_empty());
    }

    #[test]
    fn general_tools_are_inherited_and_explicit_project_overrides_win() {
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "shared".into(),
                transport: Transport::Http {
                    pi_account: false,
                    url: "https://example.test/mcp".into(),
                    oauth: None,
                    header_key_refs: BTreeMap::new(),
                },
            })
            .unwrap();
        catalog
            .defaults
            .insert("shared".into(), vec!["read".into()]);
        assert_eq!(
            catalog.session_config("first")[0]["config"]["toolExposure"],
            json!({"read":"direct"})
        );
        catalog
            .projects
            .entry("first".into())
            .or_default()
            .insert("shared".into(), vec!["search".into()]);
        assert_eq!(
            catalog.session_config("first")[0]["config"]["toolExposure"],
            json!({"search":"direct"})
        );
        assert_eq!(
            catalog.session_config("second")[0]["config"]["toolExposure"],
            json!({"read":"direct"})
        );
        catalog
            .projects
            .get_mut("first")
            .unwrap()
            .insert("shared".into(), vec![]);
        assert!(catalog.session_config("first").is_empty());
        catalog.projects.get_mut("first").unwrap().remove("shared");
        assert_eq!(
            catalog.session_config("first")[0]["config"]["toolExposure"],
            json!({"read":"direct"})
        );
        let old: Catalog = serde_json::from_value(json!({"servers":{},"projects":{}})).unwrap();
        assert!(old.defaults.is_empty());
        catalog.remove("shared");
        assert!(catalog.defaults.is_empty());
    }

    #[test]
    fn inherited_defaults_never_expose_a_project_scoped_pi_server_elsewhere() {
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "local".into(),
                transport: Transport::Pi {
                    project: "first".into(),
                    pi_name: "local".into(),
                    scope: "project".into(),
                    kind: "http".into(),
                    binding: "a".repeat(64),
                },
            })
            .unwrap();
        catalog.defaults.insert("local".into(), vec!["read".into()]);
        assert_eq!(catalog.session_config("first").len(), 1);
        assert!(catalog.session_config("second").is_empty());
    }

    #[test]
    fn script_access_defaults_preserve_existing_behavior_and_can_be_overridden() {
        let mut catalog = Catalog::default();
        assert!(catalog.script_enabled("p", "jira"));
        catalog.script_defaults.insert("jira".into(), false);
        assert!(!catalog.script_enabled("p", "jira"));
        catalog
            .project_scripts
            .entry("p".into())
            .or_default()
            .insert("jira".into(), true);
        assert!(catalog.script_enabled("p", "jira"));
        assert!(!catalog.script_enabled("other", "jira"));
        catalog.project_scripts.get_mut("p").unwrap().remove("jira");
        assert!(!catalog.script_enabled("p", "jira"));
    }

    #[test]
    fn unspecified_access_exposes_all_and_project_selection_restricts_it() {
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "shared-tools".into(),
                transport: Transport::Http {
                    pi_account: false,
                    url: "https://example.test/mcp".into(),
                    oauth: None,
                    header_key_refs: BTreeMap::new(),
                },
            })
            .unwrap();
        assert_eq!(
            catalog.session_config("first")[0]["config"]["exposure"],
            "direct"
        );
        catalog
            .projects
            .entry("first".into())
            .or_default()
            .insert("shared-tools".into(), vec!["send".into()]);
        assert_eq!(
            catalog.session_config("other")[0]["config"]["exposure"],
            "direct"
        );
        let config = catalog.session_config("first");
        assert_eq!(config[0]["config"]["exposure"], "hidden");
        assert_eq!(
            config[0]["config"]["toolExposure"],
            json!({"send":"direct"})
        );
        catalog.remove("shared-tools");
        assert!(catalog.session_config("first").is_empty());
        assert!(catalog.projects["first"].is_empty());
    }

    #[test]
    fn revoking_a_tool_prevents_approval_of_an_existing_request() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "fixture".into(),
                transport: Transport::Stdio {
                    command: "fixture".into(),
                    args: vec![],
                    mounts: vec![],
                    env_key_refs: BTreeMap::new(),
                    variables: BTreeMap::new(),
                },
            })
            .unwrap();
        catalog
            .projects
            .entry("project".into())
            .or_default()
            .insert("fixture".into(), vec!["send".into()]);
        store.save(&catalog).unwrap();
        let lease = store
            .session(
                &catalog.session_config("project"),
                "project",
                "chat",
                "chat",
            )
            .unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({"nonce":"pending","tool":"mcp__fixture__send","input":{}}),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        catalog.remove("fixture");
        store.save(&catalog).unwrap();
        assert!(!store.decide(&approval.id, "pending", true).unwrap());
        assert!(store.decide(&approval.id, "pending", false).unwrap());
    }

    #[test]
    fn decisions_are_bound_to_one_request_and_cannot_be_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let lease = store.session(&[], "project", "test-chat", "chat").unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({
                "nonce":"current", "tool":"mcp__test__send", "input":{"message":"hello"}
            }),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        assert_eq!(approval.owner, "test-chat");
        assert!(!store.decide("../operations", "current", true).unwrap());
        assert!(!store.decide(&approval.id, "stale", true).unwrap());
        assert!(store.decide(&approval.id, "current", false).unwrap());
        assert!(!store.decide(&approval.id, "current", true).unwrap());
        assert!(store.approvals().unwrap().is_empty());
        drop(lease);
        assert!(!store.decide(&approval.id, "current", true).unwrap());
    }
}

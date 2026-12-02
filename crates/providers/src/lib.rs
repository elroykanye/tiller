use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    env, fs,
    io::{BufRead, Read},
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

pub struct Engine {
    sessions: PathBuf,
    assets: PathBuf,
    pub claude: PathBuf,
    pub claude_bridge: PathBuf,
    pi: Option<PiRuntime>,
    capture_assembly: bool,
}

/// Absolute paths to the private Pi installation supplied by a desktop host.
pub struct PiRuntime {
    pub node: PathBuf,
    pub cli: PathBuf,
    pub sdk: PathBuf,
    pub claude_bridge: PathBuf,
}

#[derive(Clone, Copy)]
pub enum ToolAccess {
    None,
    Fixture,
    Project,
    ReadOnly,
}

pub struct McpSession<'a> {
    pub home: &'a Path,
    pub operation: &'a Path,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnError {
    Limit {
        connector_started: bool,
        metered_tokens: Option<u64>,
    },
    Other {
        message: String,
        metered_tokens: Option<u64>,
    },
}

impl std::fmt::Display for TurnError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Limit { .. } => {
                out.write_str("The subscription provider reported a usage limit.")
            }
            Self::Other { message, .. } => out.write_str(message),
        }
    }
}

impl std::error::Error for TurnError {}

impl From<&str> for TurnError {
    fn from(message: &str) -> Self {
        Self::from(message.to_owned())
    }
}

impl From<String> for TurnError {
    fn from(message: String) -> Self {
        Self::Other {
            message,
            metered_tokens: None,
        }
    }
}

impl TurnError {
    pub fn metered_tokens(&self) -> Option<u64> {
        match self {
            Self::Limit { metered_tokens, .. } | Self::Other { metered_tokens, .. } => {
                *metered_tokens
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachment {
    pub path: PathBuf,
    pub mime_type: String,
}

pub struct Response {
    pub text: String,
    pub events: Vec<String>,
    pub context: Option<ContextUsage>,
    pub metered_tokens: Option<u64>,
    pub assembly: Vec<PiRequest>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiRequest {
    pub request: usize,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub messages: Vec<PiMessage>,
    pub omitted_messages: usize,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiMessage {
    pub role: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ContextUsage {
    pub model: String,
    pub provider: String,
    pub context_window: Option<u64>,
    pub context_tokens: Option<u64>,
    pub resumed: bool,
    #[serde(default)]
    pub compactions: u64,
    #[serde(default)]
    pub turn_usage: Option<ResponseUsage>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub capture_id: Option<String>,
}

#[derive(Debug, Default, Deserialize, Serialize)]
pub struct ResponseUsage {
    pub input: u64,
    pub output: u64,
    #[serde(rename = "cacheRead")]
    pub cache_read: u64,
    #[serde(rename = "cacheWrite")]
    pub cache_write: u64,
}

impl ResponseUsage {
    fn parse(message: &Value) -> Option<Self> {
        serde_json::from_value::<Self>(message["usage"].clone())
            .ok()
            .filter(|usage| {
                usage.input > 0 || usage.output > 0 || usage.cache_read > 0 || usage.cache_write > 0
            })
    }

    fn total(&self) -> u64 {
        self.input
            .saturating_add(self.output)
            .saturating_add(self.cache_read)
            .saturating_add(self.cache_write)
    }

    fn add(&mut self, usage: Self) {
        self.input = self.input.saturating_add(usage.input);
        self.output = self.output.saturating_add(usage.output);
        self.cache_read = self.cache_read.saturating_add(usage.cache_read);
        self.cache_write = self.cache_write.saturating_add(usage.cache_write);
    }
}

pub enum ToolEvent {
    Started {
        id: String,
        tool: &'static str,
        path: Option<String>,
        offset: Option<u64>,
        limit: Option<u64>,
    },
    Finished {
        id: String,
        tool: &'static str,
        failed: bool,
        duration_ms: Option<u64>,
    },
}

pub struct SavedToolActivity {
    pub path: Option<String>,
    pub tool: &'static str,
    pub model: &'static str,
    pub offset: Option<u64>,
    pub limit: Option<u64>,
    pub timestamp: Option<u64>,
    pub failed: bool,
}

fn file_tool(name: &str) -> Option<&'static str> {
    match name {
        "read" => Some("read"),
        "edit" => Some("edit"),
        "write" => Some("write"),
        _ => None,
    }
}

impl ToolEvent {
    fn parse(value: &Value, root: &Path) -> Option<Self> {
        let event = value["type"].as_str()?;
        if !matches!(event, "tool_execution_start" | "tool_execution_end") {
            return None;
        }
        let id = value["toolCallId"].as_str()?.to_owned();
        let tool = file_tool(value["toolName"].as_str()?)?;
        if event == "tool_execution_end" {
            return Some(Self::Finished {
                id,
                tool,
                failed: value["isError"] == true,
                duration_ms: value["durationMs"]
                    .as_f64()
                    .filter(|duration| (0.0..=1_000_000.0).contains(duration))
                    .map(|duration| duration.round() as u64),
            });
        }
        let args = &value["args"];
        Some(Self::Started {
            id,
            tool,
            path: args["path"]
                .as_str()
                .and_then(|path| display_path(root, path)),
            offset: args["offset"].as_u64().filter(|offset| *offset > 0),
            limit: args["limit"].as_u64().filter(|limit| *limit > 0),
        })
    }
}

fn display_path(root: &Path, raw: &str) -> Option<String> {
    if raw.len() > 4096
        || raw.chars().any(char::is_control)
        || raw.starts_with(['~', '@'])
        || raw.contains("://")
    {
        return None;
    }
    let path = Path::new(raw);
    let relative = if path.is_absolute() {
        path.strip_prefix(root).ok()?
    } else {
        path
    };
    let mut normalized = PathBuf::new();
    for component in relative.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(name) => {
                let lower = name.to_str()?.to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    ".git"
                        | ".secrets"
                        | ".ssh"
                        | ".aws"
                        | ".gnupg"
                        | ".npmrc"
                        | ".netrc"
                        | "node_modules"
                        | ".env"
                ) || lower.starts_with(".env.")
                    || [".key", ".pem", ".pfx", ".p12"]
                        .iter()
                        .any(|suffix| lower.ends_with(suffix))
                {
                    return None;
                }
                normalized.push(name);
            }
            _ => return None,
        }
    }
    normalized
        .to_str()
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
}

impl Engine {
    /// Prepare bundled helpers in a caller-owned private state directory.
    pub fn new(state: PathBuf, claude: PathBuf, claude_bridge: PathBuf) -> std::io::Result<Self> {
        use std::{fs, os::unix::fs::PermissionsExt};
        let state = state.canonicalize()?;
        let assets = state.join("provider-assets");
        if !assets.exists() {
            fs::create_dir(&assets)?;
        }
        fs::set_permissions(&assets, fs::Permissions::from_mode(0o700))?;
        for (name, source) in [
            ("connect.mjs", include_str!("../assets/connect.mjs")),
            ("guard.ts", include_str!("../assets/guard.ts")),
            ("mcp.mjs", include_str!("../assets/mcp.mjs")),
            ("mcp-manage.mjs", include_str!("../assets/mcp-manage.mjs")),
            ("mcp-session.mjs", include_str!("../assets/mcp-session.mjs")),
            ("context.ts", include_str!("../assets/context.ts")),
            (
                "image-attachments.mjs",
                include_str!("../assets/image-attachments.mjs"),
            ),
            ("assembly.mjs", include_str!("../assets/assembly.mjs")),
            ("claude-child.sh", include_str!("../assets/claude-child.sh")),
        ] {
            let output = assets.join(name);
            if fs::read_to_string(&output).as_deref().ok() != Some(source) {
                let temporary = output.with_extension("tmp");
                fs::write(&temporary, source)?;
                fs::rename(temporary, &output)?;
            }
        }
        fs::set_permissions(
            assets.join("claude-child.sh"),
            fs::Permissions::from_mode(0o700),
        )?;
        Ok(Self {
            sessions: state.join("pi-sessions"),
            assets,
            claude,
            claude_bridge,
            pi: None,
            capture_assembly: false,
        })
    }

    pub fn with_pi(mut self, pi: PiRuntime) -> Self {
        self.claude_bridge.clone_from(&pi.claude_bridge);
        self.pi = Some(pi);
        self
    }

    pub fn capture_context(mut self, enabled: bool) -> Self {
        self.capture_assembly = enabled;
        self
    }

    pub fn bundled_node(&self) -> Option<&Path> {
        self.pi.as_ref().map(|pi| pi.node.as_path())
    }

    /// Recover file metadata from a Pi transcript when both session IDs and the checkout match.
    pub fn saved_tool_activity(&self, dir: &Path, session: &str) -> Option<Vec<SavedToolActivity>> {
        let suffix = format!("_{session}.jsonl");
        let mut files = fs::read_dir(&self.sessions)
            .ok()?
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.file_type().is_ok_and(|kind| kind.is_file())
                    && entry
                        .file_name()
                        .to_str()
                        .is_some_and(|name| name.ends_with(&suffix))
            });
        let entry = files.next()?;
        if files.next().is_some() || entry.metadata().ok()?.len() > 8 * 1024 * 1024 {
            return None;
        }
        let file = fs::File::open(entry.path()).ok()?;
        saved_tool_activity(
            std::io::BufReader::new(file.take(8 * 1024 * 1024)),
            dir,
            session,
        )
    }

    fn pi_command(&self) -> Command {
        if let Some(pi) = &self.pi {
            let mut command = self.command(&pi.node);
            command.arg(&pi.cli);
            command
        } else {
            self.command("pi")
        }
    }

    pub async fn supports_pi(&self) -> bool {
        tokio::time::timeout(
            Duration::from_secs(8),
            self.pi_command().arg("--version").output(),
        )
        .await
        .is_ok_and(|result| result.is_ok_and(|output| output.status.success()))
    }

    pub fn command(&self, executable: impl AsRef<Path>) -> Command {
        let mut cmd = Command::new(executable.as_ref());
        cmd.env_clear().kill_on_drop(true);
        for key in [
            "HOME",
            "PATH",
            "LANG",
            "LC_ALL",
            "TERM",
            "DISPLAY",
            "WAYLAND_DISPLAY",
            "XDG_RUNTIME_DIR",
            "DBUS_SESSION_BUS_ADDRESS",
            "WORKBENCH_PI_SDK",
        ] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        if let Some(node_bin) = self.bundled_node().and_then(Path::parent) {
            let inherited = env::var_os("PATH").unwrap_or_default();
            if let Ok(path) = env::join_paths(
                std::iter::once(node_bin.to_path_buf()).chain(env::split_paths(&inherited)),
            ) {
                cmd.env("PATH", path);
            }
        }
        cmd.env("PI_TELEMETRY", "0")
            .env("DISABLE_AUTOUPDATER", "1")
            .env("DISABLE_TELEMETRY", "1");
        cmd
    }

    pub fn pi_login(&self, operation: &str) -> Command {
        let mut command = self.command(self.bundled_node().unwrap_or_else(|| Path::new("node")));
        if let Some(pi) = &self.pi {
            command.env("WORKBENCH_PI_SDK", &pi.sdk);
        }
        command.arg(self.assets.join("connect.mjs")).arg(operation);
        command
    }

    fn mcp_environment(&self, command: &mut Command, mcp: McpSession<'_>) {
        if let Some(pi) = &self.pi {
            command.env("WORKBENCH_PI_SDK", &pi.sdk);
        }
        command
            .env("TILLER_MCP_HOME", mcp.home)
            .env("TILLER_MCP_OPERATION", mcp.operation);
    }

    pub fn mcp_manage(&self, mcp: McpSession<'_>) -> Command {
        let mut command = self.command(self.bundled_node().unwrap_or_else(|| Path::new("node")));
        self.mcp_environment(&mut command, mcp);
        command
            .arg(self.assets.join("mcp-manage.mjs"))
            .stdin(Stdio::null());
        command
    }

    pub async fn ready(&self, provider: &str) -> bool {
        let mut command = if provider == "Claude" {
            let mut cmd = self.command(&self.claude);
            cmd.args(["auth", "status", "--json"]);
            cmd
        } else {
            self.pi_login("status")
        };
        let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(8), command.output()).await
        else {
            return false;
        };
        let Ok(status) = serde_json::from_slice::<Value>(&out.stdout) else {
            return false;
        };
        if provider == "Claude" {
            status["loggedIn"] == true
                && status["authMethod"] == "claude.ai"
                && self.claude_bridge.is_file()
        } else {
            status["connected"] == true
        }
    }

    pub async fn call(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        edit: bool,
    ) -> Result<Response, String> {
        self.call_scoped(
            provider,
            dir,
            session,
            prompt,
            if edit {
                ToolAccess::Fixture
            } else {
                ToolAccess::None
            },
        )
        .await
    }

    pub async fn call_scoped(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
    ) -> Result<Response, String> {
        self.call_observed(provider, dir, session, prompt, access, |_| {})
            .await
    }

    pub async fn call_observed(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mut observe: impl FnMut(&str),
    ) -> Result<Response, String> {
        self.call_with_activity(provider, dir, session, prompt, access, |summary, _| {
            if let Some(summary) = summary {
                observe(summary);
            }
        })
        .await
    }

    pub async fn call_with_activity(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
    ) -> Result<Response, String> {
        self.call_reporting(
            provider,
            dir,
            session,
            prompt,
            access,
            None,
            observe,
            |_| {},
        )
        .await
    }

    pub async fn call_streaming(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, String> {
        self.call_reporting(
            provider,
            dir,
            session,
            prompt,
            access,
            None,
            |_, _| {},
            delta,
        )
        .await
    }

    pub async fn call_reporting(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, String> {
        self.call_classified(provider, dir, session, prompt, access, mcp, observe, delta)
            .await
            .map_err(|problem| problem.to_string())
    }

    pub async fn call_classified(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        self.call_with_images(
            provider,
            dir,
            session,
            prompt,
            access,
            mcp,
            &[],
            observe,
            delta,
        )
        .await
    }

    pub async fn call_with_images(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        mut observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        mut delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        if !self.ready(provider).await {
            return Err(format!("{provider} needs a subscription sign-in.").into());
        }
        let mut command = self.pi_command();
        let (namespace, selected_model) = if provider == "Claude" {
            command.arg("--extension").arg(&self.claude_bridge);
            command
                .env("CLAUDE_CODE_PI_BIN", self.assets.join("claude-child.sh"))
                .env("WORKBENCH_CLAUDE_EXEC", &self.claude);
            (
                "claude-code-cli",
                env::var("WORKBENCH_CLAUDE_MODEL").unwrap_or_else(|_| "haiku".into()),
            )
        } else {
            (
                "openai-codex",
                env::var("WORKBENCH_GPT_MODEL").unwrap_or_else(|_| "gpt-6-sol".into()),
            )
        };
        command
            .args([
                "--provider",
                namespace,
                "--model",
                &selected_model,
                "--no-approve",
                "--no-context-files",
                "--no-mcp",
                "--no-extensions",
                "--no-skills",
                "--no-prompt-templates",
                "--mode",
                "json",
                "--print",
            ])
            .arg("--session-dir")
            .arg(&self.sessions)
            .args(["--session-id", session, "--extension"])
            .arg(self.assets.join("context.ts"));
        if self.capture_assembly {
            command.env("TILLER_CAPTURE_ASSEMBLY", "1");
            if let Some(pi) = &self.pi {
                command.env("WORKBENCH_PI_SDK", &pi.sdk);
            }
        } else {
            command.env_remove("TILLER_CAPTURE_ASSEMBLY");
        }
        let has_mcp = mcp.is_some();
        if let Some(mcp) = mcp {
            self.mcp_environment(&mut command, mcp);
            command.env("TILLER_ALLOW_MCP", "1");
            command
                .arg("--extension")
                .arg(self.assets.join("mcp-session.mjs"));
        }
        match access {
            ToolAccess::None => {
                if has_mcp {
                    command.args(["--no-builtin-tools", "--tools", "mcp__*"]);
                } else {
                    command.arg("--no-tools");
                }
            }
            scope => {
                let (scope, tools) = match scope {
                    ToolAccess::Fixture => ("fixture", "read,edit,write"),
                    ToolAccess::Project => ("project", "read,edit,write"),
                    ToolAccess::ReadOnly => ("review", "read"),
                    ToolAccess::None => unreachable!(),
                };
                let tools = if has_mcp {
                    format!("{tools},mcp__*")
                } else {
                    tools.to_owned()
                };
                command
                    .env("TILLER_TOOL_ACCESS", scope)
                    .env(
                        "TILLER_PRIVATE_STATE",
                        self.assets.parent().expect("assets inside state"),
                    )
                    .args(["--tools", &tools, "--extension"])
                    .arg(self.assets.join("guard.ts"));
            }
        }
        // Leave headroom below Linux's limit for a single argument. The frame
        // keeps whitespace intact when Pi trims the piped input before hooks.
        let framed_stdin = prompt.len() >= 96 * 1024 || prompt.contains('\0');
        let literal_at = !framed_stdin && prompt.starts_with('@');
        if !images.is_empty() || literal_at || framed_stdin {
            let encoded =
                serde_json::to_string(images).map_err(|_| "Could not stage image attachments.")?;
            command
                .env("TILLER_IMAGES", encoded)
                .arg("--extension")
                .arg(self.assets.join("image-attachments.mjs"));
            if literal_at {
                command.env("TILLER_LITERAL_AT", "1");
            }
            if framed_stdin {
                command.env("TILLER_FRAMED_STDIN", "1");
            }
        }
        // Pi treats a positional argument starting with @ as a file. Restore the
        // exact prompt in the input hook after Pi has parsed the arguments.
        let prompt = if literal_at {
            std::borrow::Cow::Owned(format!(" {prompt}"))
        } else {
            std::borrow::Cow::Borrowed(prompt)
        };
        command
            .current_dir(dir)
            .arg("--")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if framed_stdin {
            command.stdin(Stdio::piped());
        } else {
            command.arg(prompt.as_ref()).stdin(Stdio::null());
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("Provider process could not start ({:?}).", e.kind()))?;
        let stdout = child.stdout.take().ok_or("Could not read Pi output.")?;
        let stderr = child
            .stderr
            .take()
            .ok_or("Could not read Pi diagnostics.")?;
        let stdin = child.stdin.take();
        tokio::time::timeout(Duration::from_secs(115), async {
            let send_prompt = async {
                if let Some(mut stdin) = stdin {
                    stdin.write_all(b".").await?;
                    stdin.write_all(prompt.as_bytes()).await?;
                    stdin.write_all(b".").await?;
                }
                Ok::<_, std::io::Error>(())
            };
            let read_turn = async {
                let mut lines = BufReader::new(stdout).lines();
                let mut result = PiEvents::default();
                while let Some(line) = lines
                    .next_line()
                    .await
                    .map_err(|_| "Could not read Pi output.")?
                {
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if let Some(text) = assistant_delta(&value) {
                            delta(Some(text));
                        } else if value["type"] == "agent_end" && value["willRetry"] == true {
                            delta(None);
                        }
                        let summary = result.record(&value);
                        let tool = ToolEvent::parse(&value, dir);
                        if summary.is_some() || tool.is_some() {
                            observe(summary, tool);
                        }
                    }
                }
                let success = child
                    .wait()
                    .await
                    .map_err(|_| "Pi process did not exit cleanly.")?
                    .success();
                Ok::<_, TurnError>((result, success))
            };
            let read_context = async {
                let mut lines = BufReader::new(stderr).lines();
                let mut context = None;
                let mut assembly = Vec::new();
                let mut attached = 0usize;
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(count) = line.strip_prefix("TILLER_IMAGES_ATTACHED ") {
                        attached = count.parse::<usize>().unwrap_or_default();
                    } else if let Some(record) = line.strip_prefix("TILLER_CONTEXT ") {
                        if let Ok(report) = serde_json::from_str::<ContextUsage>(record) {
                            context = Some(report);
                        }
                    } else if self.capture_assembly
                        && let Some(record) = line.strip_prefix("TILLER_PI_ASSEMBLY ")
                        && record.len() <= 512 * 1024
                        && let Ok(request) = serde_json::from_str::<PiRequest>(record)
                        && request
                            .model
                            .as_ref()
                            .is_none_or(|model| model.len() <= 200)
                        && request
                            .provider
                            .as_ref()
                            .is_none_or(|provider| provider.len() <= 200)
                        && request.messages.len() <= 101
                        && request
                            .messages
                            .iter()
                            .map(|entry| entry.text.len())
                            .sum::<usize>()
                            <= 48 * 1024
                        && assembly
                            .last()
                            .is_none_or(|previous: &PiRequest| previous.request < request.request)
                    {
                        // Retain the first request and the latest seven of this logical turn.
                        if assembly.len() == 8 {
                            assembly.remove(1);
                        }
                        assembly.push(request);
                    }
                }
                (context, assembly, attached)
            };
            let (turn, (context, assembly, attached), sent) =
                tokio::join!(read_turn, read_context, send_prompt);
            let (turn, success) = turn?;
            if attached != images.len() {
                return Err("Pi did not confirm the approved images. Choose an image-capable model and retry.".into());
            }
            let mut response = turn.finish(success, context)?;
            sent.map_err(|_| "Could not send the complete prompt to Pi.")?;
            response.assembly = assembly;
            Ok(response)
        })
        .await
        .map_err(|_| TurnError::from("Provider call timed out."))?
    }
}

fn saved_tool_activity(
    input: impl BufRead,
    dir: &Path,
    session: &str,
) -> Option<Vec<SavedToolActivity>> {
    let mut lines = input.lines();
    let first: Value = serde_json::from_str(&lines.next()?.ok()?).ok()?;
    if first["type"] != "session"
        || first["id"] != session
        || Path::new(first["cwd"].as_str()?) != dir
    {
        return None;
    }
    let mut pending = HashMap::new();
    let mut activity = Vec::new();
    for line in lines {
        let entry: Value = serde_json::from_str(&line.ok()?).ok()?;
        if entry["type"] != "message" {
            continue;
        }
        let message = &entry["message"];
        match message["role"].as_str() {
            Some("assistant") => {
                let model = match message["provider"].as_str() {
                    Some("openai-codex") => "GPT",
                    Some("claude-code-cli") => "Claude",
                    _ => continue,
                };
                for call in message["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|call| call["type"] == "toolCall")
                {
                    let id = call["id"].as_str()?;
                    let Some(tool) = call["name"].as_str().and_then(file_tool) else {
                        continue;
                    };
                    pending.insert(
                        id.to_owned(),
                        SavedToolActivity {
                            path: call["arguments"]["path"]
                                .as_str()
                                .and_then(|path| display_path(dir, path)),
                            tool,
                            model,
                            offset: call["arguments"]["offset"]
                                .as_u64()
                                .filter(|offset| *offset > 0),
                            limit: call["arguments"]["limit"]
                                .as_u64()
                                .filter(|limit| *limit > 0),
                            timestamp: None,
                            failed: false,
                        },
                    );
                }
            }
            Some("toolResult") => {
                if let Some(mut tool) = pending.remove(message["toolCallId"].as_str()?) {
                    if message["toolName"] != tool.tool {
                        return None;
                    }
                    tool.timestamp = message["timestamp"].as_u64();
                    tool.failed = message["isError"] == true;
                    activity.push(tool);
                }
            }
            _ => {}
        }
    }
    Some(activity)
}

fn assistant_delta(value: &Value) -> Option<&str> {
    let event = &value["assistantMessageEvent"];
    // Pi's JSON mode validates the assistant role and omits the full message.
    if value["type"] == "message_update" && event["type"] == "text_delta" {
        event["delta"].as_str()
    } else {
        None
    }
}

fn provider_usage_limit(message: &Value) -> bool {
    let Some(error) = message["errorMessage"].as_str() else {
        return false;
    };
    let error = error.trim().to_ascii_lowercase();
    match message["provider"].as_str() {
        Some("openai-codex") => {
            error.starts_with("you have hit your chatgpt usage limit")
                || error.starts_with("http 429 ")
                || error.starts_with("429 too many requests")
        }
        Some("claude-code-cli") => {
            let error = error.strip_prefix("claude-code-pi: ").unwrap_or(&error);
            let error = error
                .strip_prefix("error_during_execution: ")
                .unwrap_or(error);
            error.starts_with("you've hit your limit")
                || error.starts_with("you have hit your limit")
                || error.starts_with("you've reached your usage limit")
                || error.starts_with("api error: 429")
        }
        _ => false,
    }
}

#[derive(Default)]
struct PiEvents {
    events: Vec<String>,
    final_text: Option<String>,
    settled: bool,
    provider_failure: bool,
    usage_limit: bool,
    connector_started: bool,
    response_usage: Option<ResponseUsage>,
    turn_usage: Option<ResponseUsage>,
    compaction_usage: Option<ResponseUsage>,
    compactions: u64,
}

impl PiEvents {
    fn record(&mut self, value: &Value) -> Option<&str> {
        match value["type"].as_str() {
            Some("tool_execution_start" | "tool_execution_end")
                if value["toolName"]
                    .as_str()
                    .is_some_and(|name| name.starts_with("mcp__")) =>
            {
                self.connector_started = true;
            }
            Some("message_end") if value["message"]["role"] == "assistant" => {
                if let Some(usage) = ResponseUsage::parse(&value["message"]) {
                    self.turn_usage
                        .get_or_insert_with(ResponseUsage::default)
                        .add(usage);
                }
            }
            Some("tool_execution_end") => {
                let name = value["toolName"].as_str()?;
                self.events.push(format!(
                    "Pi tool: {name}{}",
                    if value["isError"] == true {
                        " (failed)"
                    } else {
                        ""
                    }
                ));
                return self.events.last().map(String::as_str);
            }
            Some("agent_end") if value["willRetry"] != true => {
                if let Some(message) = value["messages"]
                    .as_array()
                    .and_then(|items| items.iter().rev().find(|msg| msg["role"] == "assistant"))
                {
                    self.provider_failure =
                        matches!(message["stopReason"].as_str(), Some("error" | "aborted"));
                    self.usage_limit =
                        message["stopReason"] == "error" && provider_usage_limit(message);
                    self.response_usage = ResponseUsage::parse(message);
                    self.final_text = message["content"].as_array().map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("\n")
                    });
                }
            }
            Some("agent_settled") => self.settled = value["aborted"] != true,
            Some("compaction_end") if value["aborted"] != true && !value["result"].is_null() => {
                self.compactions += 1;
                if let Some(usage) = ResponseUsage::parse(&value["result"]) {
                    self.compaction_usage
                        .get_or_insert_with(ResponseUsage::default)
                        .add(usage);
                }
            }
            _ => {}
        }
        None
    }
    fn finish(
        self,
        success: bool,
        mut context: Option<ContextUsage>,
    ) -> Result<Response, TurnError> {
        let mut token_use = self.turn_usage.or(self.response_usage);
        if let Some(usage) = self.compaction_usage {
            token_use
                .get_or_insert_with(ResponseUsage::default)
                .add(usage);
        }
        let metered_tokens = token_use.as_ref().map(ResponseUsage::total);
        if self.settled && self.usage_limit {
            return Err(TurnError::Limit {
                connector_started: self.connector_started,
                metered_tokens,
            });
        }
        if !success || !self.settled || self.provider_failure {
            return Err(TurnError::Other {
                message:"Pi did not complete the provider turn. Check the subscription connection and configured model.".into(),
                metered_tokens,
            });
        }
        let text = self
            .final_text
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| TurnError::Other {
                message: "Pi returned no final answer.".into(),
                metered_tokens,
            })?;
        if let Some(usage) = &mut context {
            usage.turn_usage = token_use;
            usage.compactions = self.compactions;
        }
        Ok(Response {
            text,
            events: self.events,
            context,
            metered_tokens,
            assembly: Vec::new(),
        })
    }
}

#[cfg(test)]
fn parse_pi_response(output: &[u8], success: bool) -> Result<Response, String> {
    let mut result = PiEvents::default();
    for line in String::from_utf8_lossy(output).lines() {
        if let Ok(value) = serde_json::from_str::<Value>(line) {
            result.record(&value);
        }
    }
    result
        .finish(success, None)
        .map_err(|problem| problem.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        ContextUsage, PiEvents, ToolEvent, assistant_delta, parse_pi_response, saved_tool_activity,
    };
    use std::path::Path;

    #[test]
    fn tool_activity_reports_safe_paths() {
        let root = Path::new("/tmp/tiller-checkout");
        let started = serde_json::json!({"type":"tool_execution_start","toolCallId":"one","toolName":"read","args":{"path":"/tmp/tiller-checkout/src/lib.rs","offset":15,"limit":8,"content":"private"}});
        let finished = serde_json::json!({"type":"tool_execution_end","toolCallId":"one","toolName":"read","isError":false,"durationMs":19,"result":{"content":"secret"}});
        assert!(
            matches!(ToolEvent::parse(&started, root), Some(ToolEvent::Started { path: Some(path), offset: Some(15), limit: Some(8), .. }) if path == "src/lib.rs")
        );
        assert!(matches!(
            ToolEvent::parse(&finished, root),
            Some(ToolEvent::Finished {
                failed: false,
                duration_ms: Some(19),
                ..
            })
        ));
        for path in [
            "/home/user/private",
            "../escape",
            "src/.env",
            "src/.git/config",
            "creds/key.pem",
        ] {
            let mut event = started.clone();
            event["args"]["path"] = path.into();
            assert!(matches!(
                ToolEvent::parse(&event, root),
                Some(ToolEvent::Started { path: None, .. })
            ));
        }
    }

    #[test]
    fn saved_tool_logs_recover_only_matching_session_metadata() {
        let lines = br#"{"type":"session","id":"one","cwd":"/tmp/tiller-checkout"}
{"type":"message","message":{"role":"assistant","provider":"openai-codex","content":[{"type":"toolCall","id":"a","name":"read","arguments":{"path":"src/main.rs","offset":4}}]}}
{"type":"message","message":{"role":"toolResult","toolCallId":"a","toolName":"read","timestamp":1796212800000,"isError":false,"content":[{"type":"text","text":"private file body"}]}}
"#;
        let root = Path::new("/tmp/tiller-checkout");
        let tools = saved_tool_activity(&lines[..], root, "one").unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].path.as_deref(), Some("src/main.rs"));
        assert_eq!(tools[0].model, "GPT");
        assert_eq!(tools[0].offset, Some(4));
        assert_eq!(tools[0].timestamp, Some(1796212800000));
        assert!(!tools[0].failed);
        assert!(saved_tool_activity(&lines[..], root, "another").is_none());
        assert!(saved_tool_activity(&lines[..], Path::new("/tmp/other"), "one").is_none());
    }

    #[test]
    fn live_reply_selects_assistant_text_deltas_only() {
        let mut event = serde_json::json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"part"}});
        assert_eq!(assistant_delta(&event), Some("part"));
        event["assistantMessageEvent"]["type"] = "thinking_delta".into();
        assert_eq!(assistant_delta(&event), None);
        event["assistantMessageEvent"]["type"] = "text_delta".into();
        event["type"] = "tool_execution_end".into();
        assert_eq!(assistant_delta(&event), None);
    }

    #[test]
    fn pi_distinguishes_provider_limits_from_final_assistant_text() {
        let cases = [
            (
                "openai-codex",
                "error",
                "You have hit your ChatGPT usage limit (plus plan). Try again in ~15 min.",
                true,
            ),
            ("openai-codex", "error", "HTTP 429 Too Many Requests", true),
            (
                "claude-code-cli",
                "error",
                "claude-code-pi: You've hit your limit · resets 5pm",
                true,
            ),
            (
                "claude-code-cli",
                "error",
                "claude-code-pi: error_during_execution: API Error: 429 Too Many Requests",
                true,
            ),
            (
                "claude-code-cli",
                "error",
                "claude-code-pi: Invalid model, see rate limit documentation",
                false,
            ),
            (
                "openai-codex",
                "stop",
                "You have hit your ChatGPT usage limit.",
                false,
            ),
            (
                "openai-codex",
                "aborted",
                "HTTP 429 Too Many Requests",
                false,
            ),
        ];
        for (provider, reason, message, is_limit) in cases {
            let mut events = PiEvents::default();
            events.record(&serde_json::json!({"type":"agent_end","messages":[{
                "role":"assistant","provider":provider,"stopReason":reason,"errorMessage":message,
                "content":[{"text":"Final reply"}]
            }]}));
            events.record(&serde_json::json!({"type":"agent_settled"}));
            let result = events.finish(true, None);
            let label = result.err().map(|problem| problem.to_string());
            assert_eq!(
                label.as_deref() == Some("The subscription provider reported a usage limit."),
                is_limit,
                "{provider}: {message}"
            );
        }
    }

    #[test]
    fn reports_tokens_even_if_a_later_assistant_exchange_fails() {
        let mut events = PiEvents::default();
        events.record(&serde_json::json!({"type":"message_end","message":{
            "role":"assistant","usage":{"input":10,"output":2,"cacheRead":13,"cacheWrite":1}
        }}));
        events.record(&serde_json::json!({"type":"compaction_end","result":{
            "usage":{"input":12,"output":4,"cacheRead":0,"cacheWrite":0}
        }}));
        events.record(&serde_json::json!({"type":"agent_end","messages":[{
            "role":"assistant","provider":"openai-codex","stopReason":"error","errorMessage":"Invalid model"
        }]}));
        events.record(&serde_json::json!({"type":"agent_settled"}));
        assert_eq!(
            events.finish(true, None).err().unwrap().metered_tokens(),
            Some(42)
        );
    }

    #[test]
    fn context_meter_keeps_occupancy_and_accumulated_turn_usage_separate() {
        let mut events = PiEvents::default();
        for event in [
            serde_json::json!({"type":"message_end","message":{"role":"assistant","usage":{"input":150,"output":3,"cacheRead":100,"cacheWrite":0}}}),
            serde_json::json!({"type":"message_end","message":{"role":"assistant","usage":{"input":12,"output":7,"cacheRead":250,"cacheWrite":3}}}),
            serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Done."}],"usage":{"input":12,"output":7,"cacheRead":250,"cacheWrite":3}}]}),
            serde_json::json!({"type":"compaction_end","aborted":false,"result":{"summary":"local summary"}}),
            serde_json::json!({"type":"agent_settled","aborted":false}),
        ] {
            events.record(&event);
        }
        let context:ContextUsage=serde_json::from_value(serde_json::json!({
            "model":"gpt-test","provider":"openai-codex","context_tokens":null,"context_window":272000,"resumed":true
        })).unwrap();
        let context = events.finish(true, Some(context)).unwrap().context.unwrap();
        assert_eq!(context.context_tokens, None);
        assert_eq!(context.compactions, 1);
        let usage = context.turn_usage.unwrap();
        assert_eq!(
            (
                usage.input,
                usage.output,
                usage.cache_read,
                usage.cache_write
            ),
            (162, 10, 350, 3)
        );
    }

    #[test]
    fn cli_exit_zero_does_not_hide_provider_errors() {
        let response = br#"{"type":"agent_end","messages":[{"role":"assistant","stopReason":"error","content":[]}]}
{"type":"agent_settled","aborted":false}"#;
        assert!(parse_pi_response(response, true).is_err());
    }

    #[test]
    fn settled_answer_is_extracted_without_system_messages() {
        let response = br#"{"type":"agent_end","messages":[{"role":"system","content":"private"},{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Done."}]}]}
{"type":"agent_settled","aborted":false}"#;
        assert_eq!(parse_pi_response(response, true).unwrap().text, "Done.");
    }
}

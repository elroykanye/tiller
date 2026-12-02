use serde_json::Value;
use std::{
    env,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

pub struct Engine {
    sessions: PathBuf,
    assets: PathBuf,
    pub claude: PathBuf,
    pub claude_bridge: PathBuf,
    pi: Option<PiRuntime>,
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

pub struct Response {
    pub text: String,
    pub events: Vec<String>,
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

impl ToolEvent {
    fn parse(value: &Value, root: &Path) -> Option<Self> {
        let event = value["type"].as_str()?;
        if !matches!(event, "tool_execution_start" | "tool_execution_end") {
            return None;
        }
        let id = value["toolCallId"].as_str()?.to_owned();
        let tool = match value["toolName"].as_str()? {
            "read" => "read",
            "edit" => "edit",
            "write" => "write",
            _ => return None,
        };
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
        })
    }

    pub fn with_pi(mut self, pi: PiRuntime) -> Self {
        self.claude_bridge.clone_from(&pi.claude_bridge);
        self.pi = Some(pi);
        self
    }

    pub fn bundled_node(&self) -> Option<&Path> {
        self.pi.as_ref().map(|pi| pi.node.as_path())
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
        mut observe: impl FnMut(Option<&str>, Option<ToolEvent>),
    ) -> Result<Response, String> {
        if !self.ready(provider).await {
            return Err(format!("{provider} needs a subscription sign-in."));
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
            .args(["--session-id", session]);
        match access {
            ToolAccess::None => {
                command.arg("--no-tools");
            }
            scope => {
                let (scope, tools) = match scope {
                    ToolAccess::Fixture => ("fixture", "read,edit,write"),
                    ToolAccess::Project => ("project", "read,edit,write"),
                    ToolAccess::ReadOnly => ("review", "read"),
                    ToolAccess::None => unreachable!(),
                };
                command
                    .env("TILLER_TOOL_ACCESS", scope)
                    .args(["--tools", tools, "--extension"])
                    .arg(self.assets.join("guard.ts"));
            }
        }
        command
            .current_dir(dir)
            .arg("--")
            .arg(prompt)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .stdin(Stdio::null());
        let mut child = command
            .spawn()
            .map_err(|e| format!("Provider process could not start ({:?}).", e.kind()))?;
        let stdout = child.stdout.take().ok_or("Could not read Pi output.")?;
        tokio::time::timeout(Duration::from_secs(115), async {
            let mut lines = BufReader::new(stdout).lines();
            let mut result = PiEvents::default();
            while let Some(line) = lines
                .next_line()
                .await
                .map_err(|_| "Could not read Pi output.")?
            {
                if let Ok(value) = serde_json::from_str::<Value>(&line) {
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
            result.finish(success)
        })
        .await
        .map_err(|_| "Provider call timed out.".to_string())?
    }
}

#[derive(Default)]
struct PiEvents {
    events: Vec<String>,
    final_text: Option<String>,
    settled: bool,
    provider_failure: bool,
}

impl PiEvents {
    fn record(&mut self, value: &Value) -> Option<&str> {
        match value["type"].as_str() {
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
            _ => {}
        }
        None
    }
    fn finish(self, success: bool) -> Result<Response, String> {
        if !success || !self.settled || self.provider_failure {
            return Err("Pi did not complete the provider turn. Check the subscription connection and configured model.".into());
        }
        let text = self
            .final_text
            .filter(|text| !text.trim().is_empty())
            .ok_or("Pi returned no final answer.")?;
        Ok(Response {
            text,
            events: self.events,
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
    result.finish(success)
}

#[cfg(test)]
mod tests {
    use super::{ToolEvent, parse_pi_response};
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

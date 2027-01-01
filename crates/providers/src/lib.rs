pub mod attempt_supervisor;
#[cfg(target_os = "linux")]
mod review_namespace;
mod file_stamp;
mod harness_settings;
pub mod live_steps;
pub use harness_settings::{HarnessSettings, RoutingMode};

mod pi_runtime_controls;
pub use pi_runtime_controls::{
    LivePiInput, PackageAction, PiCacheActivity, PiInventory, PiPendingInput, PiRetryStatus, PiRpc,
    PiStopError, PiStopFailure, ProjectTrust, RuntimeOptions,
};

mod pi_settings;
mod pi_worker;
mod project_config_paths;
#[cfg(windows)]
mod solo_windows;
pub use pi_settings::{PiModelProfile, PiModelProfiles, PiSettings, Thinking};

/// Metadata revision for change detection on Windows, including the filesystem change time.
#[cfg(windows)]
pub fn filesystem_change_stamp(path: &std::path::Path) -> Option<String> {
    file_stamp::FileStamp::read(path).map(|stamp| format!("{stamp:?}"))
}

use pi_worker::{PiWorker, WORKFLOW_FILE, WorkerKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    collections::{HashMap, HashSet},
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

/// How long a model catalog read from Pi is reused before it is read again.
const MODEL_CATALOG_FRESH: Duration = Duration::from_secs(60);

fn node_import_specifier(path: &Path) -> Result<std::ffi::OsString, String> {
    #[cfg(unix)]
    {
        Ok(path.as_os_str().to_owned())
    }
    #[cfg(windows)]
    {
        url::Url::from_file_path(path)
            .map(|url| url.as_str().into())
            .map_err(|_| "Could not resolve the Pi preload path.".into())
    }
}

#[cfg(all(feature = "test-supervisor", not(debug_assertions)))]
compile_error!("The test supervisor feature requires debug assertions");

pub struct Engine {
    sessions: PathBuf,
    assets: PathBuf,
    #[cfg(windows)]
    _assets_guard: Vec<std::os::windows::io::OwnedHandle>,
    pub claude: PathBuf,
    pub claude_bridge: PathBuf,
    pi: Option<PiRuntime>,
    capture_assembly: bool,
    runtime_options: std::sync::Mutex<RuntimeOptions>,
    pi_inventories: std::sync::Arc<std::sync::Mutex<HashMap<PathBuf, PiInventory>>>,
    pi_cache_updates: std::sync::Arc<tokio::sync::watch::Sender<u64>>,
    pi_workers: std::sync::Arc<std::sync::Mutex<pi_worker::WorkerPool>>,
    pi_project_trust: std::sync::Mutex<HashMap<PathBuf, ProjectTrust>>,
    live_pi: std::sync::Mutex<HashMap<String, pi_runtime_controls::LivePiSlot>>,
    pi_package_jobs: tokio::sync::Mutex<()>,
    model_cache: std::sync::Mutex<Option<(std::time::Instant, SubscriptionModels)>>,
    /// One catalog read at a time; callers arriving meanwhile wait for it and share its result.
    model_refresh: tokio::sync::Mutex<()>,
    /// Moved by every forget_models: a read that began under an older value does not store its result.
    model_generation: std::sync::atomic::AtomicU64,
    /// Provider API keys from the keyring, held in memory and handed to each Pi launch on fd 3 (never env or files).
    provider_keys: std::sync::Mutex<std::collections::BTreeMap<String, String>>,
    /// Opens the pipe those keys travel through; tests replace it to make delivery fail.
    key_pipe: fn() -> std::io::Result<(std::io::PipeReader, std::io::PipeWriter)>,
    #[cfg(feature = "test-supervisor")]
    test_supervisor: std::sync::Mutex<Option<PathBuf>>,
    settings: std::sync::Mutex<PiSettings>,
    harness: std::sync::Mutex<HarnessSettings>,
}

const KEYS_NOT_PASSED: &str = "Tiller could not pass the saved provider keys to Pi, so Pi was not started. Try again, or restart Tiller if it keeps happening.";
const KEYS_NEED_BUNDLED_PI: &str = "Saved provider keys work only with the Pi that comes with Tiller, so Pi was not started. Remove the provider keys or reinstall Tiller.";

/// Absolute paths to the private Pi installation supplied by a desktop host.
pub struct PiRuntime {
    pub node: PathBuf,
    pub cli: PathBuf,
    pub sdk: PathBuf,
    pub claude_bridge: PathBuf,
}

#[derive(Clone, Copy)]
pub enum ToolAccess {
    IndependentReview,
    Proposal,
    None,
    Fixture,
    Project,
    ReadOnly,
    Delegated,
    Routing,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PiProvider {
    pub id: String,
    pub name: String,
    pub accepts_key: bool,
    pub models: usize,
    pub available: usize,
}

#[derive(Clone, Serialize)]
pub struct SubscriptionModels {
    pub gpt: Vec<String>,
    pub claude: Vec<String>,
    pub default_gpt: String,
    pub default_claude: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub claude_problem: Option<&'static str>,
    pub context_labels: HashMap<String, String>,
    pub available: Vec<Value>,
}

impl SubscriptionModels {
    /// Pick only from Pi-reported IDs: requested, recommended, then Pi's provider default.
    pub fn resolve(
        &self,
        provider: &str,
        requested: Option<&str>,
        recommended: Option<&str>,
    ) -> Option<String> {
        let (choices, default) = match provider {
            "GPT" | "openai-codex" => (&self.gpt, &self.default_gpt),
            "Claude" | "claude-code-cli" => (&self.claude, &self.default_claude),
            other => {
                return [requested, recommended]
                    .into_iter()
                    .flatten()
                    .find(|id| {
                        self.available
                            .iter()
                            .any(|m| m["provider"] == other && m["id"] == *id)
                    })
                    .map(str::to_owned)
                    .or_else(|| {
                        self.available
                            .iter()
                            .find(|m| m["provider"] == other)
                            .and_then(|m| m["id"].as_str())
                            .map(str::to_owned)
                    });
            }
        };
        [requested, recommended, Some(default.as_str())]
            .into_iter()
            .flatten()
            .find(|id| !id.is_empty() && choices.iter().any(|choice| choice == id))
            .map(str::to_owned)
    }
}

pub struct ChatTools<'a> {
    pub socket: &'a Path,
    pub run_consultation: bool,
    pub review_edits: bool,
    pub can_start: bool,
    pub can_assign: bool,
    pub can_ask: bool,
    pub system_prompt: &'a str,
    pub model: Option<&'a str>,
    pub require_exact_model: bool,
}

fn enforce_requested_model(
    requested: Option<&str>,
    selected: &str,
    required: bool,
) -> Result<(), TurnError> {
    if required && requested != Some(selected) {
        return Err(TurnError::NotStarted {
            message: "The approved model is no longer available. No reply was started.".into(),
        });
    }
    Ok(())
}

#[test]
fn approved_model_never_silently_falls_back() {
    assert!(enforce_requested_model(Some("approved"), "approved", true).is_ok());
    assert!(matches!(
        enforce_requested_model(Some("approved"), "other", true),
        Err(TurnError::NotStarted { .. })
    ));
    assert!(enforce_requested_model(Some("preferred"), "other", false).is_ok());
}

pub struct McpSession<'a> {
    pub home: &'a Path,
    pub operation: &'a Path,
    pub key_socket: Option<&'a Path>,
    pub key_nonce: Option<&'a str>,
    pub pi_root: Option<&'a Path>,
    pub pi_trusted: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnError {
    NotStarted {
        message: String,
    },
    CleanupUnknown {
        metered_tokens: Option<u64>,
    },
    /// Local descendants exited, but the provider's terminal outcome is unknown.
    CleanedUnknown {
        message: String,
        metered_tokens: Option<u64>,
    },
    TerminalFailure {
        message: String,
        operation_id: String,
        entry_id: String,
        metered_tokens: Option<u64>,
        local_cleanup_verified: Option<bool>,
    },
    StopUnknown {
        metered_tokens: Option<u64>,
    },
    Aborted {
        metered_tokens: Option<u64>,
        partial: String,
        operation_id: String,
        entry_id: String,
        provider_group_exited: bool,
        local_cleanup_verified: Option<bool>,
    },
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
            Self::NotStarted { message } => out.write_str(message),
            Self::CleanupUnknown { .. } => out.write_str("Pi finished but local cleanup is not confirmed. Check the saved session before continuing."),
            Self::CleanedUnknown { message, .. } => out.write_str(message),
            Self::TerminalFailure { message, .. } => out.write_str(message),
            Self::StopUnknown { .. } => out.write_str("Pi did not establish the Stop outcome. Inspect the saved session before continuing."),
            Self::Aborted { .. } => out.write_str("Pi reported that the reply was aborted."),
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
            Self::NotStarted { .. } => None,
            Self::CleanupUnknown { metered_tokens } => *metered_tokens,
            Self::CleanedUnknown { metered_tokens, .. } => *metered_tokens,
            Self::TerminalFailure { metered_tokens, .. } => *metered_tokens,
            Self::StopUnknown { metered_tokens } => *metered_tokens,
            Self::Aborted { metered_tokens, .. }
            | Self::Limit { metered_tokens, .. }
            | Self::Other { metered_tokens, .. } => *metered_tokens,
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
    /// Present only for a provider-owned, persisted and settled Pi operation.
    pub terminal: Option<ProviderTerminal>,
    pub events: Vec<String>,
    pub context: Option<ContextUsage>,
    pub metered_tokens: Option<u64>,
    pub assembly: Vec<PiRequest>,
}

pub struct ProviderTerminal {
    pub operation_id: String,
    pub entry_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiRequest {
    pub request: usize,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub messages: Vec<PiMessage>,
    pub omitted_messages: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observations: Option<PiRequestObservations>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiRequestObservations {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_settings: Option<ObservedPiSettings>,
    pub rule_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_text: Option<Vec<PiRuleText>>,
    pub advertised_skills: Vec<String>,
    pub read_skills: Vec<String>,
    pub active_tools: Vec<String>,
    pub completed_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declared_tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub called_tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed_tools: Option<Vec<String>>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiRuleText {
    pub path: String,
    pub text: String,
    pub digest: String,
    pub truncated: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct PiMessage {
    pub role: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ObservedPiSettings {
    pub compaction_enabled: bool,
    pub reserve_tokens: u64,
    pub keep_recent_tokens: u64,
    pub retry_enabled: bool,
    pub max_retries: u64,
    pub base_delay_ms: u64,
    pub max_agent_delay_ms: u64,
    pub provider_retries: Option<u64>,
    pub provider_timeout_ms: Option<u64>,
    pub max_provider_delay_ms: Option<u64>,
    pub cache_warming: pi_runtime_controls::CacheWarming,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ContextUsage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runtime_settings: Option<ObservedPiSettings>,
    pub model: String,
    pub provider: String,
    pub context_window: Option<u64>,
    pub context_tokens: Option<u64>,
    pub resumed: bool,
    #[serde(default)]
    pub worker_reused: bool,
    #[serde(default)]
    pub compactions: u64,
    #[serde(default)]
    pub turn_usage: Option<ResponseUsage>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub capture_id: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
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

#[derive(Default)]
struct TurnCacheMeter {
    streaming: HashSet<String>,
    usage: Option<ResponseUsage>,
}

impl TurnCacheMeter {
    fn record(&mut self, event: &Value) {
        let Some(id) = event["refresh_id"].as_str().filter(|id| id.len() == 36) else {
            return;
        };
        match event["refresh"].as_str() {
            Some("started") if event["phase"] == "streaming" && self.streaming.len() < 8 => {
                self.streaming.insert(id.to_owned());
            }
            Some("completed" | "unconfirmed") if self.streaming.remove(id) => {
                if event["refresh"] == "completed"
                    && let Some(usage) = ResponseUsage::parse(event)
                {
                    self.usage
                        .get_or_insert_with(ResponseUsage::default)
                        .add(usage);
                }
            }
            _ => {}
        }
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
    pub model: String,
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

/// Return a safe, project-relative path for displaying a Pi file operation.
pub fn display_path(root: &Path, raw: &str) -> Option<String> {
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
                        | ".elivo-secrets"
                        | ".credentials"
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

/// A byte Pi's model ids use. "@" and "~" occur in real ones: "@cf/google/gemma-4-26b-a4b-it", "~google/gemini-pro-latest".
pub fn model_id_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"._-/:@~".contains(&byte)
}
pub fn valid_model_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 160 && id.bytes().all(model_id_byte)
}

fn agent_model(directory: &Path, provider: &str) -> Result<Option<String>, String> {
    let bytes = match std::fs::read(directory.join("agent-model.json")) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    let (saved_provider, model): (String, String) =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid saved agent model")?;
    if saved_provider != provider {
        return Ok(None);
    }
    if !valid_model_id(&model) {
        return Err("Invalid saved agent model".into());
    }
    Ok(Some(model))
}

fn review_model(directory: &Path, provider: &str, saved: Option<&str>) -> Result<bool, String> {
    let bytes = match std::fs::read(directory.join("team-review.json")) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.to_string()),
    };
    let scope: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "Invalid review scope")?;
    if let Some(expected) = scope.get("exactModel").filter(|value| !value.is_null()) {
        let expected = expected.as_str().filter(|value| valid_model_id(value)).ok_or("Invalid approved review model")?;
        if scope["exactProvider"] != provider || saved != Some(expected) { return Err("The approved review model is unavailable. No reply was started.".into()); }
        return Ok(true);
    }
    Ok(matches!(provider.to_ascii_lowercase().as_str(), "opencode-go" | "opencode_go" | "opencodego"))
}

#[test]
fn approved_team_review_cannot_fall_back_or_lose_its_model() {
    let temp = tempfile::tempdir().unwrap();
    std::fs::write(temp.path().join("team-review.json"), r#"{"exactModel":"approved","exactProvider":"claude-code-cli"}"#).unwrap();
    assert_eq!(review_model(temp.path(), "claude-code-cli", Some("approved")), Ok(true));
    assert!(review_model(temp.path(), "claude-code-cli", Some("different")).is_err());
    assert!(review_model(temp.path(), "claude-code-cli", None).is_err());
    assert!(review_model(temp.path(), "openai-codex", Some("approved")).is_err());
    assert!(enforce_requested_model(Some("approved"), "fallback", true).is_err());
    std::fs::write(temp.path().join("team-review.json"), "{}").unwrap();
    assert_eq!(review_model(temp.path(), "Claude", None), Ok(false));
}

const SESSION_READ_TOOLS: &[&str] = &[
    "script_list",
    "pa_status",
    "pa_team_details",
    "pa_message",
    "pa_team_templates",
    "pa_recommend_team",
    "team_status",
    "team_contact",
    "team_handover",
    "team_plan",
    "team_action",
    "team_review",
    "team_finish",
    "team_message",
    "team_decide",
    "review_record",
    "public_page",
    "inspect_project",
    "project_roots",
    "continue_lane",
    "list_agents",
    "cron_list",
    "background_list",
    "background_output",
    "pace_loop",
    "read_memory",
    "external_inbox",
    "notebook_list",
    "artifact_list",
    "artifact_open",
    "watch_list",
    "verdict_show",
    "version_reservations",
    "cluster_inventory",
];
pub const PROJECT_MOUNTS: &str = include_str!("../assets/project_mounts.py");

/// Resolve the standard npm-installed Windows shim without running a batch file.
#[cfg(windows)]
pub fn windows_claude_npm_script(shim: &Path) -> Option<PathBuf> {
    if !shim
        .file_name()?
        .to_str()?
        .eq_ignore_ascii_case("claude.cmd")
    {
        return None;
    }
    let shim = if shim.is_file() {
        shim.to_path_buf()
    } else if shim.components().count() == 1 {
        env::split_paths(&env::var_os("PATH")?)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(shim))
            .find(|path| path.is_file())?
    } else {
        return None;
    };
    let script = shim
        .parent()?
        .join("node_modules")
        .join("@anthropic-ai")
        .join("claude-code")
        .join("cli.js");
    if !script.is_file() {
        return None;
    }
    // Pi starts in the project directory, which may differ from Tiller's cwd.
    script.canonicalize().ok()
}

fn configure_claude_bridge(
    command: &mut Command,
    assets: &Path,
    bridge: &Path,
    claude: &Path,
    warm: bool,
) {
    // Linux's wrapper ties Claude to its worker and is part of the verified
    // supervisor lifecycle. Other hosts launch their native executable directly.
    #[cfg(target_os = "linux")]
    if warm {
        command
            .arg("--extension")
            .arg(assets.join("claude-warm.mjs"));
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (assets, warm);
    command
        .arg("--extension")
        .arg(bridge)
        .env_remove("CLAUDE_CODE_PI_SCRIPT");
    #[cfg(target_os = "linux")]
    command
        .env("CLAUDE_CODE_PI_BIN", assets.join("claude-child.sh"))
        .env("WORKBENCH_CLAUDE_EXEC", claude);
    #[cfg(not(target_os = "linux"))]
    command.env("CLAUDE_CODE_PI_BIN", claude);
    #[cfg(windows)]
    {
        // Windows ignores Unix mode bits; this directory has an inherited
        // user-only ACL established by Engine::new.
        command.env("TILLER_CLAUDE_PROMPT_ROOT", assets);
        if let Some(script) = windows_claude_npm_script(claude) {
            command.env("CLAUDE_CODE_PI_SCRIPT", script);
        }
    }
}

const SESSION_PROJECT_TOOLS: &[&str] = &[
    "script_run",
    "bash",
    "git_stage",
    "git_commit",
    "git_inspect",
    "prepare_npm_dependencies",
    "ask_user",
    "save_memory",
    "reserve_version",
    "verdict_run",
    "handover",
    "study_practice",
    "study_grade",
    "study_review_due",
    "research_claim",
    "research_source",
    "research_cite",
    "research_search",
    "research_import",
    "research_assess",
    "research_draft",
    "research_annotate",
    "spawn_agent",
    "send_message",
    "assign_session",
    "return_assignment",
    "review_assignment",
    "background_start",
    "background_stop",
    "cron_create",
    "cron_delete",
    "watch_file",
    "watch_start",
    "watch_stop",
    "team_jira_options",
    "team_request_review",
    "team_verify",
    "team_pull",
    "team_draft_outbound",
    "draft_outbound",
    "artifact_publish",
    "artifact_comment",
    "artifact_watch",
    "external_read",
    "external_reply",
    "external_worker",
];

impl Engine {
    /// Explicit per-engine test hook; feature-gated and requiring debug assertions.
    #[cfg(feature = "test-supervisor")]
    pub fn set_test_supervisor(&self, path: &Path) -> std::io::Result<()> {
        let path = fs::canonicalize(path)?;
        if path.file_name().and_then(|name| name.to_str()) != Some("tiller") || !path.is_file() {
            return Err(std::io::Error::other("Invalid test supervisor executable"));
        }
        *self
            .test_supervisor
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(path);
        Ok(())
    }

    /// The real desktop executable, or an explicitly supplied test executable.
    pub fn supervisor_executable(&self) -> Option<PathBuf> {
        #[cfg(feature = "test-supervisor")]
        if let Some(path) = self
            .test_supervisor
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
        {
            return Some(path);
        }
        std::env::current_exe()
            .ok()
            .filter(|path| path.file_name().is_some_and(|name| name == "tiller"))
    }

    /// Prepare bundled helpers in a caller-owned private state directory.
    pub fn new(state: PathBuf, claude: PathBuf, claude_bridge: PathBuf) -> std::io::Result<Self> {
        let state = state.canonicalize()?;
        let assets = state.join("provider-assets");
        #[cfg(unix)]
        {
            fs::create_dir_all(&assets)?;
            fs::set_permissions(&assets, fs::Permissions::from_mode(0o700))?;
        }
        #[cfg(windows)]
        let assets_guard = tiller_native_sessions::windows_private_dir::ensure_tree(&assets)?;
        fs::create_dir_all(assets.join("workflows"))?;
        for (name, source) in [
            (
                "native-writer.mjs",
                include_str!("../assets/native-writer.mjs"),
            ),
            (
                "native-owner.mjs",
                include_str!("../assets/native-owner.mjs"),
            ),
            ("native-mail.mjs", include_str!("../assets/native-mail.mjs")),
            ("native-pipe.mjs", include_str!("../assets/native-pipe.mjs")),
            (
                "pi-compaction-usage.mjs",
                include_str!("../assets/pi-compaction-usage.mjs"),
            ),
            (
                "native-shell.mjs",
                include_str!("../assets/native-shell.mjs"),
            ),
            (
                "native-shell-linux.mjs",
                include_str!("../assets/native-shell-linux.mjs"),
            ),
            ("project_mounts.py", PROJECT_MOUNTS),
            ("docker_lane.py", include_str!("../assets/docker_lane.py")),
            ("local_git.py", include_str!("../assets/local_git.py")),
            ("connect.mjs", include_str!("../assets/connect.mjs")),
            (
                "project-rules.mjs",
                include_str!("../assets/project-rules.mjs"),
            ),
            (
                "skill-toggle.mjs",
                include_str!("../assets/skill-toggle.mjs"),
            ),
            ("guard.ts", include_str!("../assets/guard.ts")),
            ("percent.mjs", include_str!("../assets/percent.mjs")),
            ("redact-text.mjs", include_str!("../assets/redact-text.mjs")),
            ("lifecycle.mjs", include_str!("../assets/lifecycle.mjs")),
            ("mcp.mjs", include_str!("../assets/mcp.mjs")),
            ("mcp-secrets.mjs", include_str!("../assets/mcp-secrets.mjs")),
            (
                "mcp-approval.mjs",
                include_str!("../assets/mcp-approval.mjs"),
            ),
            (
                "mcp-discovery.mjs",
                include_str!("../assets/mcp-discovery.mjs"),
            ),
            ("mcp-manage.mjs", include_str!("../assets/mcp-manage.mjs")),
            ("mcp-session.mjs", include_str!("../assets/mcp-session.mjs")),
            (
                "mcp-left-out.mjs",
                include_str!("../assets/mcp-left-out.mjs"),
            ),
            ("context.ts", include_str!("../assets/context.ts")),
            ("pi-runtime.mjs", include_str!("../assets/pi-runtime.mjs")),
            (
                "provider-keys.mjs",
                include_str!("../assets/provider-keys.mjs"),
            ),
            (
                "provider-list.mjs",
                include_str!("../assets/provider-list.mjs"),
            ),
            ("live-input.mjs", include_str!("../assets/live-input.mjs")),
            ("native-live.mjs", include_str!("../assets/native-live.mjs")),
            (
                "pi-inventory.mjs",
                include_str!("../assets/pi-inventory.mjs"),
            ),
            ("pi-cache.mjs", include_str!("../assets/pi-cache.mjs")),
            ("pi-packages.mjs", include_str!("../assets/pi-packages.mjs")),
            ("pi-session.mjs", include_str!("../assets/pi-session.mjs")),
            ("chat-system.md", include_str!("../assets/chat-system.md")),
            (
                "chat-workflow.mjs",
                include_str!("../assets/chat-workflow.mjs"),
            ),
            (
                "image-attachments.mjs",
                include_str!("../assets/image-attachments.mjs"),
            ),
            ("assembly.mjs", include_str!("../assets/assembly.mjs")),
            ("claude-child.sh", include_str!("../assets/claude-child.sh")),
            // Keeps the next claude -p started and waiting, loaded before the bridge (Elroy, 8 Dec: no start-up wait).
            ("claude-warm.mjs", include_str!("../assets/claude-warm.mjs")),
        ] {
            let output = assets.join(name);
            if fs::read_to_string(&output).as_deref().ok() != Some(source) {
                let mut temporary = tempfile::NamedTempFile::new_in(&assets)?;
                std::io::Write::write_all(&mut temporary, source.as_bytes())?;
                #[cfg(unix)]
                if name == "claude-child.sh" {
                    temporary
                        .as_file()
                        .set_permissions(fs::Permissions::from_mode(0o700))?;
                }
                temporary.as_file().sync_all()?;
                temporary.persist(&output)?;
            }
        }
        #[cfg(unix)]
        fs::set_permissions(
            assets.join("claude-child.sh"),
            fs::Permissions::from_mode(0o700),
        )?;
        Ok(Self {
            sessions: state.join("pi-sessions"),
            #[cfg(windows)]
            _assets_guard: assets_guard,
            settings: pi_settings::load(&assets)?,
            runtime_options: std::sync::Mutex::new(pi_runtime_controls::load(&assets)?),
            pi_inventories: std::sync::Arc::new(std::sync::Mutex::new(
                pi_runtime_controls::restore_inventories(&assets),
            )),
            pi_cache_updates: std::sync::Arc::new(tokio::sync::watch::channel(0).0),
            pi_workers: std::sync::Arc::default(),
            live_pi: std::sync::Mutex::default(),
            pi_package_jobs: tokio::sync::Mutex::default(),
            model_cache: std::sync::Mutex::default(),
            model_refresh: tokio::sync::Mutex::new(()),
            model_generation: std::sync::atomic::AtomicU64::new(0),
            provider_keys: Default::default(),
            key_pipe: std::io::pipe,
            #[cfg(feature = "test-supervisor")]
            test_supervisor: std::sync::Mutex::new(None),
            pi_project_trust: std::sync::Mutex::new(
                match fs::read(assets.join("tiller-pi-project-trust.json")) {
                    Ok(bytes) => serde_json::from_slice(&bytes)?,
                    Err(problem) if problem.kind() == std::io::ErrorKind::NotFound => {
                        HashMap::new()
                    }
                    Err(problem) => return Err(problem),
                },
            ),
            harness: std::sync::Mutex::new(harness_settings::load(&assets)?),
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

    pub fn settings(&self) -> PiSettings {
        self.settings
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn save_settings(&self, settings: PiSettings) -> std::io::Result<()> {
        let mut saved = self
            .settings
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pi_settings::save(&self.assets, &settings)?;
        *saved = settings;
        self.forget_models();
        self.stop_idle_pi();
        Ok(())
    }

    pub fn harness_settings(&self) -> HarnessSettings {
        self.harness
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn save_harness_settings(&self, settings: HarnessSettings) -> std::io::Result<()> {
        let mut saved = self
            .harness
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        harness_settings::save(&self.assets, &settings)?;
        *saved = settings;
        self.stop_idle_pi();
        Ok(())
    }

    pub fn bundled_settings_reference(&self) -> Option<(String, String)> {
        let package = self.pi.as_ref()?.sdk.parent()?.parent()?;
        let manifest: Value =
            serde_json::from_slice(&fs::read(package.join("package.json")).ok()?).ok()?;
        let version = manifest.get("version")?.as_str()?.to_owned();
        let catalog = fs::read_to_string(package.join("docs/settings.md")).ok()?;
        Some((version, catalog))
    }

    pub fn claude_installation_problem(&self) -> Option<&'static str> {
        #[cfg(unix)]
        let executable = |path: &Path| {
            path.metadata()
                .is_ok_and(|file| file.is_file() && file.permissions().mode() & 0o111 != 0)
        };
        #[cfg(unix)]
        let available = if self.claude.as_os_str().as_encoded_bytes().contains(&b'/') {
            executable(&self.claude)
        } else {
            env::var_os("PATH").is_some_and(|path| {
                env::split_paths(&path).any(|folder| executable(&folder.join(&self.claude)))
            })
        };
        #[cfg(windows)]
        let available = {
            let executable = |path: &Path| {
                windows_claude_npm_script(path).is_some()
                    || (path.is_file()
                        && path
                            .extension()
                            .and_then(|extension| extension.to_str())
                            .is_some_and(|extension| {
                                ["exe", "com"]
                                    .iter()
                                    .any(|kind| extension.eq_ignore_ascii_case(kind))
                            }))
                    || path.extension().is_none() && path.with_extension("exe").is_file()
            };
            if self.claude.components().count() > 1 || self.claude.is_absolute() {
                executable(&self.claude)
            } else {
                env::var_os("PATH").is_some_and(|path| {
                    env::split_paths(&path).any(|folder| executable(&folder.join(&self.claude)))
                })
            }
        };
        (!available).then_some(
            "Claude Code is unavailable. Install Claude Code or enable its VS Code extension, then restart Tiller.",
        )
    }

    fn model_query(&self) -> Result<Command, String> {
        self.model_query_for_keys(self.has_provider_keys())
    }

    fn model_query_for_keys(&self, has_keys: bool) -> Result<Command, String> {
        let mut command = match &self.pi {
            // The catalog sees provider keys only through the key module, loaded before Pi's own code.
            Some(pi) if has_keys => {
                let mut command = self.command(&pi.node);
                command
                    .arg("--import")
                    .arg(node_import_specifier(
                        &self.assets.join("provider-keys.mjs"),
                    )?)
                    // The CLI beside the SDK, as chats use: the bundled cli.js carries its own copy of Pi's
                    // credential store, which the key module cannot reach.
                    .arg(pi.sdk.with_file_name("cli.js"))
                    .env("WORKBENCH_PI_SDK", &pi.sdk);
                command
            }
            None if has_keys => return Err(KEYS_NEED_BUNDLED_PI.into()),
            _ => self.pi_command(),
        };
        #[cfg(unix)]
        self.attach_provider_keys(&mut command)?;
        command
            .current_dir(&self.assets)
            .args(["--mode", "rpc", "--no-session", "--no-approve"]);
        if self.claude_bridge.is_file() {
            command.arg("--extension").arg(&self.claude_bridge);
            if self.claude_installation_problem().is_some() {
                command.env("TILLER_SKIP_CLAUDE_REGISTRATION", "1");
            } else {
                command.env("CLAUDE_CODE_PI_BIN", &self.claude);
            }
        }
        Ok(command)
    }

    fn spawn_model_rpc(&self) -> Result<PiRpc, String> {
        #[cfg(unix)]
        {
            PiRpc::spawn(self.model_query()?)
        }
        #[cfg(windows)]
        {
            let frame = self.provider_key_frame()?;
            let command = self.model_query_for_keys(frame.is_some())?;
            PiRpc::spawn_with_frame(command, frame)
        }
    }

    /// Replace the provider keys Pi launches receive, then drop the model catalog so it is read with them.
    pub fn set_provider_keys(
        &self,
        keys: std::collections::BTreeMap<String, String>,
    ) -> Result<(), String> {
        for (provider, key) in &keys {
            if provider.is_empty()
                || provider.len() > 128
                || !provider
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            {
                return Err("Choose a valid Pi provider.".into());
            }
            if key.is_empty() || key.len() > 8192 || key.chars().any(char::is_control) {
                return Err("Enter the provider key on one line.".into());
            }
        }
        // The whole object is written before Pi starts, so it must fit a pipe without a reader (64 KiB on Linux).
        if serde_json::to_vec(&keys).map_or(true, |json| json.len() > 60_000) {
            return Err("Too many provider keys to deliver at once.".into());
        }
        *self.provider_keys.lock().unwrap_or_else(|e| e.into_inner()) = keys;
        self.forget_models();
        // A parked Pi was started with the old keys; the next turn starts one with these.
        self.stop_idle_pi();
        Ok(())
    }

    /// Set or remove one provider's key, leaving the others. Returns the key it replaced, so a failed save can be undone.
    pub fn replace_provider_key(
        &self,
        provider: &str,
        key: Option<String>,
    ) -> Result<Option<String>, String> {
        let mut keys = self
            .provider_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let before = match key {
            Some(key) => keys.insert(provider.to_owned(), key),
            None => keys.remove(provider),
        };
        self.set_provider_keys(keys)?;
        Ok(before)
    }

    /// The providers with a key in memory. Names only.
    pub fn keyed_providers(&self) -> Vec<String> {
        self.provider_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .cloned()
            .collect()
    }

    fn provider_query(&self) -> Result<Command, String> {
        let pi = self.pi.as_ref().ok_or(KEYS_NEED_BUNDLED_PI)?;
        let mut command = self.command(&pi.node);
        #[cfg(unix)]
        self.attach_provider_keys(&mut command)?;
        command
            .arg(self.assets.join("provider-list.mjs"))
            .current_dir(&self.assets)
            .env("WORKBENCH_PI_SDK", &pi.sdk)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        Ok(command)
    }

    /// Every provider in Pi's registry, signed in or not, with how many models it has and how many are usable now.
    pub async fn pi_providers(&self) -> Result<Vec<PiProvider>, String> {
        const UNREADABLE: &str = "Pi could not list its providers.";
        #[cfg(unix)]
        let output = tokio::time::timeout(Duration::from_secs(20), self.provider_query()?.output())
            .await
            .map_err(|_| "Pi took too long to list its providers.")?
            .map_err(|_| UNREADABLE)?;
        #[cfg(windows)]
        let output = {
            use tokio::io::AsyncWriteExt;
            let mut command = self.provider_query()?;
            let mut frame = self.provider_key_frame()?;
            if let Some(bytes) = &frame {
                command.env("TILLER_PROVIDER_KEYS_STDIN_BYTES", bytes.len().to_string());
                command.stdin(Stdio::piped());
            }
            let mut child = command.spawn().map_err(|_| UNREADABLE)?;
            tokio::time::timeout(Duration::from_secs(20), async {
                if let Some(mut bytes) = frame.take() {
                    let mut stdin = child.stdin.take().ok_or(KEYS_NOT_PASSED)?;
                    let result = stdin.write_all(&bytes).await;
                    bytes.fill(0);
                    result.map_err(|_| KEYS_NOT_PASSED)?;
                    drop(stdin);
                }
                child.wait_with_output().await.map_err(|_| UNREADABLE)
            })
            .await
            .map_err(|_| "Pi took too long to list its providers.")??
        };
        if !output.status.success() {
            return Err(UNREADABLE.into());
        }
        serde_json::from_slice(&output.stdout).map_err(|_| UNREADABLE.into())
    }

    fn has_provider_keys(&self) -> bool {
        !self
            .provider_keys
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
    }

    #[cfg(windows)]
    fn provider_key_frame(&self) -> Result<Option<Vec<u8>>, String> {
        let keys = self
            .provider_keys
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if keys.is_empty() {
            return Ok(None);
        }
        serde_json::to_vec(&*keys)
            .map(Some)
            .map_err(|_| KEYS_NOT_PASSED.into())
    }

    /// Give a Pi launch the provider keys on fd 3. The pipe's ends are close-on-exec, and only the forked child dups
    /// the read end to fd 3, so no other process Tiller starts can inherit it. The environment carries only the fd
    /// number; the key module reads and closes the fd before Pi's own code runs. An error means the keys could not be
    /// passed: the caller must not start Pi, which would otherwise run as if no key had been saved.
    #[cfg(unix)]
    pub fn attach_provider_keys(&self, command: &mut Command) -> Result<(), String> {
        let json = {
            let keys = self.provider_keys.lock().unwrap_or_else(|e| e.into_inner());
            if keys.is_empty() {
                return Ok(());
            }
            serde_json::to_vec(&*keys).map_err(|_| KEYS_NOT_PASSED)?
        };
        let (reader, mut writer) = (self.key_pipe)().map_err(|_| KEYS_NOT_PASSED)?;
        // Linux can hand out a smaller pipe than usual. Nothing reads until Pi starts, so fail instead of waiting.
        // SAFETY: fcntl on a file descriptor this function owns.
        if unsafe {
            libc::fcntl(
                std::os::fd::AsRawFd::as_raw_fd(&writer),
                libc::F_SETFL,
                libc::O_NONBLOCK,
            )
        } < 0
        {
            return Err(KEYS_NOT_PASSED.into());
        }
        std::io::Write::write_all(&mut writer, &json).map_err(|_| KEYS_NOT_PASSED)?;
        drop(writer);
        command.env("TILLER_PROVIDER_KEYS_FD", "3");
        // SAFETY: the closure runs in the forked child before exec and calls only async-signal-safe dup2 and fcntl.
        unsafe {
            command.pre_exec(move || {
                use std::os::fd::AsRawFd;
                let fd = reader.as_raw_fd();
                if fd == 3 {
                    // dup2 onto itself keeps close-on-exec; clear it so exec keeps the fd.
                    if libc::fcntl(3, libc::F_SETFD, 0) < 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                } else if libc::dup2(fd, 3) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Ok(())
    }

    // Interactive and RPC launches need to send the same frame before their own input.
    // Until their launch paths do that, never start them while silently dropping keys.
    #[cfg(windows)]
    pub fn attach_provider_keys(&self, _command: &mut Command) -> Result<(), String> {
        if self.has_provider_keys() {
            Err(KEYS_NOT_PASSED.into())
        } else {
            Ok(())
        }
    }

    /// Drop the cached model catalog, so the next read asks Pi again (after a sign-in or a settings change).
    pub fn forget_models(&self) {
        let mut cache = self.model_cache.lock().unwrap_or_else(|e| e.into_inner());
        self.model_generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        *cache = None;
    }

    fn cached_models(&self, fresh_for: Duration) -> Option<SubscriptionModels> {
        self.model_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .filter(|(at, _)| at.elapsed() < fresh_for)
            .map(|(_, models)| models.clone())
    }

    /// Pi's configured models, including provider extensions. Read from Pi at most once per MODEL_CATALOG_FRESH and
    /// shared by every caller in the meantime; a sign-in or a settings change clears it (forget_models).
    pub async fn subscription_models(&self) -> Result<SubscriptionModels, String> {
        if let Some(models) = self.cached_models(MODEL_CATALOG_FRESH) {
            return Ok(models);
        }
        let _reading = self.model_refresh.lock().await;
        if let Some(models) = self.cached_models(MODEL_CATALOG_FRESH) {
            return Ok(models);
        }
        self.read_models().await
    }

    /// Ask Pi for configured models without starting a session.
    async fn read_models(&self) -> Result<SubscriptionModels, String> {
        let generation = self
            .model_generation
            .load(std::sync::atomic::Ordering::SeqCst);
        let mut rpc = self.spawn_model_rpc()?;
        let response = rpc
            .request(
                "get_available_models",
                serde_json::json!({}),
                Duration::from_secs(15),
            )
            .await?;
        let rows = response["models"]
            .as_array()
            .ok_or("Pi returned an invalid model catalog.")?;
        let mut models = SubscriptionModels {
            gpt: Vec::new(),
            claude: Vec::new(),
            default_gpt: String::new(),
            default_claude: String::new(),
            claude_problem: None,
            context_labels: HashMap::new(),
            available: Vec::new(),
        };
        fn valid(value: &Value) -> Option<&str> {
            value
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
        }
        for row in rows {
            let (Some(namespace), Some(id)) = (valid(&row["provider"]), valid(&row["id"])) else {
                continue;
            };
            match namespace {
                "openai-codex" => models.gpt.push(id.to_owned()),
                "claude-code-cli" => models.claude.push(id.to_owned()),
                _ => (),
            }
            if let Some(context) = row["contextWindow"].as_u64().filter(|n| *n > 0) {
                models
                    .context_labels
                    .insert(format!("{namespace}/{id}"), context.to_string());
            }
            // Provider configuration may contain secret headers: expose model metadata only.
            let name = row["name"]
                .as_str()
                .filter(|name| name.len() <= 512 && !name.chars().any(char::is_control));
            let input = row["input"].as_array().map(|values| {
                values
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|value| *value == "text" || *value == "image")
                    .collect::<Vec<_>>()
            });
            models
                .available
                .push(serde_json::json!({"provider":namespace,"id":id,"name":name,
                "contextWindow":row["contextWindow"].as_u64(),"maxTokens":row["maxTokens"].as_u64(),
                "reasoning":row["reasoning"].as_bool(),"input":input}));
        }
        for choices in [&mut models.gpt, &mut models.claude] {
            choices.sort();
            choices.dedup();
        }
        if models.claude.is_empty() && self.claude_bridge.is_file() {
            models.claude_problem = self.claude_installation_problem();
        }
        if models.available.is_empty() && models.claude_problem.is_none() {
            return Err("Pi did not report any available models.".into());
        }
        let settings = self.settings();
        let default = |configured: Option<String>, choices: &[String]| {
            configured
                .filter(|id| choices.contains(id))
                .or_else(|| choices.first().cloned())
                .unwrap_or_default()
        };
        models.default_gpt = default(settings.gpt_model, &models.gpt);
        models.default_claude = default(settings.claude_model, &models.claude);
        // Keep the result only if the catalog was not cleared while Pi was asked; checked under the cache lock, which
        // forget_models also holds while it moves the generation.
        let mut cache = self.model_cache.lock().unwrap_or_else(|e| e.into_inner());
        if self
            .model_generation
            .load(std::sync::atomic::Ordering::SeqCst)
            == generation
        {
            *cache = Some((std::time::Instant::now(), models.clone()));
        }
        drop(cache);
        Ok(models)
    }

    pub async fn resolve_subscription_model(
        &self,
        provider: &str,
        requested: Option<&str>,
        recommended: Option<&str>,
    ) -> Result<String, String> {
        let models = self.subscription_models().await?;
        models.resolve(provider, requested, recommended).ok_or_else(|| {
            if matches!(provider, "Claude" | "claude-code-cli")
                && let Some(problem) = models.claude_problem
            {
                return problem.into();
            }
            format!("Pi has no available {provider} model. Connect the provider or choose another model.")
        })
    }

    /// Resolve a new chat's default from Pi's current model and available catalog.
    pub async fn default_pi_model(&self) -> Result<(String, String), String> {
        let models = self.subscription_models().await?;
        let state = match self.spawn_model_rpc() {
            Ok(mut rpc) => rpc
                .request("get_state", serde_json::json!({}), Duration::from_secs(5))
                .await
                .ok(),
            Err(_) => None,
        };
        if let Some(state) = state {
            let selected = &state["model"];
            if let (Some(provider), Some(id)) =
                (selected["provider"].as_str(), selected["id"].as_str())
                && models
                    .available
                    .iter()
                    .any(|model| model["provider"] == provider && model["id"] == id)
            {
                return Ok((provider.to_owned(), id.to_owned()));
            }
        }
        let settings = self.settings();
        for (provider, id) in [
            (
                "openai-codex",
                settings
                    .profiles
                    .chat
                    .gpt_model
                    .as_deref()
                    .or(settings.gpt_model.as_deref()),
            ),
            (
                "claude-code-cli",
                settings
                    .profiles
                    .chat
                    .claude_model
                    .as_deref()
                    .or(settings.claude_model.as_deref()),
            ),
        ] {
            if let Some(id) = id
                && models
                    .available
                    .iter()
                    .any(|model| model["provider"] == provider && model["id"] == id)
            {
                return Ok((provider.into(), id.into()));
            }
        }
        models
            .available
            .iter()
            .find_map(|model| {
                Some((
                    model["provider"].as_str()?.to_owned(),
                    model["id"].as_str()?.to_owned(),
                ))
            })
            .ok_or_else(|| {
                models
                    .claude_problem
                    .unwrap_or("Pi has no available model. Connect a provider and try again.")
                    .into()
            })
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
            "PI_CODING_AGENT_DIR",
        ] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
        #[cfg(windows)]
        for key in [
            "SYSTEMROOT",
            "WINDIR",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "TEMP",
            "TMP",
            "HOMEDRIVE",
            "HOMEPATH",
            "COMSPEC",
            "PATHEXT",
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

    pub fn native_registry(&self) -> tiller_native_sessions::Registry {
        tiller_native_sessions::Registry::at(self.assets.parent().expect("profile"))
    }

    fn managed_directory(&self, id: &str, cwd: &Path) -> Result<Option<PathBuf>, String> {
        let registry = self.native_registry();
        let Ok(dir) = registry.directory(id) else {
            return Ok(None);
        };
        if !dir.try_exists().map_err(|e| e.to_string())? {
            return Ok(None);
        }
        let meta = registry.get(id).map_err(|e| e.to_string())?;
        if meta.cwd != cwd {
            return Err("The Pi session belongs to another project.".into());
        }
        Ok(Some(dir))
    }

    fn bind_managed(
        &self,
        command: &mut Command,
        directory: &Path,
        surface: &str,
    ) -> Result<(), String> {
        command
            .env("TILLER_NATIVE_SESSION_DIR", directory)
            .env("TILLER_NATIVE_SURFACE", surface)
            .arg("--no-extensions");
        self.bind_native_writer_environment(command)?;
        #[cfg(windows)]
        {
            use tiller_native_sessions::windows_private_dir::{NativeEndpoint, native_endpoint};
            let profile = self
                .assets
                .parent()
                .ok_or("The native profile is unavailable.")?;
            command.env(
                "TILLER_NATIVE_SERVICE_PIPE",
                native_endpoint(profile, NativeEndpoint::Service)
                    .map_err(|_| "The native service endpoint is unavailable.")?,
            );
            command.env(
                "TILLER_NATIVE_LIVE_PIPE",
                native_endpoint(profile, NativeEndpoint::Live)
                    .map_err(|_| "The native live endpoint is unavailable.")?,
            );
        }
        Ok(())
    }

    fn bind_native_writer_environment(&self, command: &mut Command) -> Result<(), String> {
        #[cfg(any(target_os = "macos", windows))]
        command.env(
            "TILLER_NATIVE_IDENTITY_HELPER",
            std::env::current_exe().map_err(|_| "Tiller's native helper is unavailable.")?,
        );
        #[cfg(windows)]
        {
            let pi = self.pi.as_ref().ok_or("Bundled Pi is unavailable.")?;
            let modules = pi
                .sdk
                .ancestors()
                .nth(4)
                .ok_or("The bundled Pi path is invalid.")?;
            let addon = modules.join("tiller-native-writer/writer.node");
            if !addon.is_file() {
                return Err("The bundled Windows session writer is missing.".into());
            }
            command.env("TILLER_NATIVE_WRITER_ADDON", addon);
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        let _ = command;
        Ok(())
    }

    pub fn terminal_session(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
    ) -> Result<Command, String> {
        self.terminal_session_with_model(
            cwd,
            id,
            provider,
            allow_edits,
            connectors,
            None,
            None,
            None,
        )
    }

    pub async fn terminal_session_resolved(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
    ) -> Result<Command, String> {
        self.terminal_session_resolved_inner(cwd, id, provider, allow_edits, connectors, None)
            .await
    }

    /// Prepare a managed Windows process together with the frame its caller must write first.
    #[cfg(windows)]
    pub async fn terminal_session_resolved_framed(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
    ) -> Result<(Command, Option<Vec<u8>>), String> {
        let frame = self.provider_key_frame()?;
        let command = self
            .terminal_session_resolved_inner(
                cwd,
                id,
                provider,
                allow_edits,
                connectors,
                frame.as_deref(),
            )
            .await?;
        Ok((command, frame))
    }

    async fn terminal_session_resolved_inner(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
        key_frame: Option<&[u8]>,
    ) -> Result<Command, String> {
        let directory = self
            .managed_directory(id, cwd)?
            .ok_or("Unknown managed session")?;
        let settings = self.settings();
        let (profile, general) = if provider == "Claude" {
            (
                settings.profiles.chat.claude_model.as_deref(),
                settings.claude_model.as_deref(),
            )
        } else if provider == "GPT" || provider == "openai-codex" {
            (
                settings.profiles.chat.gpt_model.as_deref(),
                settings.gpt_model.as_deref(),
            )
        } else {
            (None, None)
        };
        let exact = agent_model(&directory, provider)?;
        let model = self
            .resolve_subscription_model(
                provider,
                exact.as_deref().or(profile).or(general),
                profile.or(general),
            )
            .await?;
        enforce_requested_model(exact.as_deref(), &model, review_model(&directory, provider, exact.as_deref())?)
            .map_err(|error| error.to_string())?;
        self.terminal_session_with_model(
            cwd,
            id,
            provider,
            allow_edits,
            connectors,
            Some(&model),
            None,
            key_frame,
        )
    }

    #[cfg(target_os = "linux")]
    pub async fn terminal_session_resolved_for_claim(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
        attempt: &str,
    ) -> Result<(Command, attempt_supervisor::ParentReceipt), String> {
        let directory = self
            .managed_directory(id, cwd)?
            .ok_or("Unknown managed session")?;
        let settings = self.settings();
        let (profile, general) = if provider == "Claude" {
            (
                settings.profiles.chat.claude_model.as_deref(),
                settings.claude_model.as_deref(),
            )
        } else if provider == "GPT" || provider == "openai-codex" {
            (
                settings.profiles.chat.gpt_model.as_deref(),
                settings.gpt_model.as_deref(),
            )
        } else {
            (None, None)
        };
        let exact = agent_model(&directory, provider)?;
        let model = self
            .resolve_subscription_model(
                provider,
                exact.as_deref().or(profile).or(general),
                profile.or(general),
            )
            .await?;
        enforce_requested_model(exact.as_deref(), &model, review_model(&directory, provider, exact.as_deref())?)
            .map_err(|error| error.to_string())?;
        let mut command = self.terminal_session_with_model(
            cwd,
            id,
            provider,
            allow_edits,
            connectors,
            Some(&model),
            Some(attempt),
            None,
        )?;
        let receipt = attempt_supervisor::attach_receipt(&mut command, attempt)
            .map_err(|_| "Could not prepare the claim supervisor channel.")?;
        Ok((command, receipt))
    }

    fn terminal_session_with_model(
        &self,
        cwd: &Path,
        id: &str,
        provider: &str,
        allow_edits: bool,
        connectors: Option<McpSession<'_>>,
        resolved: Option<&str>,
        attempt: Option<&str>,
        key_frame: Option<&[u8]>,
    ) -> Result<Command, String> {
        let directory = self
            .managed_directory(id, cwd)?
            .ok_or("Unknown managed session")?;
        let mut command = self.prepare_runtime_for_attempt_framed(
            false,
            &self.runtime_options(),
            attempt.map(|attempt| (attempt, directory.as_path())),
            key_frame,
        )?;
        self.bind_managed(&mut command, &directory, "terminal")?;
        let settings = self.settings();
        if let Some(flag) = self.project_resource_flag(cwd, settings.project_resources) {
            command.arg(flag);
        }
        if !settings.skills {
            command.arg("--no-skills");
        }
        if !settings.context_files {
            command.arg("--no-context-files");
        }
        if !settings.prompt_templates {
            command.arg("--no-prompt-templates");
        }
        if !settings.themes {
            command.arg("--no-themes");
        }
        let namespace = match provider {
            "GPT" | "openai-codex" => "openai-codex",
            "Claude" | "claude-code-cli" => {
                configure_claude_bridge(
                    &mut command,
                    &self.assets,
                    &self.claude_bridge,
                    &self.claude,
                    true,
                );
                "claude-code-cli"
            }
            other
                if !other.is_empty()
                    && other.len() <= 128
                    && other
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) =>
            {
                other
            }
            _ => return Err("Choose a valid Pi provider".into()),
        };
        command
            .env(
                "TILLER_HOOK_REGISTRY",
                self.assets.parent().expect("profile").join("hooks.json"),
            )
            .arg("--extension")
            .arg(self.assets.join("lifecycle.mjs"));
        let profile = &settings.profiles.chat;
        let configured = if provider == "Claude" {
            profile
                .claude_model
                .as_ref()
                .or(settings.claude_model.as_ref())
        } else {
            profile.gpt_model.as_ref().or(settings.gpt_model.as_ref())
        }
        .cloned();
        let exact = agent_model(&directory, provider)?;
        let model = resolved
            .map(str::to_owned)
            .or_else(|| exact.clone())
            .or(configured)
            .ok_or("Resolve this session's model from Pi before starting the terminal.")?;
        enforce_requested_model(exact.as_deref(), &model, review_model(&directory, provider, exact.as_deref())?)
            .map_err(|error| error.to_string())?;
        command
            .env("TILLER_SELECTED_MODEL", &model)
            .env("TILLER_SELECTED_PROVIDER", namespace);
        if let Some(thinking) = profile.thinking.flag().or_else(|| settings.thinking.flag()) {
            command.args(["--thinking", thinking]);
        }
        let harness = self.harness_settings();
        if !harness.system_prompt.is_empty() {
            command.args(["--append-system-prompt", &harness.system_prompt]);
        }
        let projectless_pa = directory.join("pa-enabled").exists()
            && cwd == self.assets.parent().expect("profile").join("no-project");
        let mut tools = ["read", "write", "edit", "ls"]
            .into_iter()
            .chain(SESSION_READ_TOOLS.iter().copied())
            .chain(SESSION_PROJECT_TOOLS.iter().copied())
            .collect::<Vec<_>>()
            .join(",");
        if projectless_pa {
            tools =
                "pa_status,pa_team_details,pa_message,pa_team_templates,pa_recommend_team".into();
        } else if cfg!(target_os = "linux") && self.supervisor_executable().is_some() {
            tools.push_str(",vince_project_context,vince_task_status,vince_validate_task");
        }
        if let Some(mcp) = connectors {
            self.mcp_environment(&mut command, mcp);
            command
                .env("TILLER_ALLOW_MCP", "1")
                .arg("--extension")
                .arg(self.assets.join("mcp-session.mjs"));
            tools.push_str(",mcp__*");
        }
        command
            .current_dir(cwd)
            .args(["--provider", namespace, "--model", &model])
            .arg("--session-dir")
            .arg(directory)
            .args([
                "--session-id",
                id,
                "--no-mcp",
                "--tools",
                &tools,
                "--extension",
            ])
            .arg(self.assets.join("guard.ts"))
            .env(
                "TILLER_TOOL_ACCESS",
                if projectless_pa {
                    "unscoped"
                } else {
                    "project"
                },
            )
            .env(
                "TILLER_NATIVE_EDIT_MODE",
                if allow_edits { "direct" } else { "review" },
            )
            .env(
                "TILLER_PRIVATE_STATE",
                self.assets.parent().expect("profile"),
            );
        command.env_remove("TILLER_VINCE_HELPER");
        if cfg!(target_os = "linux")
            && let Some(helper) = self.supervisor_executable()
        {
            command.env("TILLER_VINCE_HELPER", helper);
        }
        command
            .arg("--extension")
            .arg(self.assets.join("native-owner.mjs"));
        Ok(command)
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
            .env("TILLER_MCP_OPERATION", mcp.operation)
            .env_remove("TILLER_MCP_KEY_SOCKET")
            .env_remove("TILLER_MCP_KEY_NONCE");
        command
            .env_remove("TILLER_PI_PROJECT_ROOT")
            .env_remove("TILLER_PI_PROJECT_TRUST");
        if let Some(root) = mcp.pi_root {
            command.env("TILLER_PI_PROJECT_ROOT", root).env(
                "TILLER_PI_PROJECT_TRUST",
                if mcp.pi_trusted { "allow" } else { "deny" },
            );
        }
        if let (Some(path), Some(nonce)) = (mcp.key_socket, mcp.key_nonce) {
            command
                .env("TILLER_MCP_KEY_SOCKET", path)
                .env("TILLER_MCP_KEY_NONCE", nonce);
        }
    }

    pub fn mcp_manage(&self, mcp: McpSession<'_>) -> Command {
        let mut command = self.command(self.bundled_node().unwrap_or_else(|| Path::new("node")));
        self.mcp_environment(&mut command, mcp);
        command
            .arg(self.assets.join("mcp-manage.mjs"))
            .stdin(Stdio::null());
        command
    }

    /// Pi's own MCP servers for a project. The answer can hold a local server's arguments: callers pass on labels only.
    pub async fn pi_mcp_discovery(
        &self,
        home: &Path,
        root: &Path,
        trusted: bool,
    ) -> Result<serde_json::Value, String> {
        let pi = self.pi.as_ref().ok_or("Pi is unavailable.")?;
        let mut command = self.command(self.bundled_node().unwrap_or_else(|| Path::new("node")));
        command
            .current_dir(root)
            .env("WORKBENCH_PI_SDK", &pi.sdk)
            .env("TILLER_MCP_HOME", home)
            .env(
                "TILLER_PI_PROJECT_TRUST",
                if trusted { "allow" } else { "deny" },
            )
            .arg(self.assets.join("mcp-discovery.mjs"))
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        let output = tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .map_err(|_| "Pi connector discovery timed out.")?
            .map_err(|_| "Pi connector discovery failed.")?;
        if !output.status.success() || output.stdout.len() > 1024 * 1024 {
            return Err("Pi connector discovery failed.".into());
        }
        serde_json::from_slice(&output.stdout)
            .map_err(|_| "Pi connector discovery returned invalid data.".into())
    }

    pub async fn ready(&self, provider: &str) -> bool {
        self.check_subscription(provider).await.is_ok()
    }

    pub async fn check_subscription(&self, provider: &str) -> Result<(), String> {
        let claude = provider == "Claude";
        let mut command = if claude {
            let mut cmd = self.command(&self.claude);
            cmd.args(["auth", "status", "--json"]);
            cmd
        } else {
            self.pi_login("status")
        };
        let out = tokio::time::timeout(Duration::from_secs(8), command.output())
            .await
            .map_err(|_| format!("{provider} subscription status check timed out."))?
            .map_err(|_| {
                if claude {
                    "Tiller could not start Claude Code. Check the Claude Code installation."
                } else {
                    "Tiller could not start Pi to check the ChatGPT subscription."
                }
            })?;
        let status: Value = serde_json::from_slice(&out.stdout)
            .map_err(|_| format!("{provider} returned an unreadable subscription status."))?;
        let flag = if claude { "loggedIn" } else { "connected" };
        match status[flag].as_bool() {
            Some(false) => return Err(format!("{provider} needs a subscription sign-in.")),
            Some(true) if out.status.success() => (),
            _ => return Err(format!("{provider} could not confirm subscription status.")),
        }
        if claude && status["authMethod"] != "claude.ai" {
            return Err(
                "Claude Code needs a Claude subscription login for use with Tiller.".into(),
            );
        }
        if claude && !self.claude_bridge.is_file() {
            return Err("Claude Code is signed in. Tiller’s Pi bridge is missing.".into());
        }
        Ok(())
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
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        self.call_with_chat_tools(
            provider, dir, session, prompt, access, mcp, images, None, observe, delta,
        )
        .await
    }

    pub async fn call_with_chat_tools(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        self.call_with_transcript(
            provider, dir, session, session, prompt, access, mcp, images, chat_tools, observe,
            delta,
        )
        .await
    }

    /// A chat-owned turn whose cancellation token is allocated by its server job.
    pub async fn call_with_chat_tools_tagged(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        turn_id: &str,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        let model = chat_tools.as_ref().and_then(|tools| tools.model);
        self.call_on_model(
            provider,
            dir,
            session,
            session,
            prompt,
            access,
            mcp,
            images,
            chat_tools,
            model,
            Some(turn_id),
            None,
            observe,
            delta,
        )
        .await
    }

    /// Use the per-attempt supervisor for an eligible solo chat, retaining the
    /// existing tagged path for sessions whose writer cannot be handed over.
    pub async fn call_with_chat_tools_tagged_owned(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        turn_id: &str,
        supervise: bool,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        if supervise {
            if !(cfg!(windows)
                || (cfg!(target_os = "linux") && self.supervisor_executable().is_some()))
            {
                return Err(TurnError::NotStarted { message: "This session cannot verify local cleanup on this installation. No reply was started.".into() });
            }
            tokio::time::timeout(
                Duration::from_secs(5),
                self.handoff_for_supervision(session),
            )
            .await
            .map_err(|_| TurnError::NotStarted {
                message:
                    "This session is still completing background work. Try again when it finishes."
                        .into(),
            })??;
            self.call_with_transcript_supervised(
                provider, dir, session, session, prompt, access, mcp, images, chat_tools, turn_id,
                observe, delta,
            )
            .await
        } else {
            self.call_with_chat_tools_tagged(
                provider, dir, session, prompt, access, mcp, images, chat_tools, turn_id, observe,
                delta,
            )
            .await
        }
    }

    /// One short question to a provider: no tools, no saved session, no thinking. Uses the provider's small model where
    /// Pi offers one, else `model`, else its default.
    pub async fn ask_once(
        &self,
        provider: &str,
        model: Option<&str>,
        dir: &Path,
        session: &str,
        prompt: &str,
    ) -> Result<String, String> {
        let models = self.subscription_models().await?;
        let small = match provider {
            "Claude" | "claude-code-cli" => models.claude.iter().find(|id| id.contains("haiku")),
            "GPT" | "openai-codex" => models
                .gpt
                .iter()
                .find(|id| id.contains("mini") && !id.contains("gemini")),
            _ => None,
        };
        let model = small.map(String::as_str).or(model);
        self.call_on_model(
            provider,
            dir,
            session,
            session,
            prompt,
            ToolAccess::Routing,
            None,
            &[],
            None,
            model,
            None,
            None,
            |_, _| {},
            |_| {},
        )
        .await
        .map(|response| response.text)
        .map_err(|problem| problem.to_string())
    }

    /// Route live controls by operation ID while keeping Pi history under its own transcript ID.
    pub async fn call_with_transcript(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        transcript: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        let model = chat_tools.as_ref().and_then(|tools| tools.model);
        self.call_on_model(
            provider, dir, session, transcript, prompt, access, mcp, images, chat_tools, model,
            None, None, observe, delta,
        )
        .await
    }

    /// Bind a run generation to the registration that owns this transcript turn.
    pub async fn call_with_transcript_tagged(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        transcript: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        turn_id: &str,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        let model = chat_tools.as_ref().and_then(|tools| tools.model);
        self.call_on_model(
            provider,
            dir,
            session,
            transcript,
            prompt,
            access,
            mcp,
            images,
            chat_tools,
            model,
            Some(turn_id),
            None,
            observe,
            delta,
        )
        .await
    }

    /// A solo run whose managed transcript is guarded until local cleanup.
    pub async fn call_with_transcript_supervised(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        transcript: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        turn_id: &str,
        observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        let model = chat_tools.as_ref().and_then(|tools| tools.model);
        let started = std::sync::atomic::AtomicBool::new(false);
        let result = self
            .call_on_model(
                provider,
                dir,
                session,
                transcript,
                prompt,
                access,
                mcp,
                images,
                chat_tools,
                model,
                Some(turn_id),
                Some(&started),
                observe,
                delta,
            )
            .await;
        if !started.load(std::sync::atomic::Ordering::Acquire) {
            return result.map_err(|problem| TurnError::NotStarted {
                message: problem.to_string(),
            });
        }
        result
    }

    async fn call_on_model(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        transcript: &str,
        prompt: &str,
        access: ToolAccess,
        mcp: Option<McpSession<'_>>,
        images: &[ImageAttachment],
        chat_tools: Option<ChatTools<'_>>,
        model_override: Option<&str>,
        turn_id: Option<&str>,
        supervised_start: Option<&std::sync::atomic::AtomicBool>,
        mut observe: impl FnMut(Option<&str>, Option<ToolEvent>),
        mut delta: impl FnMut(Option<&str>),
    ) -> Result<Response, TurnError> {
        if matches!(
            provider,
            "GPT" | "Claude" | "openai-codex" | "claude-code-cli"
        ) {
            self.check_subscription(if provider == "openai-codex" {
                "GPT"
            } else if provider == "claude-code-cli" {
                "Claude"
            } else {
                provider
            })
            .await?;
        }
        let settings = self.settings();
        let inventory = matches!(
            access,
            ToolAccess::Project
                | ToolAccess::IndependentReview
                | ToolAccess::ReadOnly
                | ToolAccess::Proposal
                | ToolAccess::Delegated
        );
        let lease = self.start_pi_session(session)?;
        let managed = self.managed_directory(transcript, dir)?;
        let use_rpc = self.has_native_runtime()
            && !matches!(access, ToolAccess::Fixture | ToolAccess::Routing);
        if prompt.starts_with("\0tiller:turn:") && (!use_rpc || managed.is_none()) {
            return Err(
                "Could not verify the managed Pi runtime for this tracked instruction.".into(),
            );
        }
        #[cfg(target_os = "linux")]
        let supervised_attempt = turn_id
            .filter(|id| supervised_start.is_some() && uuid::Uuid::parse_str(id).is_ok())
            .filter(|_| {
                use_rpc
                    && managed.is_some()
                    && self.supervisor_executable().is_some()
                    && matches!(self.native_registry().owner(transcript), Ok(None))
            });
        #[cfg(windows)]
        let supervised_attempt = turn_id
            .filter(|id| supervised_start.is_some() && uuid::Uuid::parse_str(id).is_ok())
            .filter(|_| {
                use_rpc
                    && managed.is_some()
                    && matches!(self.native_registry().owner(transcript), Ok(None))
            });
        #[cfg(not(any(target_os = "linux", windows)))]
        let supervised_attempt: Option<&str> = None;
        if supervised_start.is_some() && supervised_attempt.is_none() {
            return Err(TurnError::CleanupUnknown {
                metered_tokens: None,
            });
        }
        let keep_worker =
            supervised_attempt.is_none() && use_rpc && mcp.is_none() && images.is_empty();
        let activity_root = dir.canonicalize().ok();
        let runtime_options = self.runtime_options();
        let idle_warming = inventory
            && keep_worker
            && runtime_options.cache_warming == Some(pi_runtime_controls::CacheWarming::Idle);
        #[cfg(windows)]
        let mut key_frame = self.provider_key_frame()?;
        #[cfg(windows)]
        let mut command = self.prepare_runtime_for_attempt_framed(
            inventory || keep_worker,
            &runtime_options,
            None,
            key_frame.as_deref(),
        )?;
        #[cfg(unix)]
        let mut command = self.prepare_runtime_for_attempt(
            inventory || keep_worker,
            &runtime_options,
            supervised_attempt.zip(managed.as_deref()),
        )?;
        #[cfg(target_os = "linux")]
        let supervisor_receipt = supervised_attempt
            .map(|attempt| attempt_supervisor::attach_receipt(&mut command, attempt))
            .transpose()
            .map_err(|_| "Could not prepare the attempt supervisor channel.")?;
        if let Some(directory) = managed.as_ref() {
            self.bind_managed(&mut command, directory, "desktop")?;
        }
        if !idle_warming {
            command.env("TILLER_CLI_TURN", "1");
        }
        let run_consultation = chat_tools
            .as_ref()
            .is_some_and(|tools| tools.run_consultation);
        let profile = match access {
            ToolAccess::Routing => None,
            ToolAccess::Delegated | ToolAccess::None => Some(&settings.profiles.chat),
            _ if chat_tools.is_some() && !run_consultation => Some(&settings.profiles.chat),
            ToolAccess::IndependentReview | ToolAccess::ReadOnly => Some(&settings.profiles.review),
            ToolAccess::Project | ToolAccess::Proposal | ToolAccess::Fixture => {
                Some(&settings.profiles.build)
            }
        };
        let profile_model = profile.and_then(|profile| {
            if provider == "Claude" {
                profile.claude_model.as_deref()
            } else if provider == "GPT" || provider == "openai-codex" {
                profile.gpt_model.as_deref()
            } else {
                None
            }
        });
        let (namespace, general_model) = if provider == "Claude" || provider == "claude-code-cli" {
            configure_claude_bridge(
                &mut command,
                &self.assets,
                &self.claude_bridge,
                &self.claude,
                true,
            );
            ("claude-code-cli", settings.claude_model.as_deref())
        } else if provider == "GPT" || provider == "openai-codex" {
            ("openai-codex", settings.gpt_model.as_deref())
        } else {
            (provider, None)
        };
        let exact = managed
            .as_ref()
            .map(|directory| agent_model(directory, provider))
            .transpose()?
            .flatten();
        let review_requires_exact = managed.as_ref().map(|directory| review_model(directory, provider, exact.as_deref())).transpose()? == Some(true);
        if review_requires_exact && exact.is_none() {
            return Err(TurnError::NotStarted { message: "The approved review model is unavailable. No reply was started.".into() });
        }
        if review_requires_exact && model_override.is_some_and(|model| Some(model) != exact.as_deref()) {
            return Err(TurnError::NotStarted { message: "The approved review model changed. No reply was started.".into() });
        }
        let requested = model_override
            .or(exact.as_deref())
            .or(profile_model)
            .or(general_model);
        let selected_model = self
            .resolve_subscription_model(provider, requested, profile_model.or(general_model))
            .await?;
        enforce_requested_model(
            requested,
            &selected_model,
            chat_tools
                .as_ref()
                .is_some_and(|tools| tools.require_exact_model)
                || review_requires_exact,
        )?;
        if let Some(requested) = requested.filter(|requested| *requested != selected_model) {
            let note = format!(
                "Pi could not use {requested}; using {selected_model} from its available models."
            );
            observe(Some(&note), None);
        }
        let selected_model = selected_model.as_str();
        command
            .env("TILLER_SELECTED_MODEL", selected_model)
            .env("TILLER_SELECTED_PROVIDER", namespace);
        command
            .args([
                "--provider",
                namespace,
                "--model",
                selected_model,
                "--mode",
                if use_rpc { "rpc" } else { "json" },
            ])
            .arg("--session-dir")
            .arg(managed.as_ref().unwrap_or(&self.sessions))
            .args(["--session-id", transcript, "--extension"])
            .arg(self.assets.join("context.ts"))
            .env(
                "TILLER_HOOK_REGISTRY",
                self.assets
                    .parent()
                    .expect("private state")
                    .join("hooks.json"),
            )
            .arg("--extension")
            .arg(self.assets.join("lifecycle.mjs"));
        if !use_rpc {
            command.arg("--print");
        }
        let fixture = matches!(access, ToolAccess::Fixture);
        let isolated = fixture || matches!(access, ToolAccess::Routing);
        if matches!(access, ToolAccess::Routing) {
            command.arg("--no-session");
        }
        let native_mcp = managed.is_none()
            && !isolated
            && !matches!(
                access,
                ToolAccess::Delegated | ToolAccess::IndependentReview
            )
            && settings.native_mcp
            && mcp.is_none();
        let skills = !isolated && settings.skills;
        if let Some(flag) = self.project_resource_flag(dir, !isolated && settings.project_resources)
        {
            command.arg(flag);
        }
        for (disabled, flag) in [
            (isolated || !settings.extensions, "--no-extensions"),
            (!native_mcp, "--no-mcp"),
            (!skills, "--no-skills"),
            (
                isolated || !settings.prompt_templates,
                "--no-prompt-templates",
            ),
            (isolated || !settings.themes, "--no-themes"),
            (
                !settings.context_files || isolated || matches!(access, ToolAccess::None),
                "--no-context-files",
            ),
        ] {
            if disabled {
                command.arg(flag);
            }
        }
        if native_mcp && !settings.extensions {
            command.args(["--extension", "builtin:mcp"]);
        }
        if let Some(thinking) = (chat_tools.is_none() && matches!(access, ToolAccess::Routing))
            .then_some("off")
            .or_else(|| profile.and_then(|profile| profile.thinking.flag()))
            .or_else(|| settings.thinking.flag())
        {
            command.args(["--thinking", thinking]);
        }
        if settings.offline_catalog {
            command.arg("--offline");
        }
        if settings.long_cache {
            command.env("PI_CACHE_RETENTION", "long");
        }
        if self.capture_assembly
            && settings.capture_requests
            && !matches!(access, ToolAccess::Routing)
        {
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
        let (scope, mut tools) = match access {
            ToolAccess::None if skills => ("unscoped", vec!["read"]),
            ToolAccess::None | ToolAccess::Routing => ("unscoped", vec![]),
            ToolAccess::Fixture => ("fixture", vec!["read", "edit", "write"]),
            ToolAccess::Project => ("project", vec!["read", "edit", "write"]),
            ToolAccess::IndependentReview
            | ToolAccess::ReadOnly
            | ToolAccess::Proposal
            | ToolAccess::Delegated => ("review", vec!["read"]),
        };
        if managed.is_some()
            && !matches!(
                access,
                ToolAccess::None | ToolAccess::Delegated | ToolAccess::Routing
            )
        {
            tools.extend_from_slice(SESSION_READ_TOOLS);
            if cfg!(target_os = "linux")
                && self.supervisor_executable().is_some()
                && matches!(
                    access,
                    ToolAccess::Project
                        | ToolAccess::IndependentReview
                        | ToolAccess::ReadOnly
                        | ToolAccess::Proposal
                )
            {
                tools.extend([
                    "vince_project_context",
                    "vince_task_status",
                    "vince_validate_task",
                ]);
            }
            if matches!(access, ToolAccess::Project) {
                tools.extend_from_slice(SESSION_PROJECT_TOOLS);
            }
        }
        if matches!(access, ToolAccess::None)
            && managed
                .as_ref()
                .is_some_and(|dir| dir.join("pa-enabled").exists())
        {
            tools.extend([
                "pa_status",
                "pa_team_details",
                "pa_message",
                "pa_team_templates",
                "pa_recommend_team",
            ]);
        }
        if has_mcp || native_mcp {
            tools.push("mcp__*");
        }
        if matches!(
            access,
            ToolAccess::Project
                | ToolAccess::IndependentReview
                | ToolAccess::ReadOnly
                | ToolAccess::Proposal
        ) {
            if settings.directory_listing {
                tools.push("ls");
            }
            if settings.file_search {
                tools.push("grep");
            }
        }
        if native_mcp {
            command.env("TILLER_NATIVE_MCP", "1");
            if settings.native_tool_search {
                command.env("TILLER_NATIVE_TOOL_SEARCH", "1");
                tools.push("tool_search");
            }
            tools.extend([
                "list_mcp_resources",
                "list_mcp_resource_templates",
                "read_mcp_resource",
            ]);
        }
        let plain_question = chat_tools.is_none() && matches!(access, ToolAccess::Routing);
        if chat_tools.is_none() && !plain_question {
            let harness = self.harness_settings();
            let instructions = if matches!(access, ToolAccess::Delegated) {
                &harness.handoff_prompt
            } else {
                &harness.run_guidance
            };
            if !instructions.trim().is_empty() {
                command.args(["--append-system-prompt", instructions]);
            }
        }
        let workflow_socket = chat_tools.as_ref().map(|tools| tools.socket);
        if managed.is_some()
            && let Some(chat) = &chat_tools
        {
            if chat.review_edits {
                command.env("TILLER_NATIVE_EDIT_MODE", "review");
            }
            if !chat.system_prompt.is_empty() {
                command.args(["--append-system-prompt", chat.system_prompt]);
            }
        }
        if let Some(chat_tools) = chat_tools.filter(|_| managed.is_none()) {
            command
                .env("TILLER_CHAT_TOOLS", "1")
                .env("TILLER_SYSTEM_PROMPT", chat_tools.system_prompt)
                .arg("--extension")
                .arg(self.assets.join("chat-workflow.mjs"));
            if run_consultation {
                command.env("TILLER_RUN_CONSULTATION", "1");
            }
            tools.extend([
                "tiller_task_status",
                "tiller_read_memory",
                "tiller_pace_loop",
                "tiller_list_cluster",
            ]);
            if !run_consultation {
                tools.extend([
                    "tiller_ask_user",
                    "tiller_draft_outbound",
                    "tiller_save_memory",
                ]);
            }
            if chat_tools.can_ask {
                command.env("TILLER_CHAT_CAN_ASK", "1");
                tools.extend(["tiller_list_chats", "tiller_ask_chat", "tiller_reply_peer"]);
            }
            if chat_tools.can_assign {
                command.env("TILLER_CAN_ASSIGN_LANE", "1");
                if chat_tools.can_start {
                    tools.push("tiller_spawn_agent");
                }
            }
            if chat_tools.can_start {
                let inline = (managed.is_some() || matches!(access, ToolAccess::Project))
                    && !run_consultation;
                if inline {
                    command.env("TILLER_INLINE_EDIT", "1");
                }
                if !inline || chat_tools.can_assign {
                    tools.push("tiller_start_task");
                }
                command.env("TILLER_CHAT_CAN_START", "1");
                tools.extend([
                    "tiller_background_check",
                    "tiller_stop_task",
                    "tiller_watch_file",
                ]);
            }
        }
        if tools.is_empty() {
            command.arg("--no-tools");
            if managed.is_some() {
                command
                    .env("TILLER_TOOL_ACCESS", scope)
                    .arg("--extension")
                    .arg(self.assets.join("guard.ts"));
            }
        } else {
            command
                .env("TILLER_TOOL_ACCESS", scope)
                .env(
                    "TILLER_PRIVATE_STATE",
                    self.assets.parent().expect("assets inside state"),
                )
                .args(["--tools", &tools.join(","), "--extension"])
                .arg(self.assets.join("guard.ts"));
        }
        // Leave headroom below Linux's limit for a single argument. The frame
        // keeps whitespace intact when Pi trims the piped input before hooks.
        let framed_stdin = !use_rpc && (prompt.len() >= 96 * 1024 || prompt.contains('\0'));
        let literal_at = !use_rpc && !framed_stdin && prompt.starts_with('@');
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
        if managed.is_some() {
            command.env_remove("TILLER_VINCE_HELPER");
            if cfg!(target_os = "linux")
                && let Some(helper) = self.supervisor_executable()
            {
                command.env("TILLER_VINCE_HELPER", helper);
            }
            command
                .arg("--extension")
                .arg(self.assets.join("native-owner.mjs"));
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
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if use_rpc {
            command
                .env("TILLER_RPC_BOUNDARY", "1")
                .stdin(Stdio::piped());
        } else if framed_stdin {
            command.arg("--").stdin(Stdio::piped());
        } else {
            command.arg("--").arg(prompt.as_ref()).stdin(Stdio::null());
        }
        #[cfg(windows)]
        if key_frame.is_some() {
            command.stdin(Stdio::piped());
        }
        if let Some(socket) = workflow_socket.filter(|_| !keep_worker) {
            command.env("TILLER_CHAT_WORKFLOW", socket);
        }
        let worker_key = keep_worker.then(|| WorkerKey::for_command(&command, dir));
        let inventory_lease = activity_root
            .as_ref()
            .filter(|_| inventory || keep_worker)
            .map(|path| self.track_pi_inventory(path.clone(), lease.epoch.number));
        let initial_sources = worker_key
            .as_ref()
            .and_then(|_| pi_worker::WorkerSources::capture(dir, None));
        let parked = if supervised_attempt.is_some() {
            None
        } else {
            tokio::time::timeout(
                Duration::from_secs(5),
                self.take_parked_pi(&lease, transcript, worker_key.as_ref()),
            ).await.map_err(|_| TurnError::NotStarted {
                message: "The previous session is still completing background work. Try again when it finishes.".into(),
            })?
        };
        let reused = parked.is_some();
        #[cfg(windows)]
        let mut supervised_job = None;
        let (
            mut child,
            stdout,
            stderr,
            stdin,
            binding,
            initial_inventory,
            loaded_sources,
            mail_fence,
        ) = if let Some(mut worker) = parked {
            #[cfg(windows)]
            if let Some(mut frame) = key_frame.take() {
                frame.fill(0);
            }
            if let (Some(snapshot), Some(path)) = (&mut worker.inventory, &activity_root) {
                snapshot.cache_owner = Some(lease.epoch.number);
                self.store_pi_inventory(path.clone(), snapshot.clone());
            }
            worker
                .set_workflow(workflow_socket)
                .map_err(|_| "Could not renew the Pi chat workflow.")?;
            (
                worker.child,
                worker.output,
                worker.diagnostics,
                Some(worker.input),
                worker.binding,
                worker.inventory,
                Some(worker.loaded_sources),
                worker.mail_fence,
            )
        } else {
            let binding = workflow_socket
                .filter(|_| keep_worker)
                .map(|socket| self.new_turn_binding(socket))
                .transpose()
                .map_err(|_| "Could not bind the Pi chat workflow.")?;
            if let Some(file) = &binding {
                command.env(WORKFLOW_FILE, file.path());
            }
            #[cfg(windows)]
            let mut child = if let Some(attempt) = supervised_attempt {
                let (child, tracked) = solo_windows::spawn(
                    &mut command,
                    &self.native_registry(),
                    transcript,
                    attempt,
                    supervised_start,
                )?;
                supervised_job = Some(tracked);
                child
            } else {
                command.spawn().map_err(|e| TurnError::NotStarted {
                    message: format!("Provider process could not start ({:?}).", e.kind()),
                })?
            };
            #[cfg(unix)]
            let mut child = command.spawn().map_err(|e| TurnError::NotStarted {
                message: format!("Provider process could not start ({:?}).", e.kind()),
            })?;
            if let Some(started) = supervised_start {
                started.store(true, std::sync::atomic::Ordering::Release);
            }
            let stdout =
                BufReader::new(child.stdout.take().ok_or("Could not read Pi output.")?).lines();
            let stderr = BufReader::new(
                child
                    .stderr
                    .take()
                    .ok_or("Could not read Pi diagnostics.")?,
            )
            .lines();
            #[cfg(unix)]
            let stdin = child.stdin.take();
            #[cfg(windows)]
            let stdin = {
                let mut stdin = child.stdin.take();
                if let Some(mut frame) = key_frame.take() {
                    let sent = match stdin.as_mut() {
                        Some(input) => matches!(
                            tokio::time::timeout(Duration::from_secs(10), input.write_all(&frame))
                                .await,
                            Ok(Ok(()))
                        ),
                        None => false,
                    };
                    frame.fill(0);
                    if !sent {
                        let _ = child.start_kill();
                        return Err(TurnError::CleanupUnknown {
                            metered_tokens: None,
                        });
                    }
                    if !use_rpc && !framed_stdin {
                        stdin = None;
                    }
                }
                stdin
            };
            (child, stdout, stderr, stdin, binding, None, None, None)
        };
        drop(command);
        let mut child = Some(child);
        #[cfg(target_os = "linux")]
        let mut supervisor_observer = supervisor_receipt.map(|receipt| {
            let mut helper = child.take().expect("supervised helper exists");
            tokio::spawn(async move {
                let status = helper.wait().await?;
                if !status.success() {
                    return Err(std::io::Error::other("attempt supervisor failed"));
                }
                receipt.validate().await
            })
        });
        #[cfg(windows)]
        let (mut cleanup_start, mut supervisor_observer) = if let Some(tracked) = supervised_job {
            let helper = child.take().expect("supervised process exists");
            let (start, observer) = solo_windows::observe(
                tracked,
                helper,
                self.native_registry(),
                transcript.to_owned(),
                supervised_attempt
                    .expect("supervised attempt exists")
                    .to_owned(),
            );
            (Some(start), Some(observer))
        } else {
            (None, None)
        };
        let (live_registration, mut live_inputs) = if use_rpc {
            let (registration, inputs) = self.register_live_pi(session, turn_id);
            (Some(registration), Some(inputs))
        } else {
            (None, None)
        };
        let live_ready = live_registration
            .as_ref()
            .map(|registration| registration.ready.clone());
        let live_retry = live_registration
            .as_ref()
            .map(|registration| registration.retry.clone());
        let live_pending = live_registration
            .as_ref()
            .map(|registration| registration.pending.clone());
        let live_steps = live_registration
            .as_ref()
            .map(|registration| registration.steps.clone());
        let live_text = live_registration
            .as_ref()
            .map(|registration| registration.text.clone());
        let _live_registration = &live_registration;
        let prompt_id = format!("tiller-turn-{}", lease.epoch.number);
        let input_prefix = format!("tiller-live-{}-", lease.epoch.number);
        let turn = Box::pin(async {
            let (finished, mut draining) = tokio::sync::watch::channel(false);
            let mut close_input = draining.clone();
            #[derive(Clone, Copy, PartialEq, Eq)]
            enum PendingInputKind {
                Queued,
                RetryCancel,
                AbortTurn,
            }
            let pending_input = std::sync::Mutex::new(HashMap::new());
            let abort_written = std::sync::atomic::AtomicBool::new(false);
            let send_prompt = async {
                let mut stdin = stdin;
                if let Some(input) = &mut stdin {
                    if use_rpc {
                        use serde_json::json;
                        let line = json!({"type":"prompt","id":prompt_id,"message":prompt})
                            .to_string()
                            + "\n";
                        input.write_all(line.as_bytes()).await?;
                        if let Some(inputs) = &mut live_inputs {
                            let mut request_id = 0u64;
                            loop {
                                let update = tokio::select! {
                                    biased;
                                    _ = close_input.changed() => break,
                                    update = inputs.recv() => update,
                                };
                                let Some(update) = update else { break };
                                if let Some(id) = &update.retry_id {
                                    let valid = live_retry.as_ref().is_some_and(|retry| {
                                        retry
                                            .lock()
                                            .unwrap_or_else(|error| error.into_inner())
                                            .as_ref()
                                            .is_some_and(|retry| &retry.id == id && retry.waiting())
                                    });
                                    if !valid {
                                        let _ = update
                                            .result
                                            .send(Err("Pi is not waiting to retry this request."));
                                        continue;
                                    }
                                    if pending_input
                                        .lock()
                                        .unwrap_or_else(|error| error.into_inner())
                                        .values()
                                        .any(|(_, kind)| *kind == PendingInputKind::RetryCancel)
                                    {
                                        let _ = update
                                            .result
                                            .send(Err("A retry cancellation is already pending."));
                                        continue;
                                    }
                                }
                                request_id += 1;
                                let id = format!("{input_prefix}{request_id}");
                                let line = update
                                    .input
                                    .rpc_message(&id, update.retry_id.as_deref())
                                    .to_string()
                                    + "\n";
                                pending_input
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner())
                                    .insert(
                                        request_id,
                                        (
                                            update.result,
                                            match &update.input {
                                                LivePiInput::AbortRetry => {
                                                    PendingInputKind::RetryCancel
                                                }
                                                LivePiInput::AbortTurn { .. } => {
                                                    PendingInputKind::AbortTurn
                                                }
                                                _ => PendingInputKind::Queued,
                                            },
                                        ),
                                    );
                                if matches!(update.input, LivePiInput::AbortTurn { .. }) {
                                    abort_written.store(true, std::sync::atomic::Ordering::Release);
                                }
                                if input.write_all(line.as_bytes()).await.is_err() {
                                    break;
                                }
                            }
                        }
                    } else {
                        input.write_all(b".").await?;
                        input.write_all(prompt.as_bytes()).await?;
                        input.write_all(b".").await?;
                    }
                }
                Ok::<_, std::io::Error>(if keep_worker { stdin } else { None })
            };
            let read_turn = async {
                let mut lines = stdout;
                let mut result = PiEvents::default();
                let mut handled_command = false;
                let mut completed_prompt: Option<Value> = None;
                let mut abort_drain_deadline = None;
                loop {
                    let next = if let Some(deadline) = abort_drain_deadline {
                        match tokio::time::timeout_at(deadline, lines.next_line()).await {
                            Ok(Ok(line)) => line,
                            Ok(Err(_)) => {
                                let _ = finished.send(true);
                                return Err("Could not read Pi output.".into());
                            }
                            Err(_) => {
                                let mut pending = pending_input
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner());
                                let abort = pending.iter().find_map(|(number, (_, kind))| {
                                    (*kind == PendingInputKind::AbortTurn).then_some(*number)
                                });
                                if let Some((ack, _)) =
                                    abort.and_then(|number| pending.remove(&number))
                                {
                                    let _ = ack.send(Err("Pi did not confirm the stop request; the outcome is unknown."));
                                }
                                let _ = finished.send(true);
                                let success = completed_prompt
                                    .as_ref()
                                    .is_some_and(|value| value["success"] == true);
                                return Ok((result, success, None));
                            }
                        }
                    } else {
                        match lines.next_line().await {
                            Ok(line) => line,
                            Err(_) => {
                                let _ = finished.send(true);
                                return Err("Could not read Pi output.".into());
                            }
                        }
                    };
                    let Some(line) = next else { break };
                    if let Ok(value) = serde_json::from_str::<Value>(&line) {
                        if let Some(registration) = _live_registration.as_ref() {
                            match value["type"].as_str() {
                                Some("operation_started") => {
                                    result.success_entry = None;
                                    result.failure_entry = None;
                                    registration.operation_event(&value, &prompt_id);
                                }
                                Some("operation_message_persisted") => {
                                    result.success_entry = None;
                                    result.failure_entry = None;
                                    if let (Some(operation), Some(entry)) =
                                        (value["operationId"].as_str(), value["entryId"].as_str())
                                        && !entry.is_empty()
                                        && registration.owns_current_operation(operation)
                                    {
                                        if value["stopReason"] == "stop" {
                                            result.success_entry =
                                                Some((operation.to_owned(), entry.to_owned()));
                                        } else if value["stopReason"] == "error" {
                                            result.failure_entry =
                                                Some((operation.to_owned(), entry.to_owned()));
                                        }
                                    }
                                }
                                Some("operation_stop_requested") => {
                                    if let Some(id) = value["operationId"]
                                        .as_str()
                                        .filter(|id| registration.owns_operation(id))
                                    {
                                        result.owned_stop_id = Some(id.to_owned());
                                    }
                                }
                                Some(
                                    "operation_queued"
                                    | "operation_scope_unavailable"
                                    | "operation_failed",
                                ) => {
                                    result.success_entry = None;
                                    result.failure_entry = None;
                                    registration.clear_operation();
                                }
                                Some("agent_settled") => {
                                    if value["aborted"] == true
                                        || !value["operationId"].as_str().is_some_and(|op| {
                                            registration.owns_current_operation(op)
                                        })
                                    {
                                        result.success_entry = None;
                                        result.failure_entry = None;
                                    }
                                    registration.clear_operation();
                                }
                                _ => {}
                            }
                        }
                        if let Some(steps) = &live_steps {
                            steps
                                .lock()
                                .unwrap_or_else(|error| error.into_inner())
                                .record(&value);
                        }
                        if let Some(text) = assistant_delta(&value) {
                            if let Some(live_text) = &live_text {
                                let mut saved =
                                    live_text.lock().unwrap_or_else(|error| error.into_inner());
                                let mut end =
                                    32_000usize.saturating_sub(saved.len()).min(text.len());
                                while !text.is_char_boundary(end) {
                                    end -= 1;
                                }
                                saved.push_str(&text[..end]);
                            }
                            delta(Some(text));
                        } else if value["type"] == "agent_end" && value["willRetry"] == true {
                            if let Some(live_text) = &live_text {
                                live_text
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner())
                                    .clear();
                            }
                            delta(None);
                        }
                        match value["type"].as_str() {
                            Some("queue_update") => {
                                if let (Some(pending), Some(steering), Some(follow_up)) = (
                                    &live_pending,
                                    value["steering"].as_array(),
                                    value["followUp"].as_array(),
                                ) {
                                    *pending.lock().unwrap_or_else(|error| error.into_inner()) =
                                        PiPendingInput {
                                            steering: steering.len(),
                                            follow_up: follow_up.len(),
                                        };
                                }
                            }
                            Some("auto_retry_start") => {
                                if let Some(retry) = &live_retry {
                                    *retry.lock().unwrap_or_else(|error| error.into_inner()) =
                                        PiRetryStatus::scheduled(&value);
                                }
                            }
                            Some("turn_start" | "auto_retry_end" | "agent_settled") => {
                                if let Some(retry) = &live_retry {
                                    *retry.lock().unwrap_or_else(|error| error.into_inner()) = None;
                                }
                                let cancelled = value["type"] == "auto_retry_end"
                                    && value["finalError"] == "Retry cancelled";
                                let mut pending = pending_input
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner());
                                let cancel = pending.iter().find_map(|(number, (_, kind))| {
                                    (*kind == PendingInputKind::RetryCancel).then_some(*number)
                                });
                                if let Some((ack, _)) =
                                    cancel.and_then(|number| pending.remove(&number))
                                {
                                    let _ = ack.send(if cancelled {
                                        Ok(())
                                    } else {
                                        Err("Pi is no longer waiting to retry this request.")
                                    });
                                }
                            }
                            _ => {}
                        }
                        let summary = result.record(&value);
                        let tool = ToolEvent::parse(&value, dir);
                        if summary.is_some() || tool.is_some() {
                            observe(summary, tool);
                        }
                        if use_rpc
                            && value["type"] == "response"
                            && value["id"] == prompt_id
                            && value["success"] == false
                        {
                            let _ = finished.send(true);
                            return Err(TurnError::from(
                                "Pi could not start the prompt in RPC mode.",
                            ));
                        }
                        if value["type"] == "response"
                            && value["id"] == prompt_id
                            && value["success"] == true
                            && value["data"]["disposition"] == "started"
                            && let Some(ready) = &live_ready
                        {
                            ready.store(true, std::sync::atomic::Ordering::Release);
                        }
                        if use_rpc
                            && value["type"] == "response"
                            && value["id"] == prompt_id
                            && value["success"] == true
                            && value["data"]["disposition"] == "handled"
                        {
                            handled_command = true;
                            result.final_text = Some("Pi handled this as a command.".into());
                            result.settled = true;
                        }
                        if use_rpc
                            && value["type"] == "response"
                            && let Some(number) = value["id"]
                                .as_str()
                                .and_then(|id| id.strip_prefix(&input_prefix))
                                .and_then(|id| id.parse::<u64>().ok())
                        {
                            let mut pending = pending_input
                                .lock()
                                .unwrap_or_else(|error| error.into_inner());
                            // The adapter's RPC acknowledgement only confirms it received the
                            // command. Wait for Pi's retry event to confirm the cancellation.
                            if value["success"] == true
                                && pending
                                    .get(&number)
                                    .is_some_and(|(_, kind)| *kind == PendingInputKind::RetryCancel)
                            {
                                continue;
                            }
                            let Some((ack, kind)) = pending.remove(&number) else {
                                continue;
                            };
                            drop(pending);
                            let success = value["success"] == true
                                && (kind != PendingInputKind::Queued
                                    || value["data"]["disposition"] == "queued");
                            if kind == PendingInputKind::AbortTurn
                                && value["success"] == false
                                && let Some(registration) = _live_registration.as_ref()
                            {
                                registration.abort_rejected();
                            }
                            let note = match (success, kind) {
                                (true, PendingInputKind::AbortTurn) => {
                                    "Pi acknowledged the stop request; the reply outcome is still being checked."
                                }
                                (false, PendingInputKind::AbortTurn) => {
                                    if value["success"] == false {
                                        "Pi rejected the stop request."
                                    } else {
                                        "Pi returned an unclear stop response; the outcome is unknown."
                                    }
                                }
                                (true, PendingInputKind::Queued) => {
                                    "Pi queued the live instruction."
                                }
                                (_, PendingInputKind::RetryCancel) => {
                                    "Pi rejected the retry cancellation request."
                                }
                                (false, PendingInputKind::Queued)
                                    if value["data"]["disposition"] == "handled" =>
                                {
                                    "A Pi extension consumed the instruction before it could be queued."
                                }
                                (false, PendingInputKind::Queued) => {
                                    "Pi did not queue the live instruction."
                                }
                            };
                            let _ = ack.send(if success { Ok(()) } else { Err(note) });
                            result.events.push(note.into());
                            observe(Some(note), None);
                        }
                        if let Some(ready) = &live_ready {
                            match value["type"].as_str() {
                                Some("agent_start") => {
                                    ready.store(true, std::sync::atomic::Ordering::Release)
                                }
                                Some("agent_settled") => {
                                    ready.store(false, std::sync::atomic::Ordering::Release)
                                }
                                _ => {}
                            }
                        }
                        if use_rpc && value["type"] == "tiller_prompt_complete" {
                            if let Some(ready) = &live_ready {
                                ready.store(false, std::sync::atomic::Ordering::Release);
                            }
                            let abort_pending = pending_input
                                .lock()
                                .unwrap_or_else(|error| error.into_inner())
                                .values()
                                .any(|(_, kind)| *kind == PendingInputKind::AbortTurn);
                            if abort_pending {
                                completed_prompt = Some(value);
                                abort_drain_deadline =
                                    Some(tokio::time::Instant::now() + Duration::from_secs(2));
                                continue;
                            }
                            let _ = finished.send(true);
                            // An abort reply may arrive after prompt completion. Never park this worker with unread RPC output.
                            let can_reuse = !handled_command
                                && !abort_written.load(std::sync::atomic::Ordering::Acquire)
                                && value["session"] == transcript
                                && value["provider"] == namespace
                                && value["model"] == selected_model
                                && value["queued"] == 0;
                            return Ok((
                                result,
                                value["success"] == true,
                                (can_reuse || supervised_attempt.is_some()).then_some(lines),
                            ));
                        }
                        if let Some(complete) = &completed_prompt {
                            let abort_pending = pending_input
                                .lock()
                                .unwrap_or_else(|error| error.into_inner())
                                .values()
                                .any(|(_, kind)| *kind == PendingInputKind::AbortTurn);
                            if !abort_pending {
                                let _ = finished.send(true);
                                return Ok((result, complete["success"] == true, None));
                            }
                        }
                    }
                }
                let _ = finished.send(true);
                if let Some(complete) = &completed_prompt {
                    return Ok((result, complete["success"] == true, None));
                }
                let Some(child) = child.as_mut() else {
                    return Err("Pi ended before its supervised turn completed.".into());
                };
                let success = tokio::time::timeout(Duration::from_secs(2), child.wait())
                    .await
                    .map_err(|_| "Pi closed its output but did not exit.")?
                    .map_err(|_| "Pi process did not exit cleanly.")?
                    .success();
                Ok::<_, TurnError>((result, success && !use_rpc, None))
            };
            let read_context = async {
                let mut lines = stderr;
                let mut context = None;
                let mut assembly = Vec::new();
                let mut inventory = initial_inventory;
                let mut loaded_sources = loaded_sources;
                let mut warm_meter = TurnCacheMeter::default();
                let mut attached = 0usize;
                let mut unavailable_model = false;
                let mut drain_until = None;
                loop {
                    let next = if let Some(deadline) = drain_until {
                        tokio::time::timeout_at(deadline, lines.next_line())
                            .await
                            .ok()
                            .and_then(Result::ok)
                            .flatten()
                    } else if use_rpc {
                        tokio::select! {
                            line = lines.next_line() => line.ok().flatten(),
                            _ = draining.changed() => {
                                drain_until = Some(tokio::time::Instant::now() + Duration::from_millis(30));
                                continue;
                            }
                        }
                    } else {
                        lines.next_line().await.ok().flatten()
                    };
                    let Some(line) = next else { break };
                    let mut inventory_changed = false;
                    if line == "TILLER_MODEL_UNAVAILABLE" {
                        unavailable_model = true;
                    } else if let Some(count) = line.strip_prefix("TILLER_IMAGES_ATTACHED ") {
                        attached = count.parse::<usize>().unwrap_or_default();
                    } else if let Some(record) = line.strip_prefix("TILLER_CONTEXT ") {
                        if let Ok(report) = serde_json::from_str::<ContextUsage>(record) {
                            context = Some(report);
                        }
                    } else if let Some(record) = line.strip_prefix("TILLER_PI_SOURCES ")
                        && record.len() <= 512 * 1024
                    {
                        loaded_sources = serde_json::from_str::<pi_worker::LoadedSources>(record)
                            .ok()
                            .filter(|sources| {
                                sources.len() <= 800
                                    && sources.keys().all(|path| path.is_absolute())
                            });
                    } else if let Some(record) = line.strip_prefix("TILLER_PI_INVENTORY ")
                        && record.len() <= 512 * 1024
                        && let Ok(mut snapshot) = serde_json::from_str::<PiInventory>(record)
                    {
                        if snapshot.truncated {
                            loaded_sources = None;
                        }
                        snapshot.cache_activity = inventory
                            .as_ref()
                            .and_then(|previous| previous.cache_activity.clone());
                        if let Some(previous_status) = inventory
                            .as_ref()
                            .and_then(|snapshot| snapshot.effective.as_ref())
                            .and_then(|effective| effective.get("cache_status"))
                            && let Some(current) =
                                snapshot.effective.as_mut().and_then(Value::as_object_mut)
                        {
                            current.insert("cache_status".into(), previous_status.clone());
                        }
                        if let (Some(previous), Some(current)) =
                            (&inventory, snapshot.effective.as_ref())
                            && let Some(_) = previous.effective.as_ref()
                            && previous.model.is_some()
                            && let Some(mut effective) = current.as_object().cloned()
                        {
                            if let Some(model_options) = previous
                                .effective
                                .as_ref()
                                .and_then(|value| value.get("model_compaction"))
                            {
                                effective.insert("model_compaction".into(), model_options.clone());
                            }
                            let mut snapshot = snapshot;
                            snapshot.effective = Some(Value::Object(effective));
                            snapshot.active_tools.clone_from(&previous.active_tools);
                            snapshot.resources.extend(
                                previous
                                    .resources
                                    .iter()
                                    .filter(|item| {
                                        item.kind == "MCP" || item.kind == "MCP connection"
                                    })
                                    .cloned(),
                            );
                            snapshot.model.clone_from(&previous.model);
                            snapshot.provider.clone_from(&previous.provider);
                            inventory = Some(snapshot);
                        } else {
                            inventory = Some(snapshot);
                        }
                        inventory_changed = true;
                    } else if let Some(record) = line.strip_prefix("TILLER_PI_MCP ")
                        && record.len() <= 8192
                        && let Ok(connection) =
                            serde_json::from_str::<pi_runtime_controls::PiResource>(record)
                        && let Some(snapshot) = &mut inventory
                    {
                        if let Some(previous) = snapshot.resources.iter_mut().find(|item| {
                            item.kind == connection.kind
                                && item.name == connection.name
                                && item.path == connection.path
                        }) {
                            if connection.status != "closed" {
                                *previous = connection;
                            }
                        } else if snapshot.resources.len() < 500 {
                            snapshot.resources.push(connection);
                        }
                        inventory_changed = true;
                    } else if let Some(record) = line.strip_prefix("TILLER_PI_CACHE ")
                        && let Some(snapshot) = &mut inventory
                    {
                        snapshot.note_cache_event(record);
                        if record.len() <= 2048
                            && let Ok(event) = serde_json::from_str::<Value>(record)
                        {
                            warm_meter.record(&event);
                        }
                        inventory_changed = true;
                    } else if let Some(record) = line.strip_prefix("TILLER_PI_ACTIVE ")
                        && record.len() <= 256 * 1024
                        && let Ok(active) = serde_json::from_str::<PiInventory>(record)
                        && let Some(snapshot) = &mut inventory
                    {
                        snapshot.active_tools = active.active_tools;
                        snapshot.resources.retain(|entry| entry.kind != "MCP");
                        snapshot.resources.extend(active.resources);
                        snapshot.provider = active.provider;
                        snapshot.model = active.model;
                        if let (Some(target), Some(details)) = (
                            snapshot.effective.as_mut().and_then(Value::as_object_mut),
                            active
                                .effective
                                .and_then(|value| value.as_object().cloned()),
                        ) {
                            target.extend(details);
                        }
                        inventory_changed = true;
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
                    if inventory_changed
                        && let (Some(path), Some(snapshot)) = (&activity_root, &mut inventory)
                    {
                        snapshot.cache_owner = Some(lease.epoch.number);
                        self.store_pi_inventory(path.clone(), snapshot.clone());
                    }
                }
                (
                    context,
                    assembly,
                    attached,
                    unavailable_model,
                    inventory,
                    loaded_sources,
                    warm_meter.usage,
                    lines,
                )
            };
            let (
                turn,
                (
                    mut context,
                    assembly,
                    attached,
                    unavailable_model,
                    mut inventory,
                    loaded_sources,
                    warming_usage,
                    stderr,
                ),
                sent,
            ) = tokio::join!(read_turn, read_context, send_prompt);
            #[cfg(windows)]
            if let Some(start) = cleanup_start.take() {
                let _ = start.send(());
            }
            if let Some(context) = &mut context {
                context.worker_reused = reused;
            }
            if let Some(snapshot) = &mut inventory
                && let Some(path) = activity_root
            {
                snapshot.cache_owner = Some(lease.epoch.number);
                self.store_pi_inventory(path, snapshot.clone());
                if let Err(error) = self.persist_pi_inventories() {
                    eprintln!("Could not save Pi resource inventory: {error}");
                }
            }
            let (mut turn, success, stdout) = match turn {
                Ok(turn) => turn,
                Err(problem) => {
                    #[cfg(any(target_os = "linux", windows))]
                    if let Some(mut observer) = supervisor_observer.take() {
                        let mut diagnostics = stderr;
                        tokio::spawn(async move {
                            while let Ok(Some(_)) = diagnostics.next_line().await {}
                        });
                        if matches!(
                            tokio::time::timeout(Duration::from_secs(12), &mut observer).await,
                            Ok(Ok(Ok(())))
                        ) {
                            return Err(TurnError::CleanedUnknown {
                                message: problem.to_string(),
                                metered_tokens: problem.metered_tokens(),
                            });
                        }
                        return Err(TurnError::CleanupUnknown {
                            metered_tokens: problem.metered_tokens(),
                        });
                    }
                    return Err(problem);
                }
            };
            if turn.owned_stop_id.is_some()
                || turn.success_entry.is_some()
                || turn.failure_entry.is_some()
            {
                let entries = if managed.is_some() {
                    self.native_registry().entries(transcript).ok()
                } else {
                    private_transcript_entries(&self.sessions, dir, transcript)
                };
                if let Some(entries) = entries {
                    turn.verify_owned_abort(&entries);
                    turn.verify_owned_success(&entries);
                    turn.verify_owned_failure(&entries);
                }
            }
            turn.cache_warm_usage = warming_usage;
            if !matches!(access, ToolAccess::Proposal) {
                turn.output_truncated = false;
            }
            let mut outcome = if unavailable_model {
                Err("The selected model is no longer available. Choose another model in Pi settings.".into())
            } else if attached != images.len() {
                Err("Pi did not confirm the approved images. Choose an image-capable model and retry.".into())
            } else {
                turn.finish(success, context)
            };
            #[cfg(any(target_os = "linux", windows))]
            if let Some(mut observer) = supervisor_observer.take() {
                // Keep draining output while the owned process boundary
                // waits for cleanup.
                if let Some(mut output) = stdout {
                    tokio::spawn(
                        async move { while let Ok(Some(_)) = output.next_line().await {} },
                    );
                }
                let mut diagnostics = stderr;
                tokio::spawn(
                    async move { while let Ok(Some(_)) = diagnostics.next_line().await {} },
                );
                let verified = matches!(
                    tokio::time::timeout(Duration::from_secs(12), &mut observer).await,
                    Ok(Ok(Ok(())))
                );
                match &mut outcome {
                    Err(TurnError::Aborted {
                        local_cleanup_verified,
                        ..
                    })
                    | Err(TurnError::TerminalFailure {
                        local_cleanup_verified,
                        ..
                    }) => *local_cleanup_verified = Some(verified),
                    _ => {}
                }
                if !verified
                    && !matches!(
                        &outcome,
                        Err(TurnError::Aborted { .. } | TurnError::TerminalFailure { .. })
                    )
                {
                    return Err(TurnError::CleanupUnknown {
                        metered_tokens: outcome.as_ref().err().and_then(TurnError::metered_tokens),
                    });
                }
                outcome = match outcome {
                    Err(TurnError::Other {
                        message,
                        metered_tokens,
                    }) if verified => Err(TurnError::CleanedUnknown {
                        message,
                        metered_tokens,
                    }),
                    other => other,
                };
                let mut response = outcome?;
                sent.map_err(|_| "Could not send the complete prompt to Pi.")?;
                response.assembly = assembly;
                return Ok(response);
            }
            let mut response = outcome?;
            let stdin = sent.map_err(|_| "Could not send the complete prompt to Pi.")?;
            // An input hook can outlive the primary prompt. Retire this worker if
            // any steering frame was sent and has yet to be consumed or rejected.
            let no_pending_input = pending_input
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .is_empty();
            if let (
                Some(input),
                Some(output),
                Some(key),
                Some(initial_sources),
                Some(loaded_sources),
            ) = (stdin, stdout, worker_key, initial_sources, loaded_sources)
                && no_pending_input
                && pi_worker::WorkerSources::capture(dir, None).as_ref() == Some(&initial_sources)
            {
                self.park_pi(
                    &lease,
                    transcript,
                    key,
                    PiWorker {
                        child: child.expect("unsupervised worker exists"),
                        input,
                        output,
                        diagnostics: stderr,
                        inventory,
                        loaded_sources,
                        binding,
                        mail_fence,
                    },
                    inventory_lease,
                );
            }
            response.assembly = assembly;
            Ok(response)
        });
        if matches!(access, ToolAccess::Routing) {
            tokio::time::timeout(Duration::from_secs(35), turn)
                .await
                .map_err(|_| TurnError::from("Pi routing timed out."))?
        } else {
            turn.await
        }
    }
}

// Read only a uniquely named transcript in Pi's private session directory. Missing,
// ambiguous, oversized or malformed history cannot establish a cancellation receipt.
fn private_transcript_entries(sessions: &Path, dir: &Path, session: &str) -> Option<Vec<Value>> {
    const LIMIT: u64 = 64 * 1024 * 1024;
    if session.is_empty()
        || session.len() > 200
        || !session
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    let suffix = format!("_{session}.jsonl");
    let mut matches = fs::read_dir(sessions)
        .ok()?
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.ends_with(&suffix))
        });
    let path = matches.next()?.path();
    if matches.next().is_some() {
        return None;
    }
    let file = tiller_native_sessions::open_evidence_no_follow(&path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    let mut entries = Vec::new();
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        if !line.ends_with(b"\n") {
            break;
        }
        entries.push(serde_json::from_slice::<Value>(line).ok()?);
    }
    let header = entries.first()?;
    if header["type"] != "session"
        || header["id"] != session
        || fs::canonicalize(header["cwd"].as_str()?).ok()? != dir.canonicalize().ok()?
    {
        return None;
    }
    Some(entries)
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
                    Some(other) if !other.is_empty() => other,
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
                            model: model.to_owned(),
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

/// Why a provider that takes an API key turned the request away, as a fixed sentence. Pi's message starts with the HTTP
/// status; its other words may hold account details, so they are never shown.
fn key_refusal(message: &Value) -> Option<&'static str> {
    if matches!(
        message["provider"].as_str(),
        None | Some("openai-codex" | "claude-code-cli")
    ) {
        return None;
    }
    let error = message["errorMessage"].as_str()?.trim();
    match error.split(|c: char| !c.is_ascii_digit()).next()? {
        "401" => Some(
            "The provider refused the API key. Check the key in Settings, Models, then send again.",
        ),
        "402" => Some(
            "The provider says this account has no credit left. Add credit with the provider, then send again.",
        ),
        _ => None,
    }
}

#[derive(Default)]
struct PiEvents {
    events: Vec<String>,
    final_text: Option<String>,
    settled: bool,
    provider_failure: bool,
    provider_aborted: bool,
    settlement_aborted: bool,
    owned_stop_id: Option<String>,
    persisted_abort_id: Option<String>,
    persisted_abort_entry: Option<String>,
    verified_abort_partial: Option<String>,
    verified_abort_provider_group_exited: bool,
    settled_operation_id: Option<String>,
    success_entry: Option<(String, String)>,
    verified_success: bool,
    failure_entry: Option<(String, String)>,
    verified_failure: bool,
    network_failure: bool,
    codex_usage_limit_notice: bool,
    key_refusal: Option<&'static str>,
    claude_safety_rejection: bool,
    output_truncated: bool,
    retry_cancelled: bool,
    usage_limit: bool,
    connector_started: bool,
    response_usage: Option<ResponseUsage>,
    turn_usage: Option<ResponseUsage>,
    compaction_usage: Option<ResponseUsage>,
    cache_warm_usage: Option<ResponseUsage>,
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
                    self.provider_aborted = message["stopReason"] == "aborted";
                    self.network_failure = message["stopReason"] == "error"
                        && message["errorMessage"]
                            .as_str()
                            .is_some_and(|error| error.trim().eq_ignore_ascii_case("fetch failed"));
                    self.key_refusal = (message["stopReason"] == "error")
                        .then(|| key_refusal(message))
                        .flatten();
                    self.claude_safety_rejection = message["stopReason"] == "error"
                        && message["provider"] == "claude-code-cli"
                        && message["errorMessage"].as_str().is_some_and(|error| {
                            error.starts_with("claude-code-pi: API Error:")
                                && error.contains("safeguards flagged this message")
                        });
                    self.output_truncated = message["stopReason"] == "length";
                    self.codex_usage_limit_notice = message["stopReason"] == "error"
                        && message["provider"] == "openai-codex"
                        && message["errorMessage"].as_str().is_some_and(|error| {
                            error.trim().eq_ignore_ascii_case(
                                "Codex error: The usage limit has been reached",
                            )
                        });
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
            Some("auto_retry_start") => {
                let attempt = value["attempt"].as_u64()?;
                let limit = value["maxAttempts"].as_u64()?;
                let delay = value["delayMs"].as_u64()?;
                self.events
                    .push(format!("Pi retry {attempt} of {limit} in {delay} ms."));
                return self.events.last().map(String::as_str);
            }
            Some("auto_retry_end") => {
                self.retry_cancelled = value["finalError"] == "Retry cancelled";
                let outcome = if self.retry_cancelled {
                    "cancelled"
                } else if value["success"] == true {
                    "recovered"
                } else {
                    "failed"
                };
                self.events.push(format!("Pi retry {outcome}."));
                return self.events.last().map(String::as_str);
            }
            Some("operation_message_persisted")
                if value["stopReason"] == "aborted"
                    && value["entryId"].as_str().is_some_and(|id| !id.is_empty()) =>
            {
                self.persisted_abort_id = value["operationId"].as_str().map(str::to_owned);
                self.persisted_abort_entry = value["entryId"].as_str().map(str::to_owned);
            }
            Some("agent_settled") => {
                self.settlement_aborted = value["aborted"] == true;
                self.settled_operation_id = value["operationId"].as_str().map(str::to_owned);
                self.settled = value["aborted"] != true;
            }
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
    fn verify_owned_abort(&mut self, entries: &[Value]) {
        let Some(entry_id) = self.persisted_abort_entry.as_deref() else {
            return;
        };
        let mut matching = entries
            .iter()
            .filter(|entry| entry["id"].as_str() == Some(entry_id));
        let Some(entry) = matching.next() else { return };
        if matching.next().is_some()
            || entry["message"]["role"] != "assistant"
            || entry["message"]["stopReason"] != "aborted"
        {
            return;
        }
        self.verified_abort_provider_group_exited = entry["message"]["provider"]
            == "claude-code-cli"
            && entry["message"]["errorMessage"]
                == "claude-code-pi: Request aborted after provider process group exited.";
        let content = &entry["message"]["content"];
        self.verified_abort_partial =
            Some(content.as_str().map(str::to_owned).unwrap_or_else(|| {
                content
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|block| block["type"] == "text")
                    .filter_map(|block| block["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            }));
    }

    fn verify_owned_success(&mut self, entries: &[Value]) {
        let Some((operation, entry_id)) = self.success_entry.as_ref() else {
            return;
        };
        if !self.settled
            || self.settlement_aborted
            || self.settled_operation_id.as_ref() != Some(operation)
        {
            return;
        }
        let mut matching = entries
            .iter()
            .filter(|entry| entry["id"].as_str() == Some(entry_id));
        let Some(entry) = matching.next() else { return };
        let saved_text = entry["message"]["content"].as_array().map(|items| {
            items
                .iter()
                .filter_map(|item| item["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        });
        self.verified_success = matching.next().is_none()
            && entry["message"]["role"] == "assistant"
            && entry["message"]["stopReason"] == "stop"
            && saved_text == self.final_text;
    }

    fn verify_owned_failure(&mut self, entries: &[Value]) {
        let Some((operation, entry_id)) = self.failure_entry.as_ref() else {
            return;
        };
        if !self.settled
            || !self.provider_failure
            || self.provider_aborted
            || self.settled_operation_id.as_ref() != Some(operation)
        {
            return;
        }
        let mut matching = entries
            .iter()
            .filter(|entry| entry["id"].as_str() == Some(entry_id));
        let Some(entry) = matching.next() else { return };
        self.verified_failure = matching.next().is_none()
            && entry["message"]["role"] == "assistant"
            && entry["message"]["stopReason"] == "error";
    }

    fn finish(
        self,
        success: bool,
        mut context: Option<ContextUsage>,
    ) -> Result<Response, TurnError> {
        let mut token_use = self.turn_usage.or(self.response_usage);
        for usage in [self.compaction_usage, self.cache_warm_usage]
            .into_iter()
            .flatten()
        {
            token_use
                .get_or_insert_with(ResponseUsage::default)
                .add(usage);
        }
        let metered_tokens = token_use.as_ref().map(ResponseUsage::total);
        if self.provider_aborted
            && self.settlement_aborted
            && self.owned_stop_id.is_some()
            && self.owned_stop_id == self.persisted_abort_id
            && self.owned_stop_id == self.settled_operation_id
            && let Some(partial) = self.verified_abort_partial
            && let Some(operation_id) = self.owned_stop_id
            && let Some(entry_id) = self.persisted_abort_entry
        {
            return Err(TurnError::Aborted {
                metered_tokens,
                partial,
                operation_id,
                entry_id,
                provider_group_exited: self.verified_abort_provider_group_exited,
                local_cleanup_verified: None,
            });
        }
        if self.retry_cancelled {
            return Err(TurnError::Other {
                message: "Pi retry cancelled.".into(),
                metered_tokens,
            });
        }
        if self.output_truncated {
            return Err(TurnError::Other {
                message: "Pi reached its output limit before finishing the patch. Tiller did not apply any changes. Resume to retry the proposal, or start a smaller run.".into(),
                metered_tokens,
            });
        }
        if self.settled && self.usage_limit {
            return Err(TurnError::Limit {
                connector_started: self.connector_started,
                metered_tokens,
            });
        }
        if !success || !self.settled || self.provider_failure {
            let message = if self.network_failure {
                "Tiller could not reach the provider. Check your network connection and retry from this chat."
            } else if self.codex_usage_limit_notice {
                "ChatGPT reported a usage limit. Try again after it resets."
            } else if let Some(refusal) = self.key_refusal {
                refusal
            } else if self.claude_safety_rejection {
                "Claude stopped the reply after its safety checks flagged it. Review any edits that were already saved before continuing."
            } else {
                "Pi did not complete the provider turn. Check the provider's sign-in or key and the chosen model, then send again."
            };
            if self.verified_failure
                && let Some((operation_id, entry_id)) = self.failure_entry
            {
                return Err(TurnError::TerminalFailure {
                    message: message.into(),
                    operation_id,
                    entry_id,
                    metered_tokens,
                    local_cleanup_verified: None,
                });
            }
            return Err(TurnError::Other {
                message: message.into(),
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
            terminal: if self.verified_success {
                self.success_entry
                    .map(|(operation_id, entry_id)| ProviderTerminal {
                        operation_id,
                        entry_id,
                    })
            } else {
                None
            },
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
        ContextUsage, PiEvents, ToolEvent, TurnError, assistant_delta, parse_pi_response,
        saved_tool_activity,
    };
    use std::path::Path;

    #[test]
    fn claude_bridge_uses_a_host_compatible_executable() {
        let assets = Path::new("assets");
        let bridge = Path::new("bridge.mjs");
        let claude = Path::new("claude-executable");
        for warm in [false, true] {
            let mut command = tokio::process::Command::new("pi");
            super::configure_claude_bridge(&mut command, assets, bridge, claude, warm);
            let configured = command.as_std();
            let args: Vec<_> = configured.get_args().collect();
            let env: std::collections::HashMap<_, _> = configured.get_envs().collect();
            let configured_bin = env
                .get(std::ffi::OsStr::new("CLAUDE_CODE_PI_BIN"))
                .unwrap()
                .unwrap();
            assert!(args.contains(&bridge.as_os_str()));
            #[cfg(target_os = "linux")]
            {
                assert_eq!(configured_bin, assets.join("claude-child.sh").as_os_str());
                assert_eq!(
                    env.get(std::ffi::OsStr::new("WORKBENCH_CLAUDE_EXEC"))
                        .unwrap()
                        .unwrap(),
                    claude.as_os_str()
                );
                assert_eq!(
                    args.contains(&assets.join("claude-warm.mjs").as_os_str()),
                    warm
                );
            }
            #[cfg(not(target_os = "linux"))]
            {
                assert_eq!(configured_bin, claude.as_os_str());
                assert!(!args.contains(&assets.join("claude-warm.mjs").as_os_str()));
                assert!(!env.contains_key(std::ffi::OsStr::new("WORKBENCH_CLAUDE_EXEC")));
            }
            #[cfg(windows)]
            assert_eq!(
                env.get(std::ffi::OsStr::new("TILLER_CLAUDE_PROMPT_ROOT"))
                    .unwrap()
                    .unwrap(),
                assets.as_os_str()
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_claude_npm_shim_resolves_only_the_expected_script() {
        let root = tempfile::tempdir().unwrap();
        let shim = root.path().join("claude.cmd");
        std::fs::write(&shim, "fixture shim must not be executed").unwrap();
        assert!(super::windows_claude_npm_script(&shim).is_none());
        let script = root
            .path()
            .join("node_modules/@anthropic-ai/claude-code/cli.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "fixture").unwrap();
        let script = script.canonicalize().unwrap();
        assert_eq!(
            super::windows_claude_npm_script(&shim),
            Some(script.clone())
        );
        let mut command = tokio::process::Command::new("pi");
        super::configure_claude_bridge(
            &mut command,
            root.path(),
            Path::new("bridge.mjs"),
            &shim,
            true,
        );
        let env: std::collections::HashMap<_, _> = command.as_std().get_envs().collect();
        assert_eq!(
            env.get(std::ffi::OsStr::new("CLAUDE_CODE_PI_SCRIPT"))
                .unwrap()
                .unwrap(),
            script.as_os_str()
        );
        let other = root.path().join("other.cmd");
        std::fs::write(&other, "fixture").unwrap();
        assert!(super::windows_claude_npm_script(&other).is_none());
    }

    #[cfg(feature = "test-supervisor")]
    #[test]
    fn test_supervisor_is_never_selected_without_explicit_configuration() {
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        assert_ne!(
            std::env::current_exe().unwrap().file_name().unwrap(),
            "tiller"
        );
        assert!(engine.supervisor_executable().is_none());
    }

    // Elroy, 15 Dec: Settings "didn't load". Every open started a fresh Pi to list models (about 2 s each), once per
    // section that asked. The catalog is now read once and shared until it is cleared or goes stale.
    // Provider keys reach Pi on fd 3 only (16 Dec): the child reads them there; its environment carries just the fd
    // marker, and a second, unrelated child started meanwhile inherits nothing.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn provider_keys_reach_a_launch_on_fd_3_and_never_its_environment() {
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        let key = "sk-tiller-fixture-rust-9c1d";
        engine
            .set_provider_keys([("openai".to_string(), key.to_string())].into())
            .unwrap();
        let mut command = engine.command("/bin/sh");
        command.args(["-c", "cat <&3; echo; tr '\\0' '\\n' < /proc/self/environ"]);
        engine.attach_provider_keys(&mut command).unwrap();
        let mut other = engine.command("/bin/sh");
        other.args([
            "-c",
            "if [ -e /proc/$$/fd/3 ]; then echo FD3-OPEN; fi; tr '\\0' '\\n' < /proc/self/environ",
        ]);
        let (output, unrelated) = (
            command.output().await.unwrap(),
            other.output().await.unwrap(),
        );
        let text = String::from_utf8(output.stdout).unwrap();
        let (delivered, environment) = text.split_once('\n').unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(delivered).unwrap(),
            serde_json::json!({"openai": key})
        );
        assert!(
            !environment.contains(key),
            "the key is in the launch's environment"
        );
        assert!(
            environment
                .lines()
                .any(|line| line == "TILLER_PROVIDER_KEYS_FD=3")
        );
        let unrelated = String::from_utf8(unrelated.stdout).unwrap();
        assert!(
            !unrelated.contains("FD3-OPEN")
                && !unrelated.contains(key)
                && !unrelated.contains("TILLER_PROVIDER_KEYS_FD")
        );
    }

    fn broken_pipe() -> std::io::Result<(std::io::PipeReader, std::io::PipeWriter)> {
        // The returned writer belongs to a pipe whose reader is gone, so the write fails with EPIPE.
        let (reader, _) = std::io::pipe()?;
        let (_, writer) = std::io::pipe()?;
        Ok((reader, writer))
    }

    // ChatGPT review of dafc9f4: when keys are configured but cannot be passed, Pi must not start without them.
    #[cfg(unix)]
    #[tokio::test]
    async fn pi_does_not_start_when_its_provider_keys_cannot_be_passed() {
        let failures: [(
            &str,
            fn() -> std::io::Result<(std::io::PipeReader, std::io::PipeWriter)>,
        ); 2] = [
            ("pipe creation", || {
                Err(std::io::Error::from_raw_os_error(libc::EMFILE))
            }),
            ("pipe write", broken_pipe),
        ];
        for (failure, key_pipe) in failures {
            let state = tempfile::tempdir().unwrap();
            let count = state.path().join("starts");
            // Stands in for node: records that Pi was started and answers with one model.
            let node = state.path().join("node.sh");
            std::fs::write(&node, format!(r#"#!/bin/sh
echo started >> '{}'
read -r request
printf '%s\n' '{{"type":"response","id":"1","command":"get_available_models","success":true,"data":{{"models":[{{"provider":"openai-codex","id":"gpt-a"}}]}}}}'
"#, count.display())).unwrap();
            std::fs::set_permissions(&node, std::os::unix::fs::PermissionsExt::from_mode(0o755))
                .unwrap();
            let pi = super::PiRuntime {
                node: node.clone(),
                cli: node.clone(),
                sdk: node.clone(),
                claude_bridge: state.path().join("absent"),
            };
            let mut engine = super::Engine::new(
                state.path().into(),
                "/bin/false".into(),
                state.path().join("absent"),
            )
            .unwrap()
            .with_pi(pi);
            assert!(
                engine.subscription_models().await.is_ok(),
                "control: the stand-in works without keys"
            );
            engine
                .set_provider_keys(
                    [("openai".to_string(), "sk-tiller-fixture-fail".to_string())].into(),
                )
                .unwrap();
            assert!(
                engine.subscription_models().await.is_ok(),
                "control: the stand-in works with keys"
            );
            let before = std::fs::read_to_string(&count).unwrap().lines().count();
            engine.forget_models();
            engine.key_pipe = key_pipe;
            let error = match engine.subscription_models().await {
                Ok(_) => panic!("{failure}: Pi started without its keys"),
                Err(error) => error,
            };
            assert!(error.contains("provider keys"), "{failure}: {error}");
            assert!(
                !error.contains("sk-tiller-fixture-fail"),
                "{failure}: the error shows the key"
            );
            assert_eq!(
                std::fs::read_to_string(&count).unwrap().lines().count(),
                before,
                "{failure}: Pi was started"
            );
        }
    }

    /// The same files the desktop app passes (crates/desktop/src/bundle.rs), including its separately bundled CLI.
    fn bundled_pi() -> super::PiRuntime {
        let bundle =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../desktop/pi/node_modules");
        let pi = super::PiRuntime {
            node: bundle.join("node-linux-x64/bin/node"),
            cli: bundle.join("@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
            sdk: bundle.join("@earendil-works/pi-coding-agent/dist/index.js"),
            claude_bridge: bundle.join("absent"),
        };
        assert!(
            pi.node.is_file() && pi.cli.is_file(),
            "install the bundled Pi (npm ci in crates/desktop/pi)"
        );
        pi
    }

    // Chats, runs, terminals and compaction all start through prepare_runtime.
    #[test]
    fn a_chat_launch_is_refused_when_its_provider_keys_cannot_be_passed() {
        let state = tempfile::tempdir().unwrap();
        let mut engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(bundled_pi());
        engine
            .set_provider_keys(
                [("openai".to_string(), "sk-tiller-fixture-chat".to_string())].into(),
            )
            .unwrap();
        assert!(
            engine
                .prepare_runtime(false, &engine.runtime_options())
                .is_ok(),
            "control: keys pass through a working pipe"
        );
        for key_pipe in [
            (|| Err(std::io::Error::from_raw_os_error(libc::EMFILE))) as fn() -> _,
            broken_pipe,
        ] {
            engine.key_pipe = key_pipe;
            let error = engine
                .prepare_runtime(false, &engine.runtime_options())
                .err()
                .expect("the launch went ahead without its keys");
            assert_eq!(error, super::KEYS_NOT_PASSED);
        }
        // Without the bundled runtime there is no key module to receive them.
        std::fs::create_dir(state.path().join("plain")).unwrap();
        let plain = super::Engine::new(
            state.path().join("plain"),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        assert!(
            plain
                .prepare_runtime(false, &plain.runtime_options())
                .is_ok()
        );
        plain
            .set_provider_keys(
                [("openai".to_string(), "sk-tiller-fixture-chat".to_string())].into(),
            )
            .unwrap();
        assert_eq!(
            plain
                .prepare_runtime(false, &plain.runtime_options())
                .err()
                .unwrap(),
            super::KEYS_NEED_BUNDLED_PI
        );
    }

    // A pipe smaller than the keys has no reader yet: fail at once instead of hanging.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_pipe_too_small_for_the_keys_is_an_error_not_a_hang() {
        use std::os::fd::AsRawFd;
        let state = tempfile::tempdir().unwrap();
        let mut engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        engine
            .set_provider_keys([("openai".to_string(), "k".repeat(8000))].into())
            .unwrap();
        engine.key_pipe = || {
            let (reader, writer) = std::io::pipe()?;
            assert!(unsafe { libc::fcntl(writer.as_raw_fd(), libc::F_SETPIPE_SZ, 4096) } >= 4096);
            Ok((reader, writer))
        };
        assert_eq!(
            engine
                .attach_provider_keys(&mut engine.command("/bin/true"))
                .unwrap_err(),
            super::KEYS_NOT_PASSED
        );
    }

    // Keys are delivered only through the bundled Pi's key module. A plain `pi` would neither read nor close fd 3.
    #[tokio::test]
    async fn keys_without_the_bundled_pi_stop_the_launch() {
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        engine
            .set_provider_keys(
                [("openai".to_string(), "sk-tiller-fixture-none".to_string())].into(),
            )
            .unwrap();
        let error = engine
            .subscription_models()
            .await
            .err()
            .expect("Pi was started without its keys");
        assert!(error.contains("provider keys"), "{error}");
    }

    #[test]
    fn the_model_query_loads_the_key_module_only_when_keys_exist() {
        let state = tempfile::tempdir().unwrap();
        let pi = super::PiRuntime {
            node: "/usr/bin/node".into(),
            cli: state.path().join("cli.js"),
            sdk: state.path().join("index.js"),
            claude_bridge: state.path().join("absent"),
        };
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(pi);
        let args = |engine: &super::Engine| {
            engine
                .model_query()
                .unwrap()
                .as_std()
                .get_args()
                .map(|a| a.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        assert!(
            !args(&engine)
                .iter()
                .any(|a| a.ends_with("provider-keys.mjs"))
        );
        engine
            .set_provider_keys([("openrouter".to_string(), "sk-or-fixture".to_string())].into())
            .unwrap();
        let with_keys = args(&engine);
        assert_eq!(with_keys[0], "--import");
        assert!(
            with_keys[1].ends_with("provider-keys.mjs") && with_keys[2].ends_with("cli.js"),
            "{with_keys:?}"
        );
        assert!(
            !with_keys.iter().any(|a| a.contains("sk-or-fixture")),
            "the key is on the command line"
        );
    }

    // The whole chain with the bundled Pi: engine pipe, key module, Pi's catalog. An isolated Pi home has no sign-in,
    // so OpenRouter's models appear only through the delivered key.
    #[tokio::test]
    async fn the_bundled_pi_lists_a_providers_models_from_a_delivered_key() {
        let pi = bundled_pi();
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(pi);
        assert!(
            !catalog_providers(&engine, state.path())
                .await
                .contains("openrouter"),
            "OpenRouter is available without a key"
        );
        engine
            .set_provider_keys(
                [("openrouter".to_string(), "sk-or-tiller-fixture".to_string())].into(),
            )
            .unwrap();
        assert!(
            catalog_providers(&engine, state.path())
                .await
                .contains("openrouter"),
            "the delivered key did not reach Pi's catalog"
        );
        let mut leaked = Vec::new();
        for entry in walk(state.path()) {
            if std::fs::read(&entry)
                .is_ok_and(|bytes| bytes.windows(20).any(|w| w == b"sk-or-tiller-fixture"))
            {
                leaked.push(entry);
            }
        }
        assert!(leaked.is_empty(), "Pi wrote the key to {leaked:?}");
    }

    #[tokio::test]
    async fn pi_lists_every_provider_and_a_key_makes_its_models_usable() {
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(bundled_pi());
        let key = "sk-or-tiller-fixture-list";
        let read = async || {
            let mut command = engine.provider_query().unwrap();
            command
                .env("HOME", state.path())
                .env("PI_CODING_AGENT_DIR", state.path().join("agent"))
                .env("PI_OFFLINE", "1");
            let output = command.output().await.unwrap();
            assert!(!String::from_utf8_lossy(&output.stdout).contains(key));
            serde_json::from_slice::<Vec<super::PiProvider>>(&output.stdout).unwrap()
        };
        let find = |rows: &[super::PiProvider], id: &str| {
            rows.iter().find(|row| row.id == id).cloned().unwrap()
        };
        let before = read().await;
        let router = find(&before, "openrouter");
        assert!(router.accepts_key && router.models > 0 && router.available == 0);
        assert!(find(&before, "google").accepts_key);
        // A ChatGPT subscription signs in; it has no key to paste.
        assert!(!find(&before, "openai-codex").accepts_key);

        assert_eq!(
            engine
                .replace_provider_key("openrouter", Some(key.into()))
                .unwrap(),
            None
        );
        assert_eq!(engine.keyed_providers(), ["openrouter"]);
        let after = read().await;
        assert!(find(&after, "openrouter").available > 0);
        assert_eq!(find(&after, "google").available, 0);

        assert_eq!(
            engine.replace_provider_key("openrouter", None).unwrap(),
            Some(key.into())
        );
        assert!(engine.keyed_providers().is_empty());
        assert_eq!(find(&read().await, "openrouter").available, 0);
    }

    async fn catalog_providers(
        engine: &super::Engine,
        home: &std::path::Path,
    ) -> std::collections::BTreeSet<String> {
        let isolate = |command: &mut tokio::process::Command| {
            command
                .env("HOME", home)
                .env("PI_CODING_AGENT_DIR", home.join("agent"))
                .env("PI_OFFLINE", "1");
        };
        let mut command = engine.model_query().unwrap();
        isolate(&mut command);
        let mut rpc = super::PiRpc::spawn(command).unwrap();
        match rpc
            .request(
                "get_available_models",
                serde_json::json!({}),
                std::time::Duration::from_secs(30),
            )
            .await
        {
            Ok(response) => response["models"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|m| m["provider"].as_str().map(str::to_owned))
                .collect(),
            Err(error) => {
                let mut again = engine.model_query().unwrap();
                isolate(&mut again);
                let out = again
                    .stdin(std::process::Stdio::null())
                    .output()
                    .await
                    .unwrap();
                panic!(
                    "{error} cwd={:?} stderr={}",
                    again.as_std().get_current_dir(),
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }
    }

    fn walk(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
        let mut files = Vec::new();
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                files.extend(walk(&path));
            } else {
                files.push(path);
            }
        }
        files
    }

    #[test]
    fn invalid_or_oversized_provider_keys_are_refused() {
        let state = tempfile::tempdir().unwrap();
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap();
        for (provider, key) in [
            ("open ai", "k"),
            ("openai", ""),
            ("openai", "line\nbreak"),
            ("x", &"k".repeat(8193)[..]),
        ] {
            assert!(
                engine
                    .set_provider_keys([(provider.to_string(), key.to_string())].into())
                    .is_err(),
                "{provider:?}"
            );
        }
        let many = (0..64)
            .map(|i| (format!("p{i}"), "k".repeat(1500)))
            .collect();
        assert!(
            engine.set_provider_keys(many).is_err(),
            "more than a pipe holds without a reader"
        );
    }

    #[tokio::test]
    async fn the_model_catalog_is_read_once_for_callers_at_the_same_time_and_again_after_it_is_cleared()
     {
        let state = tempfile::tempdir().unwrap();
        let script = state.path().join("fake-pi.sh");
        let count = state.path().join("starts");
        std::fs::write(&script, format!(r#"#!/bin/sh
echo started >> '{}'
read -r request
sleep 0.3
printf '%s\n' '{{"type":"response","id":"1","command":"get_available_models","success":true,"data":{{"models":[{{"provider":"openai-codex","id":"gpt-a"}}]}}}}'
"#, count.display())).unwrap();
        let pi = super::PiRuntime {
            node: "/bin/sh".into(),
            cli: script.clone(),
            sdk: script.clone(),
            claude_bridge: state.path().join("absent"),
        };
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(pi);
        let starts = || {
            std::fs::read_to_string(&count)
                .unwrap_or_default()
                .lines()
                .count()
        };
        let (a, b, c) = tokio::join!(
            engine.subscription_models(),
            engine.subscription_models(),
            engine.subscription_models()
        );
        assert_eq!(
            (a.unwrap().gpt, b.unwrap().gpt, c.unwrap().gpt),
            (
                vec!["gpt-a".to_string()],
                vec!["gpt-a".to_string()],
                vec!["gpt-a".to_string()]
            )
        );
        engine.subscription_models().await.unwrap();
        assert_eq!(
            starts(),
            1,
            "one Pi for every caller while the catalog is fresh"
        );
        engine.forget_models();
        engine.subscription_models().await.unwrap();
        assert_eq!(starts(), 2, "a cleared catalog is read again");
    }

    // ChatGPT review, 15 Dec: a sign-in that clears the catalog while a read is running must not leave that read's
    // older result cached.
    #[tokio::test]
    async fn a_read_running_when_the_catalog_is_cleared_is_not_cached() {
        let state = tempfile::tempdir().unwrap();
        let script = state.path().join("fake-pi.sh");
        let count = state.path().join("starts");
        let release = state.path().join("release");
        std::fs::write(&script, format!(r#"#!/bin/sh
echo started >> '{count}'
read -r request
while [ ! -f '{release}' ]; do sleep 0.02; done
printf '%s\n' '{{"type":"response","id":"1","command":"get_available_models","success":true,"data":{{"models":[{{"provider":"openai-codex","id":"gpt-a"}}]}}}}'
"#, count = count.display(), release = release.display())).unwrap();
        let pi = super::PiRuntime {
            node: "/bin/sh".into(),
            cli: script.clone(),
            sdk: script.clone(),
            claude_bridge: state.path().join("absent"),
        };
        let engine = std::sync::Arc::new(
            super::Engine::new(
                state.path().into(),
                "/bin/false".into(),
                state.path().join("absent"),
            )
            .unwrap()
            .with_pi(pi),
        );
        let starts = || {
            std::fs::read_to_string(&count)
                .unwrap_or_default()
                .lines()
                .count()
        };
        let reading = tokio::spawn({
            let engine = engine.clone();
            async move { engine.subscription_models().await }
        });
        while starts() == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        engine.forget_models();
        std::fs::write(&release, "").unwrap();
        reading.await.unwrap().unwrap();
        engine.subscription_models().await.unwrap();
        assert_eq!(
            starts(),
            2,
            "the read that began before the clear was not kept"
        );
    }

    #[tokio::test]
    async fn model_catalog_comes_from_pi_rpc_and_retains_extension_providers() {
        let state = tempfile::tempdir().unwrap();
        let script = state.path().join("fake-pi.sh");
        std::fs::write(&script, r#"#!/bin/sh
case "$*" in *--list-models*) printf 'openai-codex stale-model\n'; exit 0;; esac
case "$*" in *'--mode rpc'*) ;; *) exit 2;; esac
read -r request
case "$request" in *get_available_models*) ;; *) exit 3;; esac
printf '%s\n' '{"type":"response","id":"1","command":"get_available_models","success":true,"data":{"models":[{"provider":"openai-codex","id":"fresh-gpt","contextWindow":200000,"headers":{"Authorization":"fixture-secret"}},{"provider":"openai-codex","id":"recommended-gpt","contextWindow":16000},{"provider":"claude-code-cli","id":"fresh-claude","contextWindow":100000},{"provider":"custom","id":"custom-model","contextWindow":32000}]}}'
"#).unwrap();
        let pi = super::PiRuntime {
            node: "/bin/sh".into(),
            cli: script.clone(),
            sdk: script.clone(),
            claude_bridge: state.path().join("absent"),
        };
        let engine = super::Engine::new(
            state.path().into(),
            "/bin/false".into(),
            state.path().join("absent"),
        )
        .unwrap()
        .with_pi(pi);
        let catalog = engine.subscription_models().await.unwrap();
        assert_eq!(catalog.gpt, vec!["fresh-gpt", "recommended-gpt"]);
        assert_eq!(catalog.claude, vec!["fresh-claude"]);
        assert_eq!(catalog.context_labels["openai-codex/fresh-gpt"], "200000");
        assert_eq!(
            catalog.resolve("GPT", Some("stale-gpt"), None).unwrap(),
            "fresh-gpt"
        );
        assert_eq!(
            catalog
                .resolve("GPT", Some("stale-gpt"), Some("recommended-gpt"))
                .unwrap(),
            "recommended-gpt"
        );
        assert_eq!(
            catalog
                .resolve("GPT", Some("fresh-gpt"), Some("recommended-gpt"))
                .unwrap(),
            "fresh-gpt"
        );
        assert!(catalog.resolve("unknown", None, None).is_none());
        assert_eq!(
            engine
                .resolve_subscription_model("GPT", Some("stale-gpt"), Some("recommended-gpt"))
                .await
                .unwrap(),
            "recommended-gpt"
        );
        let session = engine.native_registry().create(state.path()).unwrap();
        let command = engine
            .terminal_session_resolved(state.path(), &session.id, "GPT", false, None)
            .await
            .unwrap();
        let args: Vec<_> = command
            .as_std()
            .get_args()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();
        assert!(
            args.windows(2).any(|pair| pair == ["--model", "fresh-gpt"]),
            "{args:?}"
        );
        // Compacting a chat on another provider stays on that provider and on the chat's own model.
        let directory = engine.native_registry().directory(&session.id).unwrap();
        std::fs::write(
            directory.join("agent-model.json"),
            r#"["custom","custom-model"]"#,
        )
        .unwrap();
        std::fs::write(directory.join("team-review.json"), r#"{"exactProvider":"custom","exactModel":"custom-model"}"#).unwrap();
        assert!(engine.terminal_session(state.path(), &session.id, "custom", false, None).is_ok());
        assert!(engine.terminal_session(state.path(), &session.id, "GPT", false, None).is_err());
        assert_eq!(
            engine
                .compaction_model("custom", Some(&directory))
                .await
                .unwrap(),
            ("custom".to_owned(), "custom-model".to_owned())
        );
        let json = serde_json::to_value(catalog).unwrap();
        assert!(
            json["available"]
                .as_array()
                .unwrap()
                .iter()
                .any(|model| model["provider"] == "custom" && model["id"] == "custom-model")
        );
        assert!(!json.to_string().contains("fixture-secret"));
    }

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
    fn every_kind_of_model_id_pi_lists_is_accepted() {
        for id in [
            "gpt-5.6-luna",
            "~google/gemini-pro-latest",
            "workers-ai/@cf/google/gemma-4-26b-a4b-it",
            "vendor/model:free",
        ] {
            assert!(super::valid_model_id(id), "{id}");
        }
        for id in ["", "two words", "line\nbreak", "$(x)", &"a".repeat(161)] {
            assert!(!super::valid_model_id(id), "{id:?}");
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
        let other = String::from_utf8_lossy(lines).replace("openai-codex", "openrouter");
        let tools = saved_tool_activity(other.as_bytes(), root, "one").unwrap();
        assert_eq!(tools[0].model, "openrouter");
        assert!(saved_tool_activity(&lines[..], root, "another").is_none());
        assert!(saved_tool_activity(&lines[..], Path::new("/tmp/other"), "one").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn private_abort_history_requires_one_regular_matching_transcript() {
        use std::os::unix::fs::symlink;
        let sessions = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let header = serde_json::json!({"type":"session","id":"one","cwd":project.path()});
        let entry = serde_json::json!({"type":"message","id":"partial","message":{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"saved"}]}});
        let path = sessions.path().join("first_one.jsonl");
        std::fs::write(&path, format!("{header}\n{entry}\n")).unwrap();
        let entries =
            super::private_transcript_entries(sessions.path(), project.path(), "one").unwrap();
        assert_eq!(entries[1]["id"], "partial");
        assert!(super::private_transcript_entries(sessions.path(), other.path(), "one").is_none());
        std::fs::write(
            sessions.path().join("second_one.jsonl"),
            format!("{header}\n"),
        )
        .unwrap();
        assert!(
            super::private_transcript_entries(sessions.path(), project.path(), "one").is_none()
        );
        std::fs::remove_file(sessions.path().join("second_one.jsonl")).unwrap();
        std::fs::remove_file(&path).unwrap();
        symlink(other.path(), &path).unwrap();
        assert!(
            super::private_transcript_entries(sessions.path(), project.path(), "one").is_none()
        );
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
            (
                "openai-codex",
                "error",
                "Codex error: The usage limit has been reached",
                false,
            ),
            (
                "openai-codex",
                "error",
                "Codex error: The usage limit has been reached but another failure occurred",
                false,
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
    fn codex_limit_notice_preserves_the_verified_failure_receipt() {
        let mut events = PiEvents::default();
        events.record(&serde_json::json!({"type":"agent_end","messages":[{
            "role":"assistant","provider":"openai-codex","stopReason":"error",
            "errorMessage":"Codex error: The usage limit has been reached"
        }]}));
        events.record(&serde_json::json!({"type":"agent_settled"}));
        events.failure_entry = Some(("operation".into(), "entry".into()));
        events.verified_failure = true;
        match events.finish(true, None) {
            Err(TurnError::TerminalFailure {
                message,
                operation_id,
                entry_id,
                ..
            }) => {
                assert_eq!(
                    message,
                    "ChatGPT reported a usage limit. Try again after it resets."
                );
                assert_eq!(operation_id, "operation");
                assert_eq!(entry_id, "entry");
            }
            _ => panic!("Expected a verified failure receipt"),
        }
    }

    #[test]
    fn an_abort_ack_is_not_a_provider_cancellation_receipt() {
        let mut events = PiEvents::default();
        events.record(
            &serde_json::json!({"type":"response","id":"stop","command":"abort","success":true}),
        );
        assert!(!matches!(
            events.finish(true, None),
            Err(TurnError::Aborted { .. })
        ));
    }

    #[test]
    fn group_exit_evidence_requires_the_verified_claude_marker() {
        for (provider, message, safe) in [
            (
                "claude-code-cli",
                "claude-code-pi: Request aborted after provider process group exited.",
                true,
            ),
            (
                "claude-code-cli",
                "claude-code-pi: Request was aborted",
                false,
            ),
            (
                "other",
                "claude-code-pi: Request aborted after provider process group exited.",
                false,
            ),
        ] {
            let mut events = PiEvents::default();
            events.owned_stop_id = Some("op".into());
            events.record(&serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"aborted"}]}));
            events.record(&serde_json::json!({"type":"operation_message_persisted","operationId":"op","entryId":"entry","stopReason":"aborted"}));
            events.record(
                &serde_json::json!({"type":"agent_settled","aborted":true,"operationId":"op"}),
            );
            events.verify_owned_abort(&[serde_json::json!({"id":"entry","message":{"role":"assistant","provider":provider,"stopReason":"aborted","errorMessage":message,"content":[]}})]);
            assert!(
                matches!(events.finish(false, None), Err(TurnError::Aborted { provider_group_exited, .. }) if provider_group_exited == safe)
            );
        }
    }

    #[test]
    fn a_settled_aborted_assistant_is_distinct_from_completion_or_error() {
        let mut events = PiEvents::default();
        events.owned_stop_id = Some("request-a".into());
        events.record(&serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"partial"}]}]}));
        events.record(&serde_json::json!({"type":"operation_message_persisted","operationId":"request-a","entryId":"entry-a","stopReason":"aborted"}));
        events.record(
            &serde_json::json!({"type":"agent_settled","aborted":true,"operationId":"request-a"}),
        );
        events.verify_owned_abort(&[serde_json::json!({"id":"entry-a","message":{"role":"assistant","stopReason":"aborted","content":[{"type":"text","text":"partial"}]}})]);
        assert!(matches!(
            events.finish(false, None),
            Err(TurnError::Aborted { .. })
        ));
        let mut completed = PiEvents::default();
        completed.record(&serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"done"}]}]}));
        completed.record(&serde_json::json!({"type":"agent_settled","aborted":false}));
        assert!(!matches!(
            completed.finish(true, None),
            Err(TurnError::Aborted { .. })
        ));
    }

    #[test]
    fn a_different_operations_abort_receipt_is_not_the_owned_stop() {
        let mut events = PiEvents::default();
        events.owned_stop_id = Some("request-a".into());
        events.record(&serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"aborted"}]}));
        events.record(&serde_json::json!({"type":"operation_message_persisted","operationId":"request-b","entryId":"entry-b","stopReason":"aborted"}));
        events.record(
            &serde_json::json!({"type":"agent_settled","aborted":true,"operationId":"request-b"}),
        );
        assert!(!matches!(
            events.finish(false, None),
            Err(TurnError::Aborted { .. })
        ));
    }

    #[test]
    fn contradictory_abort_and_normal_settlement_are_not_a_confirmed_stop() {
        let mut events = PiEvents::default();
        events.record(&serde_json::json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"aborted"}]}));
        events.record(&serde_json::json!({"type":"agent_settled","aborted":false}));
        assert!(!matches!(
            events.finish(true, None),
            Err(TurnError::Aborted { .. })
        ));
    }

    #[test]
    fn pi_reports_an_unreachable_provider_without_guessing_about_the_model() {
        let mut events = PiEvents::default();
        events.record(&serde_json::json!({"type":"agent_end","messages":[{
            "role":"assistant","provider":"openai-codex","stopReason":"error","errorMessage":"fetch failed"
        }]}));
        events.record(&serde_json::json!({"type":"agent_settled"}));
        assert_eq!(
            events.finish(true, None).err().unwrap().to_string(),
            "Tiller could not reach the provider. Check your network connection and retry from this chat."
        );
    }

    #[test]
    fn a_refused_key_says_so_without_echoing_the_provider() {
        let said = |provider: &str, error: &str| {
            let mut events = PiEvents::default();
            events.record(&serde_json::json!({"type":"agent_end","messages":[{
                "role":"assistant","provider":provider,"stopReason":"error","errorMessage":error
            }]}));
            events.record(&serde_json::json!({"type":"agent_settled"}));
            events.finish(true, None).err().unwrap().to_string()
        };
        for error in [
            "401 Authentication Fails, Your api key: ****walk is invalid",
            "401: {\"error\":\"private_fixture\"}",
            "401 status code (no body)",
        ] {
            assert_eq!(
                said("deepseek", error),
                "The provider refused the API key. Check the key in Settings, Models, then send again."
            );
        }
        assert_eq!(
            said("deepseek", "402 Insufficient Balance"),
            "The provider says this account has no credit left. Add credit with the provider, then send again."
        );
        for (provider, error) in [
            ("zai", "4010 private_fixture"),
            ("zai", "Invalid model 401"),
            ("openai-codex", "401 private_fixture"),
        ] {
            assert!(
                said(provider, error).starts_with("Pi did not complete"),
                "{provider}: {error}"
            );
        }
    }

    #[test]
    fn an_unexplained_failure_names_the_key_as_well_as_the_sign_in() {
        let problem = PiEvents::default().finish(false, None).err().unwrap();
        assert_eq!(
            problem.to_string(),
            "Pi did not complete the provider turn. Check the provider's sign-in or key and the chosen model, then send again."
        );
    }

    #[test]
    fn claude_safety_rejection_explains_an_incomplete_turn_without_echoing_provider_details() {
        let mut events = PiEvents::default();
        events.record(&serde_json::json!({"type":"agent_end","messages":[{
            "role":"assistant","provider":"claude-code-cli","stopReason":"error",
            "errorMessage":"claude-code-pi: API Error: Model safeguards flagged this message.\nRequest ID: private_fixture_id"
        }]}));
        events.record(&serde_json::json!({"type":"agent_settled"}));
        assert_eq!(
            events.finish(true, None).err().unwrap().to_string(),
            "Claude stopped the reply after its safety checks flagged it. Review any edits that were already saved before continuing."
        );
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
        let mut warming = super::TurnCacheMeter::default();
        for event in [
            serde_json::json!({"refresh":"started","phase":"streaming","refresh_id":"00000000-0000-0000-0000-000000000001"}),
            serde_json::json!({"refresh":"completed","phase":"streaming","refresh_id":"00000000-0000-0000-0000-000000000001","usage":{"input":4,"output":1,"cacheRead":200,"cacheWrite":0}}),
            serde_json::json!({"refresh":"started","phase":"idle","refresh_id":"00000000-0000-0000-0000-000000000002"}),
            serde_json::json!({"refresh":"completed","phase":"idle","refresh_id":"00000000-0000-0000-0000-000000000002","usage":{"input":4,"output":1,"cacheRead":200,"cacheWrite":0}}),
            serde_json::json!({"refresh":"completed","phase":"streaming","refresh_id":"00000000-0000-0000-0000-000000000003","usage":{"input":4,"output":1,"cacheRead":200,"cacheWrite":0}}),
        ] {
            warming.record(&event);
        }
        events.cache_warm_usage = warming.usage;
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
            (166, 11, 550, 3)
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

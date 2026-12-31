use super::{Engine, ResponseUsage};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    io::{BufRead, Read},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
};

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CompactionBudget {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserve_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_recent_tokens: Option<u32>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct CompactionOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reserve_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub keep_recent_tokens: Option<u32>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub model_overrides: BTreeMap<String, CompactionBudget>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderRetry {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_retry_delay_ms: Option<u32>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct RetryOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_delay_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_agent_delay_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderRetry>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum PiTransport {
    Auto,
    Sse,
    Websocket,
    WebsocketCached,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CacheWarming {
    Off,
    Streaming,
    Idle,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct RuntimeOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compaction: Option<CompactionOptions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry: Option<RetryOptions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_warming: Option<CacheWarming>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<PiTransport>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_idle_timeout_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub websocket_connect_timeout_ms: Option<u32>,
}

impl RuntimeOptions {
    pub fn validate(&self) -> Result<(), &'static str> {
        if let Some(values) = &self.compaction {
            let valid = |value: Option<u32>| value.is_none_or(|tokens| tokens <= 1_000_000);
            if !valid(values.keep_recent_tokens)
                || !valid(values.reserve_tokens)
                || values.model_overrides.len() > 64
                || values.model_overrides.iter().any(|(name, value)| {
                    !name.split_once('/').is_some_and(|(provider, model)| {
                        !provider.is_empty()
                            && !model.is_empty()
                            && name.len() <= 200
                            && name.bytes().all(super::model_id_byte)
                            && !matches!(provider, "__proto__" | "constructor" | "prototype")
                    }) || !valid(value.keep_recent_tokens)
                        || !valid(value.reserve_tokens)
                })
            {
                return Err(
                    "Use valid provider/model IDs and compaction budgets of up to 1,000,000 tokens.",
                );
            }
        }
        if self.retry.as_ref().is_some_and(|retry| {
            retry.max_retries.is_some_and(|count| count > 12)
                || retry
                    .provider
                    .as_ref()
                    .is_some_and(|provider| provider.max_retries.is_some_and(|count| count > 12))
        }) {
            return Err("Pi retry limits must be between zero and twelve.");
        }
        for timeout in [self.http_idle_timeout_ms, self.websocket_connect_timeout_ms]
            .into_iter()
            .chain(
                self.retry
                    .iter()
                    .flat_map(|retry| [retry.base_delay_ms, retry.max_agent_delay_ms]),
            )
            .chain(
                self.retry
                    .iter()
                    .filter_map(|retry| retry.provider.as_ref())
                    .flat_map(|retry| [retry.timeout_ms, retry.max_retry_delay_ms]),
            )
            .flatten()
        {
            if timeout > 3_600_000 {
                return Err("Enter a Pi timeout or retry delay of at most 3,600,000 milliseconds.");
            }
        }
        Ok(())
    }
}

pub(super) fn load(directory: &Path) -> io::Result<RuntimeOptions> {
    match fs::read(directory.join("tiller-pi-runtime.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => Ok(RuntimeOptions::default()),
        Err(problem) => Err(problem),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiResource {
    pub kind: String,
    pub name: Option<String>,
    pub path: Option<String>,
    pub scope: Option<String>,
    pub origin: Option<String>,
    pub status: String,
    pub selected_path: Option<String>,
    pub description: Option<String>,
    pub package_source: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PiInventory {
    #[serde(default)]
    pub resources: Vec<PiResource>,
    #[serde(default)]
    pub diagnostics: Vec<PiResource>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub active_tools: Vec<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub observed_at: Option<u64>,
    pub effective: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_activity: Option<PiCacheActivity>,
    #[serde(skip)]
    pub(super) cache_owner: Option<u64>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct PiCacheActivity {
    pub requests: u64,
    pub completed: u64,
    pub unconfirmed: u64,
    pub with_cache_reads: u64,
    pub without_cache_reads: u64,
    pub usage: ResponseUsage,
}

impl PiInventory {
    pub(super) fn note_cache_event(&mut self, record: &str) {
        if record.len() > 2048 {
            return;
        }
        let Ok(event) = serde_json::from_str::<Value>(record) else {
            return;
        };
        if let Some(phase) = event["refresh"].as_str()
            && matches!(phase, "started" | "completed" | "unconfirmed")
        {
            let activity = self
                .cache_activity
                .get_or_insert_with(PiCacheActivity::default);
            match phase {
                "started" => activity.requests = activity.requests.saturating_add(1),
                "unconfirmed" => activity.unconfirmed = activity.unconfirmed.saturating_add(1),
                "completed" => {
                    activity.completed = activity.completed.saturating_add(1);
                    if let Some(usage) = ResponseUsage::parse(&event) {
                        if usage.cache_read > 0 {
                            activity.with_cache_reads = activity.with_cache_reads.saturating_add(1);
                        } else if usage.input > 0 || usage.cache_write > 0 {
                            activity.without_cache_reads =
                                activity.without_cache_reads.saturating_add(1);
                        }
                        activity.usage.add(usage);
                    }
                }
                _ => unreachable!(),
            }
            return;
        }
        let Some(settings) = self.effective.as_mut().and_then(Value::as_object_mut) else {
            return;
        };
        let status = settings.entry("cache_status").or_insert_with(|| json!({}));
        let Some(status) = status.as_object_mut() else {
            return;
        };
        if event.get("state").is_some() {
            status.clear();
        }
        for field in [
            "state",
            "reason",
            "decision",
            "phase",
            "next_warm_at",
            "extension_override",
        ] {
            if let Some(value) = event
                .get(field)
                .filter(|value| value.is_string() || value.is_u64() || value.is_boolean())
            {
                status.insert(field.into(), value.clone());
            }
        }
    }
}

impl Engine {
    pub fn runtime_options(&self) -> RuntimeOptions {
        self.runtime_options
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn save_runtime_options(&self, value: RuntimeOptions) -> io::Result<()> {
        value.validate().map_err(io::Error::other)?;
        let mut current = self
            .runtime_options
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let destination = self.assets.join("tiller-pi-runtime.json");
        let temporary = destination.with_extension("tmp");
        fs::write(&temporary, serde_json::to_vec_pretty(&value)?)?;
        fs::rename(temporary, destination)?;
        *current = value;
        self.stop_idle_pi();
        Ok(())
    }

    pub(super) fn track_pi_inventory(
        &self,
        directory: PathBuf,
        generation: u64,
    ) -> PiInventoryLease {
        PiInventoryLease {
            directory,
            generation,
            inventories: self.pi_inventories.clone(),
            updates: self.pi_cache_updates.clone(),
            worker_ended: true,
        }
    }

    /// Changes each time a Pi cache event or inventory is recorded, so a waiter wakes on the event instead of polling.
    pub fn pi_cache_updates(&self) -> tokio::sync::watch::Receiver<u64> {
        self.pi_cache_updates.subscribe()
    }

    pub fn has_native_runtime(&self) -> bool {
        self.pi.as_ref().is_some_and(|pi| {
            pi.sdk != pi.cli
                && pi.sdk.is_file()
                && pi.sdk.with_file_name("cli.js").is_file()
                && fs::File::open(&pi.node)
                    .and_then(|mut file| {
                        let mut header = [0; 4];
                        file.read_exact(&mut header)?;
                        Ok(header == *b"\x7fELF")
                    })
                    .unwrap_or(false)
        })
    }

    pub(super) fn prepare_runtime(
        &self,
        inventory: bool,
        options: &RuntimeOptions,
    ) -> Result<Command, String> {
        self.prepare_runtime_for_attempt(inventory, options, None)
    }

    pub(super) fn prepare_runtime_for_attempt(
        &self,
        inventory: bool,
        options: &RuntimeOptions,
        attempt: Option<(&str, &Path)>,
    ) -> Result<Command, String> {
        self.prepare_runtime_for_attempt_framed(inventory, options, attempt, None)
    }

    pub(super) fn prepare_runtime_for_attempt_framed(
        &self,
        inventory: bool,
        options: &RuntimeOptions,
        attempt: Option<(&str, &Path)>,
        key_frame: Option<&[u8]>,
    ) -> Result<Command, String> {
        let Some(pi) = self.pi.as_ref().filter(|_| self.has_native_runtime()) else {
            if attempt.is_some() {
                return Err("The packaged Pi runtime is unavailable for supervision.".into());
            }
            if self.has_provider_keys() {
                return Err(super::KEYS_NEED_BUNDLED_PI.into());
            }
            return Ok(self.pi_command());
        };
        let mut command = if let Some((attempt, transcript)) = attempt {
            let executable = self
                .supervisor_executable()
                .ok_or("The packaged Tiller supervisor is unavailable.")?;
            let mut command = self.command(executable);
            command
                .kill_on_drop(false)
                .arg("--internal-attempt-supervisor")
                .arg(attempt)
                .arg("200")
                .arg("10000")
                .arg(transcript)
                .arg(&pi.node);
            command
        } else {
            self.command(&pi.node)
        };
        command
            .arg("--import")
            .arg(super::node_import_specifier(
                &self.assets.join("pi-runtime.mjs"),
            )?)
            .arg(pi.sdk.with_file_name("cli.js"))
            .env("WORKBENCH_PI_SDK", &pi.sdk)
            .env(
                "TILLER_PI_SKILL_OVERRIDES",
                self.assets
                    .parent()
                    .expect("profile")
                    .join("pi-skill-overrides.json"),
            )
            .env(
                "TILLER_PI_OVERRIDES",
                serde_json::to_string(options).expect("runtime options serialize"),
            );
        if inventory {
            command.env("TILLER_PI_INVENTORY", "1");
        }
        #[cfg(unix)]
        {
            let _ = key_frame;
            self.attach_provider_keys(&mut command)?;
        }
        #[cfg(windows)]
        if let Some(frame) = key_frame {
            command.env("TILLER_PROVIDER_KEYS_STDIN_BYTES", frame.len().to_string());
        } else {
            self.attach_provider_keys(&mut command)?;
        }
        Ok(command)
    }

    pub(super) fn store_pi_inventory(&self, directory: PathBuf, mut inventory: PiInventory) {
        inventory.observed_at = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .map(|age| age.as_secs());
        let mut snapshots = self
            .pi_inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(current) = snapshots.get(&directory)
            && current.cache_owner > inventory.cache_owner
        {
            return;
        }
        if snapshots.len() >= 64
            && !snapshots.contains_key(&directory)
            && let Some(oldest) = snapshots
                .iter()
                .min_by_key(|(_, item)| item.observed_at)
                .map(|(path, _)| path.clone())
        {
            snapshots.remove(&oldest);
        }
        snapshots.insert(directory, inventory);
        drop(snapshots);
        self.pi_cache_updates
            .send_modify(|count| *count = count.wrapping_add(1));
    }

    pub(super) fn persist_pi_inventories(&self) -> io::Result<()> {
        let snapshots = self
            .pi_inventories
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut file = tempfile::NamedTempFile::new_in(&self.assets)?;
        serde_json::to_writer(file.as_file_mut(), &*snapshots)?;
        file.persist(self.assets.join("last-inventories.json"))?;
        Ok(())
    }

    pub fn pi_diagnostic_summary(&self) -> Option<Value> {
        let inventories = self
            .pi_inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let inventory = inventories
            .values()
            .max_by_key(|inventory| inventory.observed_at)?;
        let counts = |entries: &[PiResource]| {
            let mut counts = BTreeMap::<&'static str, usize>::new();
            for resource in entries {
                let status = match resource.status.as_str() {
                    "loaded" => "loaded",
                    "failed" | "error" => "failed",
                    "warning" => "warning",
                    "shadowed" => "shadowed",
                    "active" | "connected" => "active",
                    "disabled" => "disabled",
                    "skipped" => "skipped",
                    "unavailable" => "unavailable",
                    _ => "other",
                };
                *counts.entry(status).or_default() += 1;
            }
            counts
        };
        let effective = inventory.effective.as_ref();
        let integer = |group: &str, field: &str| {
            effective
                .and_then(|settings| settings.get(group))
                .and_then(|settings| settings.get(field))
                .and_then(Value::as_u64)
        };
        let boolean = |group: &str, field: &str| {
            effective
                .and_then(|settings| settings.get(group))
                .and_then(|settings| settings.get(field))
                .and_then(Value::as_bool)
        };
        Some(json!({
            "observed_at":inventory.observed_at,
            "resources":counts(&inventory.resources),
            "diagnostics":counts(&inventory.diagnostics),
            "tool_count":inventory.active_tools.len(),
            "truncated":inventory.truncated,
            "effective":{
                "compaction_enabled":boolean("compaction","enabled"),
                "reserve_tokens":integer("model_compaction","reserveTokens").or_else(||integer("compaction","reserveTokens")),
                "keep_recent_tokens":integer("model_compaction","keepRecentTokens").or_else(||integer("compaction","keepRecentTokens")),
                "retry_enabled":boolean("retry","enabled"),
                "max_retries":integer("retry","maxRetries")
            }
        }))
    }

    pub fn pi_inventory(&self, project: &Path) -> Option<PiInventory> {
        let path = project.canonicalize().ok()?;
        self.pi_inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(&path)
            .cloned()
    }

    pub fn pi_cache_report(&self, project: &Path) -> Option<Value> {
        let path = project.canonicalize().ok()?;
        let inventories = self
            .pi_inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let snapshot = inventories.get(&path)?;
        Some(json!({
            "model":snapshot.model,
            "provider":snapshot.provider,
            "status":snapshot.effective.as_ref().and_then(|effective| effective.get("cache_status")),
            "activity":snapshot.cache_activity,
        }))
    }

    fn pi_history_file(&self, directory: &Path, session: &str) -> Option<PathBuf> {
        let suffix = format!("_{session}.jsonl");
        let managed = self.managed_directory(session, directory).ok()?;
        let mut files = fs::read_dir(managed.as_ref().unwrap_or(&self.sessions))
            .ok()?
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.file_type().is_ok_and(|kind| kind.is_file())
                    && entry
                        .file_name()
                        .to_str()
                        .is_some_and(|name| name.ends_with(&suffix))
            });
        let file = files.next()?;
        if files.next().is_some() || file.metadata().ok()?.len() > 32 * 1024 * 1024 {
            return None;
        }
        let path = file.path();
        let mut lines = std::io::BufReader::new(fs::File::open(&path).ok()?).lines();
        let entry = serde_json::from_str::<Value>(&lines.next()?.ok()?).ok()?;
        (entry["id"] == session
            && entry["type"] == "session"
            && entry["cwd"]
                .as_str()
                .is_some_and(|cwd| Path::new(cwd) == directory)
            && lines.next().is_some_and(|line| line.is_ok()))
        .then_some(path)
    }

    pub fn has_pi_history(&self, directory: &Path, session: &str) -> bool {
        self.pi_history_file(directory, session).is_some()
    }

    pub async fn session_history(
        &self,
        directory: &Path,
        session: &str,
        operation: Value,
    ) -> Result<Value, String> {
        self.session_history_for_worktree(directory, session, operation, None)
            .await
    }

    pub async fn session_history_for_worktree(
        &self,
        directory: &Path,
        session: &str,
        operation: Value,
        worktree: Option<&Path>,
    ) -> Result<Value, String> {
        let pi = self
            .pi
            .as_ref()
            .filter(|_| self.has_native_runtime())
            .ok_or("Bundled Pi is unavailable.")?;
        let managed = self.managed_directory(session, directory)?;
        let lease = if operation["action"] != "tree"
            && !(managed.is_some() && operation["action"] == "fork")
        {
            Some(self.start_pi_session(session)?)
        } else {
            None
        };
        let path = self
            .pi_history_file(directory, session)
            .ok_or("This chat has no matching saved Pi session.")?;

        if lease.is_some() {
            self.discard_parked_pi(session).await;
        }
        let mut cmd = self.command(&pi.node);
        if let Some(target) = worktree {
            if operation["action"] != "fork" || managed.is_none() {
                return Err("An isolated fork requires a managed Pi session.".into());
            }
            cmd.env("TILLER_FORK_WORKTREE", target);
        }
        if let Some(dir) = managed {
            cmd.current_dir(directory)
                .env("TILLER_HISTORY_DIRECTORY", dir);
            if operation["action"] == "label" {
                self.bind_native_writer_environment(&mut cmd)?;
            }
        }
        cmd.env("WORKBENCH_PI_SDK", &pi.sdk)
            .arg(self.assets.join("pi-session.mjs"))
            .arg(
                path.parent()
                    .ok_or("Pi history directory is unavailable.")?,
            )
            .arg(session)
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|_| "Could not open the Pi session.")?;
        let mut stdin = child
            .stdin
            .take()
            .ok_or("Could not write to the Pi session helper.")?;
        tokio::time::timeout(Duration::from_secs(10), async {
            stdin
                .write_all(operation.to_string().as_bytes())
                .await
                .map_err(|_| "Could not pass the Pi session command.")?;
            drop(stdin);
            let result = child
                .wait_with_output()
                .await
                .map_err(|_| "Could not read the Pi session.")?;
            if !result.status.success() {
                return Err("Pi could not perform the requested session operation.".into());
            }
            if operation["action"] == "label" {
                return Ok(json!({"label":operation["label"]}));
            }
            serde_json::from_slice(&result.stdout)
                .map_err(|_| "Pi returned an unreadable history.".into())
        })
        .await
        .map_err(|_| "Pi session operation timed out.")?
    }

    /// The provider and model that compact a session: the chat's own model, else the provider's configured one.
    pub(super) async fn compaction_model(
        &self,
        provider: &str,
        managed: Option<&PathBuf>,
    ) -> Result<(String, String), String> {
        let settings = self.settings();
        let (namespace, configured) = match provider {
            "Claude" | "claude-code-cli" => (
                "claude-code-cli",
                settings
                    .profiles
                    .chat
                    .claude_model
                    .or(settings.claude_model),
            ),
            "GPT" | "openai-codex" => (
                "openai-codex",
                settings.profiles.chat.gpt_model.or(settings.gpt_model),
            ),
            other => (other, None),
        };
        let exact = managed
            .map(|directory| super::agent_model(directory, provider))
            .transpose()?
            .flatten();
        let model = self
            .resolve_subscription_model(
                provider,
                exact.as_deref().or(configured.as_deref()),
                configured.as_deref(),
            )
            .await?;
        Ok((namespace.to_owned(), model))
    }

    pub async fn compact_pi(
        &self,
        provider: &str,
        dir: &Path,
        session: &str,
        note: &str,
    ) -> Result<Value, String> {
        if !self.has_native_runtime() {
            return Err("Native compaction requires the bundled Pi runtime.".into());
        }
        let _lease = self.start_pi_session(session)?;
        let directory = dir
            .canonicalize()
            .map_err(|_| "Could not open the project folder.")?;
        let path = self
            .pi_history_file(&directory, session)
            .ok_or("This project has no matching saved Pi session.")?;
        match provider {
            "GPT" | "openai-codex" => self.check_subscription("GPT").await?,
            "Claude" | "claude-code-cli" => self.check_subscription("Claude").await?,
            // Every other provider has a key rather than a sign-in; Pi says so if it is refused.
            _ => {}
        }
        self.discard_parked_pi(session).await;
        let settings = self.settings();
        #[cfg(windows)]
        let key_frame = self.provider_key_frame()?;
        #[cfg(windows)]
        let mut command = self.prepare_runtime_for_attempt_framed(
            false,
            &self.runtime_options(),
            None,
            key_frame.as_deref(),
        )?;
        #[cfg(unix)]
        let mut command = self.prepare_runtime(false, &self.runtime_options())?;
        let managed = self.managed_directory(session, &directory)?;
        if let Some(dir) = managed.as_ref() {
            self.bind_managed(&mut command, dir, "desktop")?;
        }
        let (namespace, model) = self.compaction_model(provider, managed.as_ref()).await?;
        command
            .current_dir(&directory)
            .args([
                "--mode",
                "rpc",
                "--provider",
                &namespace,
                "--model",
                &model,
                "--session",
            ])
            .arg(&path)
            .arg("--session-dir")
            .arg(managed.as_ref().unwrap_or(&self.sessions))
            .args([
                "--offline",
                "--no-extensions",
                "--no-mcp",
                "--no-skills",
                "--no-prompt-templates",
                "--no-themes",
                "--no-context-files",
                "--no-tools",
            ]);
        if let Some(flag) = self.project_resource_flag(&directory, settings.project_resources) {
            command.arg(flag);
        }
        if namespace == "claude-code-cli" {
            super::configure_claude_bridge(
                &mut command,
                &self.assets,
                &self.claude_bridge,
                &self.claude,
                false,
            );
        }
        command
            .env("TILLER_SELECTED_MODEL", model)
            .env("TILLER_SELECTED_PROVIDER", namespace)
            .arg("--extension")
            .arg(self.assets.join("context.ts"));
        if managed.is_some() {
            command
                .arg("--extension")
                .arg(self.assets.join("guard.ts"))
                .arg("--extension")
                .arg(self.assets.join("native-owner.mjs"));
        }
        #[cfg(unix)]
        let mut rpc = PiRpc::spawn(command)?;
        #[cfg(windows)]
        let mut rpc = PiRpc::spawn_with_frame(command, key_frame)?;
        let state = rpc
            .request("get_state", json!({}), Duration::from_secs(15))
            .await?;
        if state["sessionId"] != session
            || state["sessionFile"].as_str().map(Path::new) != Some(path.as_path())
        {
            return Err("Pi opened a different session. Compaction was cancelled.".into());
        }
        // Await the compact response before closing stdin. EOF ends the RPC worker.
        let result = rpc
            .request(
                "compact",
                json!({"customInstructions": note}),
                Duration::from_secs(180),
            )
            .await?;
        let summary = result["summary"]
            .as_str()
            .ok_or("Pi did not return a compaction summary.")?;
        Ok(json!({
            "summary": summary,
            "tokens_before": result["tokensBefore"].as_u64(),
            "estimated_tokens_after": result["estimatedTokensAfter"].as_u64(),
            "usage": ResponseUsage::parse(&result),
        }))
    }
}

pub(super) fn restore_inventories(
    assets: &Path,
) -> std::collections::HashMap<PathBuf, PiInventory> {
    let mut saved: std::collections::HashMap<PathBuf, PiInventory> =
        fs::File::open(assets.join("last-inventories.json"))
            .ok()
            .and_then(|f| serde_json::from_reader(f).ok())
            .unwrap_or_default();
    for snapshot in saved.values_mut() {
        if let Some(settings) = snapshot.effective.as_mut().and_then(Value::as_object_mut) {
            settings.insert(
                "cache_status".into(),
                json!({"state":"inactive","reason":"Previous desktop session ended."}),
            );
        }
        if let Some(activity) = &mut snapshot.cache_activity {
            activity.unconfirmed = activity
                .unconfirmed
                .max(activity.requests.saturating_sub(activity.completed));
        }
    }
    saved
}

pub(super) struct PiInventoryLease {
    directory: PathBuf,
    generation: u64,
    inventories: Arc<std::sync::Mutex<std::collections::HashMap<PathBuf, PiInventory>>>,
    updates: Arc<tokio::sync::watch::Sender<u64>>,
    worker_ended: bool,
}

impl PiInventoryLease {
    pub(super) fn resume(mut self) {
        self.worker_ended = false;
    }

    pub(super) fn record(&self, event: &str) {
        let mut inventories = self
            .inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(snapshot) = inventories
            .get_mut(&self.directory)
            .filter(|snapshot| snapshot.cache_owner == Some(self.generation))
        {
            snapshot.note_cache_event(event);
            drop(inventories);
            self.updates
                .send_modify(|count| *count = count.wrapping_add(1));
        }
    }
}

impl Drop for PiInventoryLease {
    fn drop(&mut self) {
        if !self.worker_ended {
            return;
        }
        let mut inventories = self
            .inventories
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(snapshot) = inventories
            .get_mut(&self.directory)
            .filter(|snapshot| snapshot.cache_owner == Some(self.generation))
        {
            if let Some(activity) = &mut snapshot.cache_activity {
                activity.unconfirmed = activity
                    .requests
                    .saturating_sub(activity.completed)
                    .max(activity.unconfirmed);
            }
            if !snapshot
                .effective
                .as_ref()
                .is_some_and(|settings| settings["cache_status"]["state"] == "inactive")
            {
                snapshot
                    .note_cache_event(r#"{"state":"inactive","reason":"The Pi worker ended."}"#);
            }
            drop(inventories);
            self.updates
                .send_modify(|count| *count = count.wrapping_add(1));
        }
    }
}

/// A disposable connection to Pi's native JSON-line RPC protocol.
pub struct PiRpc {
    _child: Child,
    input: ChildStdin,
    output: tokio::io::Lines<BufReader<ChildStdout>>,
    next_id: u64,
    #[cfg(windows)]
    key_frame: Option<Vec<u8>>,
    #[cfg(windows)]
    sending_key_frame: bool,
}

impl PiRpc {
    pub fn spawn(mut command: Command) -> Result<Self, String> {
        let mut child = command
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start Pi RPC.")?;
        let input = child.stdin.take().ok_or("Could not write to Pi RPC.")?;
        let output = BufReader::new(child.stdout.take().ok_or("Could not read Pi RPC.")?).lines();
        Ok(Self {
            _child: child,
            input,
            output,
            next_id: 0,
            #[cfg(windows)]
            key_frame: None,
            #[cfg(windows)]
            sending_key_frame: false,
        })
    }

    #[cfg(windows)]
    pub(super) fn spawn_with_frame(
        mut command: Command,
        frame: Option<Vec<u8>>,
    ) -> Result<Self, String> {
        if let Some(bytes) = &frame {
            command.env("TILLER_PROVIDER_KEYS_STDIN_BYTES", bytes.len().to_string());
        }
        let mut rpc = Self::spawn(command)?;
        rpc.key_frame = frame;
        Ok(rpc)
    }

    pub async fn request(
        &mut self,
        operation: &str,
        options: Value,
        wait: Duration,
    ) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id.to_string();
        let mut message = options
            .as_object()
            .cloned()
            .ok_or("Invalid Pi RPC request.")?;
        message.insert("id".into(), json!(id));
        message.insert("type".into(), json!(operation));
        let response = tokio::time::timeout(wait, async {
            #[cfg(windows)]
            if let Some(mut bytes) = self.key_frame.take() {
                self.sending_key_frame = true;
                let result = self.input.write_all(&bytes).await;
                bytes.fill(0);
                self.sending_key_frame = false;
                if result.is_err() {
                    let _ = self._child.start_kill();
                    return Err("Could not pass provider keys to Pi.".into());
                }
            }
            let line =
                serde_json::to_string(&message).map_err(|_| "Could not encode Pi RPC request.")?;
            self.input
                .write_all(line.as_bytes())
                .await
                .map_err(|_| "Could not write to Pi RPC.")?;
            self.input
                .write_all(b"\n")
                .await
                .map_err(|_| "Could not write to Pi RPC.")?;
            while let Some(line) = self
                .output
                .next_line()
                .await
                .map_err(|_| "Could not read Pi RPC.")?
            {
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if value["type"] == "response" && value["id"].as_str() == Some(&id) {
                    return if value["success"] == true {
                        Ok(value["data"].clone())
                    } else {
                        Err(value["error"]
                            .as_str()
                            .unwrap_or("Pi rejected the request.")
                            .chars()
                            .take(500)
                            .collect())
                    };
                }
            }
            Err("Pi exited before replying.".into())
        })
        .await;
        #[cfg(windows)]
        if response.is_err() && self.sending_key_frame {
            let _ = self._child.start_kill();
            self.sending_key_frame = false;
        }
        response.map_err(|_| "Pi RPC request timed out.")?
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ProjectTrust {
    #[default]
    Inherit,
    Deny,
    Allow,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum PackageAction {
    List,
    Install { source: String },
    Remove { source: String },
    SetEnabled { source: String, enabled: bool },
    Update { source: String },
    ChangeVersion { source: String, target: String },
    Rollback { source: String },
}

impl Engine {
    pub(super) fn project_resource_flag(
        &self,
        directory: &Path,
        enabled: bool,
    ) -> Option<&'static str> {
        if !enabled {
            return Some("--no-approve");
        }
        match self.project_trust(directory) {
            ProjectTrust::Inherit => None,
            ProjectTrust::Deny => Some("--no-approve"),
            ProjectTrust::Allow => Some("--approve"),
        }
    }

    pub fn project_trust(&self, root: &Path) -> ProjectTrust {
        let Ok(root) = root.canonicalize() else {
            return ProjectTrust::Inherit;
        };
        self.pi_project_trust
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(&root)
            .copied()
            .unwrap_or_default()
    }

    pub fn set_project_trust(&self, root: &Path, trust: ProjectTrust) -> io::Result<()> {
        let root = root.canonicalize()?;
        let mut current = self
            .pi_project_trust
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let mut next = current.clone();
        if trust == ProjectTrust::Inherit {
            next.remove(&root);
        } else {
            next.insert(root, trust);
        }
        let path = self.assets.join("tiller-pi-project-trust.json");
        let temporary = path.with_extension("tmp");
        fs::write(&temporary, serde_json::to_vec_pretty(&next)?)?;
        fs::rename(temporary, path)?;
        *current = next;
        self.stop_idle_pi();
        Ok(())
    }

    pub async fn pi_packages(&self, root: &Path, action: PackageAction) -> Result<Value, String> {
        let pi = self
            .pi
            .as_ref()
            .filter(|_| self.has_native_runtime())
            .ok_or("Native package management requires bundled Pi.")?;
        let source = match &action {
            PackageAction::List => None,
            PackageAction::Install { source }
            | PackageAction::Remove { source }
            | PackageAction::SetEnabled { source, .. }
            | PackageAction::Update { source }
            | PackageAction::ChangeVersion { source, .. }
            | PackageAction::Rollback { source } => Some(source),
        };
        let target = if let PackageAction::ChangeVersion { target, .. } = &action {
            Some(target)
        } else {
            None
        };
        for source in source.into_iter().chain(target) {
            if source.is_empty()
                || source.len() > 512
                || source.starts_with('-')
                || source.chars().any(char::is_control)
            {
                return Err("Enter a valid Pi package source.".into());
            }
        }
        let _package_job = self.pi_package_jobs.lock().await;
        let config = root.join(".pi");
        for path in [&config, &config.join("settings.json")] {
            if super::project_config_paths::is_unsafe(path).unwrap_or(true) {
                return Err(
                    "Pi’s project configuration points outside its normal location.".into(),
                );
            }
        }
        if self.project_trust(root) == ProjectTrust::Deny
            && !matches!(
                action,
                PackageAction::List | PackageAction::SetEnabled { .. }
            )
        {
            return Err("This project blocks Pi package execution.".into());
        }
        if !matches!(
            action,
            PackageAction::List | PackageAction::SetEnabled { .. }
        ) {
            for directory in [config.join("npm"), config.join("git")] {
                check_managed_package_paths(&directory)?;
            }
        }
        if !matches!(action, PackageAction::List) {
            self.stop_idle_pi();
        }
        let mut child = self
            .command(&pi.node)
            .current_dir(root)
            .arg(self.assets.join("pi-packages.mjs"))
            .arg(self.assets.join("tiller-pi-package-history.json"))
            .env("WORKBENCH_PI_SDK", &pi.sdk)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|_| "Could not start the Pi package manager.")?;
        let mut input = child
            .stdin
            .take()
            .ok_or("Could not write to the Pi package manager.")?;
        let payload =
            serde_json::to_vec(&action).map_err(|_| "Could not encode the package operation.")?;
        let output = tokio::time::timeout(Duration::from_secs(90), async {
            input.write_all(&payload).await?;
            drop(input);
            child.wait_with_output().await
        })
        .await
        .map_err(|_| "Pi package management timed out.")?
        .map_err(|_| "Could not read the Pi package manager’s reply.")?;
        let reply = String::from_utf8_lossy(&output.stdout)
            .lines()
            .rev()
            .find_map(|line| serde_json::from_str::<Value>(line).ok())
            .ok_or("Pi did not return a package report.")?;
        if let Some(problem) = reply["error"].as_str() {
            Err(problem.into())
        } else {
            Ok(reply)
        }
    }
}

fn check_managed_package_paths(root: &Path) -> Result<(), String> {
    let Ok(metadata) = root.symlink_metadata() else {
        return if root.try_exists().is_ok_and(|exists| !exists) {
            Ok(())
        } else {
            Err("Could not inspect Pi’s package directory.".into())
        };
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("Pi’s managed package directory must be inside this project.".into());
    }
    let mut directories = vec![root.to_path_buf()];
    while let Some(directory) = directories.pop() {
        let entries =
            fs::read_dir(&directory).map_err(|_| "Could not inspect Pi’s package directory.")?;
        for entry in entries {
            let entry = entry.map_err(|_| "Could not inspect a managed package path.")?;
            let file_type = entry
                .file_type()
                .map_err(|_| "Could not inspect a managed package path.")?;
            if file_type.is_dir() {
                directories.push(entry.path());
            } else if file_type.is_symlink()
                && !entry
                    .path()
                    .canonicalize()
                    .is_ok_and(|target| target.starts_with(root))
            {
                return Err(
                    "A managed Pi package path points outside its project package directory."
                        .into(),
                );
            } else if entry.file_name() == ".git"
                && !file_type.is_symlink()
                && root.ends_with("git")
            {
                return Err("A managed Pi package git directory redirects its metadata.".into());
            }
        }
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub enum LivePiInput {
    Steer(String),
    FollowUp(String),
    Tracked {
        request_id: String,
        text: String,
        follow_up: bool,
    },
    AbortRetry,
    AbortTurn {
        operation_id: String,
    },
}

impl LivePiInput {
    pub(super) fn rpc_message(&self, id: &str, retry_id: Option<&str>) -> Value {
        match self {
            Self::Steer(text) => json!({"id":id,"type":"steer","message":text}),
            Self::FollowUp(text) => json!({"id":id,"type":"follow_up","message":text}),
            Self::Tracked {
                request_id,
                text,
                follow_up,
            } => json!({
                "id":id,
                "type":if *follow_up {"follow_up"} else {"steer"},
                "message":format!("\0tiller:live:{request_id}:{text}"),
            }),
            Self::AbortTurn { operation_id } => {
                json!({"id":id,"type":"abort_if_current","expectedOperationId":operation_id})
            }
            Self::AbortRetry => {
                let retry_id = retry_id.expect("a native retry operation has a scoped ID");
                let message = format!("\0tiller:cancel-retry:{retry_id}");
                json!({"id":id,"type":"steer","message":message})
            }
        }
    }
}

use tokio::sync::{
    mpsc::{self, Receiver, Sender},
    oneshot,
};

#[derive(Clone, Debug, Serialize)]
pub struct PiRetryStatus {
    pub id: String,
    pub attempt: u64,
    pub max_attempts: u64,
    pub next_attempt_at_ms: u64,
    pub reason: &'static str,
}

pub(super) fn retry_clock_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_millis()).ok())
        .unwrap_or_default()
}

impl PiRetryStatus {
    pub(super) fn scheduled(event: &Value) -> Option<Self> {
        let id = event["tillerRetryId"].as_str()?;
        if id.len() != 36
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        {
            return None;
        }
        let error = event["errorMessage"]
            .as_str()
            .unwrap_or_default()
            .to_ascii_lowercase();
        let reason = if ["429", "rate limit", "too many requests"]
            .iter()
            .any(|text| error.contains(text))
        {
            "rate_limited"
        } else if ["timeout", "timed out"]
            .iter()
            .any(|text| error.contains(text))
        {
            "timeout"
        } else if ["500", "502", "503", "504", "529", "overload", "unavailable"]
            .iter()
            .any(|text| error.contains(text))
        {
            "provider_unavailable"
        } else if ["connection", "network", "socket", "terminated", "econn"]
            .iter()
            .any(|text| error.contains(text))
        {
            "connection"
        } else {
            "temporary_failure"
        };
        Some(Self {
            id: id.to_owned(),
            attempt: event["attempt"].as_u64()?,
            max_attempts: event["maxAttempts"].as_u64()?,
            next_attempt_at_ms: retry_clock_ms().saturating_add(event["delayMs"].as_u64()?),
            reason,
        })
    }

    pub(super) fn waiting(&self) -> bool {
        self.next_attempt_at_ms > retry_clock_ms()
    }
}

pub(super) struct LivePiRequest {
    pub input: LivePiInput,
    pub retry_id: Option<String>,
    pub result: oneshot::Sender<Result<(), &'static str>>,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct PiPendingInput {
    pub(super) steering: usize,
    pub(super) follow_up: usize,
}

pub(super) struct LivePiSlot {
    pub turn_id: String,
    operation_id: Option<String>,
    input_id: Option<String>,
    owned_operations: HashSet<String>,
    stop_scope_valid: bool,
    abort_enqueued: bool,
    pub sender: Sender<LivePiRequest>,
    pub ready: Arc<AtomicBool>,
    retry: Arc<std::sync::Mutex<Option<PiRetryStatus>>>,
    pending: Arc<std::sync::Mutex<PiPendingInput>>,
    steps: Arc<std::sync::Mutex<crate::live_steps::TurnSteps>>,
    text: Arc<std::sync::Mutex<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PiStopFailure {
    NotSent,
    Rejected,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct PiStopError {
    pub kind: PiStopFailure,
    pub message: &'static str,
}

impl PiStopError {
    fn classify(message: &'static str) -> Self {
        let kind = match message {
            "An exact Pi turn is required to request stop."
            | "Pi is not accepting live input for this turn."
            | "The Pi registration changed. No stop was sent."
            | "The Pi turn changed. No stop was sent."
            | "Pi’s live input queue is full or closed." => PiStopFailure::NotSent,
            "Pi rejected the stop request." => PiStopFailure::Rejected,
            _ => PiStopFailure::Unknown,
        };
        Self { kind, message }
    }
}

pub(super) struct LivePiRegistration<'a> {
    engine: &'a Engine,
    session: &'a str,
    sender: Sender<LivePiRequest>,
    pub ready: Arc<AtomicBool>,
    pub retry: Arc<std::sync::Mutex<Option<PiRetryStatus>>>,
    pub pending: Arc<std::sync::Mutex<PiPendingInput>>,
    pub steps: Arc<std::sync::Mutex<crate::live_steps::TurnSteps>>,
    pub text: Arc<std::sync::Mutex<String>>,
}

impl Drop for LivePiRegistration<'_> {
    fn drop(&mut self) {
        let mut live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if live
            .get(self.session)
            .is_some_and(|slot| slot.sender.same_channel(&self.sender))
        {
            live.remove(self.session);
        }
    }
}

impl LivePiRegistration<'_> {
    /// Update only the registration that received this provider event.
    pub(super) fn operation_event(&self, event: &Value, prompt_id: &str) {
        let mut live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(slot) = live
            .get_mut(self.session)
            .filter(|slot| slot.sender.same_channel(&self.sender))
        {
            let id = event["operationId"].as_str();
            let startup = event["requestId"].as_str() == Some(prompt_id);
            if startup {
                slot.input_id = id.map(str::to_owned);
            }
            let owned = startup
                || event["inputIds"].as_array().is_some_and(|ids| {
                    ids.len() == 1
                        && ids[0].as_str() == slot.input_id.as_deref()
                        && slot.input_id.is_some()
                });
            slot.operation_id = if owned { id.map(str::to_owned) } else { None };
            slot.stop_scope_valid = slot.operation_id.is_some();
            if let Some(id) = &slot.operation_id {
                slot.owned_operations.insert(id.clone());
            }
        }
    }

    pub(super) fn clear_operation(&self) {
        let mut live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(slot) = live
            .get_mut(self.session)
            .filter(|slot| slot.sender.same_channel(&self.sender))
        {
            slot.operation_id = None;
            slot.stop_scope_valid = false;
        }
    }

    pub(super) fn owns_operation(&self, operation_id: &str) -> bool {
        let live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        live.get(self.session)
            .filter(|slot| slot.sender.same_channel(&self.sender))
            .is_some_and(|slot| slot.owned_operations.contains(operation_id))
    }

    pub(super) fn owns_current_operation(&self, operation_id: &str) -> bool {
        let live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        live.get(self.session)
            .filter(|slot| slot.sender.same_channel(&self.sender))
            .is_some_and(|slot| {
                slot.stop_scope_valid && slot.operation_id.as_deref() == Some(operation_id)
            })
    }

    pub(super) fn abort_rejected(&self) {
        let mut live = self
            .engine
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(slot) = live
            .get_mut(self.session)
            .filter(|slot| slot.sender.same_channel(&self.sender))
        {
            slot.abort_enqueued = false;
        }
    }
}

impl Engine {
    pub(super) fn register_live_pi<'a>(
        &'a self,
        session: &'a str,
        requested_turn_id: Option<&str>,
    ) -> (LivePiRegistration<'a>, Receiver<LivePiRequest>) {
        let (sender, receiver) = mpsc::channel(8);
        let turn_id = requested_turn_id
            .map(str::to_owned)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let ready = Arc::new(AtomicBool::new(false));
        let retry = Arc::new(std::sync::Mutex::new(None));
        let pending = Arc::new(std::sync::Mutex::new(PiPendingInput::default()));
        let steps = Arc::new(std::sync::Mutex::new(
            crate::live_steps::TurnSteps::default(),
        ));
        let text = Arc::new(std::sync::Mutex::new(String::new()));
        self.live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .insert(
                session.into(),
                LivePiSlot {
                    turn_id,
                    operation_id: None,
                    input_id: None,
                    owned_operations: HashSet::new(),
                    stop_scope_valid: true,
                    abort_enqueued: false,
                    sender: sender.clone(),
                    ready: Arc::clone(&ready),
                    retry: Arc::clone(&retry),
                    pending: Arc::clone(&pending),
                    steps: Arc::clone(&steps),
                    text: Arc::clone(&text),
                },
            );
        (
            LivePiRegistration {
                engine: self,
                session,
                sender,
                ready,
                retry,
                pending,
                steps,
                text,
            },
            receiver,
        )
    }

    pub fn pi_live_steps(&self, session: &str) -> Vec<serde_json::Value> {
        let steps = self
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(session)
            .map(|slot| Arc::clone(&slot.steps));
        steps
            .map(|steps| {
                steps
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .snapshot()
            })
            .unwrap_or_default()
    }

    /// Read streamed text only from the expected live registration.
    pub fn pi_live_text(&self, session: &str, registration: &str) -> Option<String> {
        let text = self
            .live_pi
            .lock()
            .ok()?
            .get(session)
            .filter(|slot| slot.turn_id == registration)
            .map(|slot| Arc::clone(&slot.text))?;
        let value = text.lock().ok()?.clone();
        (!value.is_empty()).then_some(value)
    }

    pub fn pi_accepts_live_input(&self, session: &str) -> bool {
        self.live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(session)
            .is_some_and(|slot| slot.ready.load(Ordering::Acquire))
    }

    pub async fn live_pi_input(
        &self,
        session: &str,
        input: LivePiInput,
    ) -> Result<(), &'static str> {
        self.submit_live_pi_input(session, input, None, None, None)
            .await
    }

    /// The provider-owned operation token for this live registration.
    pub fn pi_live_turn_id(&self, session: &str) -> Option<String> {
        self.live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(session)
            .filter(|slot| slot.stop_scope_valid && !slot.abort_enqueued)
            .and_then(|slot| slot.operation_id.clone())
    }

    /// Distinguish a server job from a replacement registration on the same session.
    pub fn pi_live_registration_id(&self, session: &str) -> Option<String> {
        self.live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .get(session)
            .map(|slot| slot.turn_id.clone())
    }

    /// A successful return acknowledges the abort RPC only; the provider result remains authoritative.
    pub async fn abort_pi_turn(
        &self,
        session: &str,
        expected_registration: &str,
        expected_turn: &str,
    ) -> Result<(), &'static str> {
        self.submit_live_pi_input(
            session,
            LivePiInput::AbortTurn {
                operation_id: expected_turn.to_owned(),
            },
            None,
            Some(expected_turn),
            Some(expected_registration),
        )
        .await
    }

    /// Classify failures conservatively: an unrecognised response is an unknown outcome.
    pub async fn abort_pi_turn_scoped(
        &self,
        session: &str,
        expected_registration: &str,
        expected_turn: &str,
    ) -> Result<(), PiStopError> {
        self.abort_pi_turn(session, expected_registration, expected_turn)
            .await
            .map_err(PiStopError::classify)
    }

    pub fn pi_retry_status(&self, session: &str) -> Option<PiRetryStatus> {
        let live = self
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        live.get(session)?
            .retry
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn pi_pending_input(&self, session: &str) -> Option<PiPendingInput> {
        let live = self
            .live_pi
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        Some(
            *live
                .get(session)?
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner()),
        )
    }

    pub async fn cancel_pi_retry(
        &self,
        session: &str,
        expected_retry: &str,
    ) -> Result<(), &'static str> {
        self.submit_live_pi_input(
            session,
            LivePiInput::AbortRetry,
            Some(expected_retry),
            None,
            None,
        )
        .await
    }

    async fn submit_live_pi_input(
        &self,
        session: &str,
        input: LivePiInput,
        expected_retry: Option<&str>,
        expected_turn: Option<&str>,
        expected_registration: Option<&str>,
    ) -> Result<(), &'static str> {
        if matches!(input, LivePiInput::AbortTurn { .. }) && expected_turn.is_none() {
            return Err("An exact Pi turn is required to request stop.");
        }
        if matches!(&input, LivePiInput::Steer(text) | LivePiInput::FollowUp(text) if text.contains('\0'))
        {
            return Err("Live instructions cannot contain a null character.");
        }
        let (result, reply) = oneshot::channel();
        let registered_sender;
        {
            let mut live = self
                .live_pi
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let is_abort = matches!(input, LivePiInput::AbortTurn { .. });
            let slot = live
                .get_mut(session)
                .filter(|slot| is_abort || slot.ready.load(Ordering::Acquire))
                .ok_or("Pi is not accepting live input for this turn.")?;
            if expected_registration.is_some_and(|expected| expected != slot.turn_id.as_str()) {
                return Err("The Pi registration changed. No stop was sent.");
            }
            if expected_turn.is_some_and(|expected| slot.operation_id.as_deref() != Some(expected))
            {
                return Err("The Pi turn changed. No stop was sent.");
            }
            let abort = is_abort;
            // All other live inputs can enqueue a Pi message or alter retry flow.
            // Once one is accepted, this invocation no longer identifies one visible turn.
            let changes_turn = !abort;
            if abort && (!slot.stop_scope_valid || slot.abort_enqueued) {
                return Err("This reply has changed or is already stopping. No stop was sent.");
            }
            if changes_turn && slot.abort_enqueued {
                return Err(
                    "This reply is stopping. Wait for its outcome before sending another instruction.",
                );
            }
            let retry_id = if matches!(input, LivePiInput::AbortRetry) {
                let retry = slot.retry.lock().unwrap_or_else(|error| error.into_inner());
                let waiting = retry
                    .as_ref()
                    .filter(|retry| {
                        retry.waiting() && expected_retry.is_none_or(|id| id == retry.id)
                    })
                    .ok_or("Pi is not waiting to retry this request.")?;
                Some(waiting.id.clone())
            } else {
                None
            };
            slot.sender
                .try_send(LivePiRequest {
                    input,
                    retry_id,
                    result,
                })
                .map_err(|_| "Pi’s live input queue is full or closed.")?;
            if changes_turn {
                slot.stop_scope_valid = false;
            }
            if abort {
                slot.abort_enqueued = true;
            }
            registered_sender = slot.sender.clone();
        }
        let outcome = tokio::time::timeout(Duration::from_secs(8), reply).await
            .map_err(|_| "Pi has not confirmed the instruction. Check the activity before sending it again.")?
            .map_err(|_| "The active Pi turn ended before confirming the instruction.")?;
        if expected_turn.is_some() && outcome == Err("Pi rejected the stop request.") {
            let mut live = self
                .live_pi
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(slot) = live
                .get_mut(session)
                .filter(|slot| slot.sender.same_channel(&registered_sender))
            {
                slot.abort_enqueued = false;
            }
        }
        outcome
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uncertain_stop_responses_never_claim_rejection() {
        for message in [
            "Pi did not confirm the stop request; the outcome is unknown.",
            "Pi returned an unclear stop response; the outcome is unknown.",
            "Pi has not confirmed the instruction. Check the activity before sending it again.",
            "The active Pi turn ended before confirming the instruction.",
            "A future unrecognised Pi response",
        ] {
            assert_eq!(PiStopError::classify(message).kind, PiStopFailure::Unknown);
        }
        assert_eq!(
            PiStopError::classify("Pi rejected the stop request.").kind,
            PiStopFailure::Rejected
        );
        assert_eq!(
            PiStopError::classify("The Pi turn changed. No stop was sent.").kind,
            PiStopFailure::NotSent
        );
    }

    fn owner(registration: &LivePiRegistration<'_>, input: &str, operation: &str) {
        registration.operation_event(&json!({"requestId":"prompt","operationId":input}), "prompt");
        registration.operation_event(
            &json!({"operationId":operation,"inputIds":[input]}),
            "prompt",
        );
    }

    #[test]
    fn live_text_is_bound_to_the_registration_that_produced_it() {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            root.path().into(),
            "/bin/false".into(),
            root.path().join("absent"),
        )
        .unwrap();
        let (first, _rx) = engine.register_live_pi("chat", Some("turn-a"));
        *first.text.lock().unwrap() = "first partial".into();
        assert_eq!(
            engine.pi_live_text("chat", "turn-a").as_deref(),
            Some("first partial")
        );
        let (second, _rx) = engine.register_live_pi("chat", Some("turn-b"));
        *first.text.lock().unwrap() = "late old text".into();
        assert_eq!(engine.pi_live_text("chat", "turn-a"), None);
        assert_eq!(engine.pi_live_text("chat", "turn-b"), None);
        *second.text.lock().unwrap() = "new partial".into();
        drop(first);
        assert_eq!(
            engine.pi_live_text("chat", "turn-b").as_deref(),
            Some("new partial")
        );
    }

    #[tokio::test]
    async fn abort_registration_rejects_stale_identity_and_acknowledges_only_the_matching_request()
    {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            root.path().into(),
            "/bin/false".into(),
            root.path().join("absent"),
        )
        .unwrap();
        let (first, _first_rx) = engine.register_live_pi("chat", Some("turn-a"));
        first.ready.store(true, Ordering::Release);
        owner(&first, "input-a", "op-a");
        assert_eq!(
            engine.pi_live_registration_id("chat").as_deref(),
            Some("turn-a")
        );
        assert_eq!(engine.pi_live_turn_id("chat").as_deref(), Some("op-a"));
        drop(first);
        let (second, mut receiver) = engine.register_live_pi("chat", Some("turn-b"));
        second.ready.store(true, Ordering::Release);
        owner(&second, "input-b", "op-b");
        assert_eq!(
            engine
                .abort_pi_turn("chat", "turn-b", "op-a")
                .await
                .unwrap_err(),
            "The Pi turn changed. No stop was sent."
        );
        assert!(receiver.try_recv().is_err());
        let (result, ()) = tokio::join!(engine.abort_pi_turn("chat", "turn-b", "op-b"), async {
            let request = receiver.recv().await.unwrap();
            assert!(
                matches!(request.input, LivePiInput::AbortTurn { operation_id } if operation_id == "op-b")
            );
            let _ = request.result.send(Ok(()));
        });
        assert!(
            result.is_ok(),
            "only the RPC acknowledgement is represented by this return"
        );
    }

    #[test]
    fn queued_reply_does_not_become_the_original_jobs_stop_target() {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            root.path().into(),
            "/bin/false".into(),
            root.path().join("absent"),
        )
        .unwrap();
        let (registration, _receiver) = engine.register_live_pi("chat", Some("job-a"));
        owner(&registration, "input-a", "request-a");
        assert_eq!(engine.pi_live_turn_id("chat").as_deref(), Some("request-a"));
        registration.clear_operation();
        registration.operation_event(
            &json!({"operationId":"request-b","inputIds":["input-b"]}),
            "prompt",
        );
        assert!(engine.pi_live_turn_id("chat").is_none());
        assert!(!registration.owns_operation("request-b"));
        registration.operation_event(
            &json!({"operationId":"combined","inputIds":["input-a","input-b"]}),
            "prompt",
        );
        assert!(engine.pi_live_turn_id("chat").is_none());
    }

    #[tokio::test]
    async fn queued_follow_up_invalidates_the_observed_stop_and_stop_blocks_later_input() {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            root.path().into(),
            "/bin/false".into(),
            root.path().join("absent"),
        )
        .unwrap();
        let (first, mut receiver) = engine.register_live_pi("chat", Some("turn-a"));
        first.ready.store(true, Ordering::Release);
        owner(&first, "input-a", "op-a");
        let (queued, ()) = tokio::join!(
            engine.live_pi_input("chat", LivePiInput::FollowUp("next".into())),
            async {
                receiver.recv().await.unwrap().result.send(Ok(())).unwrap();
            },
        );
        assert!(queued.is_ok());
        assert!(engine.pi_live_turn_id("chat").is_none());
        assert!(
            engine
                .abort_pi_turn("chat", "turn-a", "op-a")
                .await
                .is_err()
        );
        assert!(receiver.try_recv().is_err());
        drop(first);
        let (second, mut receiver) = engine.register_live_pi("chat", Some("turn-b"));
        second.ready.store(true, Ordering::Release);
        owner(&second, "input-b", "op-b");
        let (stopped, ()) = tokio::join!(engine.abort_pi_turn("chat", "turn-b", "op-b"), async {
            let request = receiver.recv().await.unwrap();
            assert!(
                engine
                    .live_pi_input("chat", LivePiInput::FollowUp("next".into()))
                    .await
                    .is_err()
            );
            request.result.send(Ok(())).unwrap();
        });
        assert!(stopped.is_ok());
        assert!(receiver.try_recv().is_err());
    }

    #[tokio::test]
    async fn explicitly_rejected_abort_allows_live_input_on_the_same_registration() {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::new(
            root.path().into(),
            "/bin/false".into(),
            root.path().join("absent"),
        )
        .unwrap();
        let (registration, mut receiver) = engine.register_live_pi("chat", Some("turn-a"));
        registration.ready.store(true, Ordering::Release);
        owner(&registration, "input-a", "op-a");
        let (result, ()) = tokio::join!(engine.abort_pi_turn("chat", "turn-a", "op-a"), async {
            receiver
                .recv()
                .await
                .unwrap()
                .result
                .send(Err("Pi rejected the stop request."))
                .unwrap();
        });
        assert!(result.is_err());
        assert_eq!(engine.pi_live_turn_id("chat").as_deref(), Some("op-a"));
        let (result, ()) = tokio::join!(
            engine.live_pi_input("chat", LivePiInput::FollowUp("next".into())),
            async {
                receiver.recv().await.unwrap().result.send(Ok(())).unwrap();
            }
        );
        assert!(result.is_ok());
    }

    #[test]
    fn turn_abort_uses_pi_rpc_abort_command_not_a_steer_message() {
        assert_eq!(
            LivePiInput::AbortTurn {
                operation_id: "op-a".into()
            }
            .rpc_message("abort-1", None),
            json!({"id":"abort-1","type":"abort_if_current","expectedOperationId":"op-a"})
        );
    }

    #[test]
    fn ending_idle_cache_clears_next_refresh_only_for_its_inventory() {
        let directory = PathBuf::from("/example-project");
        let inventories = Arc::new(std::sync::Mutex::new(std::collections::HashMap::from([(
            directory.clone(),
            PiInventory {
                cache_owner: Some(4),
                cache_activity: Some(PiCacheActivity {
                    requests: 3,
                    completed: 1,
                    unconfirmed: 1,
                    ..PiCacheActivity::default()
                }),
                effective: Some(
                    json!({"cache_status":{"state":"scheduled","next_warm_at":1000,"decision":"warm"}}),
                ),
                ..PiInventory::default()
            },
        )])));
        let owner = |generation| PiInventoryLease {
            directory: directory.clone(),
            generation,
            inventories: inventories.clone(),
            updates: Arc::new(tokio::sync::watch::channel(0).0),
            worker_ended: true,
        };
        drop(owner(3));
        owner(4).resume();
        assert_eq!(
            inventories.lock().unwrap()[&directory]
                .effective
                .as_ref()
                .unwrap()["cache_status"]["state"],
            "scheduled"
        );
        drop(owner(4));
        let inventories = inventories.lock().unwrap();
        let status = &inventories[&directory].effective.as_ref().unwrap()["cache_status"];
        assert_eq!(status["state"], "inactive");
        assert!(status.get("next_warm_at").is_none());
        assert!(status.get("decision").is_none());
        assert_eq!(
            inventories[&directory]
                .cache_activity
                .as_ref()
                .unwrap()
                .unconfirmed,
            2
        );
    }

    // native_worker_reuses_session waited on a fixed 9 s poll for a cache refresh (failed once under load). Every
    // cache event the live owner records is announced, so a waiter wakes on the event; a stale owner's is not.
    #[test]
    fn recorded_cache_events_are_announced_to_waiters() {
        let directory = PathBuf::from("/example-project");
        let inventories = Arc::new(std::sync::Mutex::new(std::collections::HashMap::from([(
            directory.clone(),
            PiInventory {
                cache_owner: Some(4),
                ..PiInventory::default()
            },
        )])));
        let updates = Arc::new(tokio::sync::watch::channel(0).0);
        let mut seen = updates.subscribe();
        let lease = |generation| PiInventoryLease {
            directory: directory.clone(),
            generation,
            inventories: inventories.clone(),
            updates: updates.clone(),
            worker_ended: false,
        };
        let completed = r#"{"refresh":"completed","usage":{"input":1,"output":1,"cacheRead":5,"cacheWrite":0}}"#;
        lease(3).record(completed);
        assert!(
            !seen.has_changed().unwrap(),
            "a stale owner's event changed nothing and must wake nobody"
        );
        let live = lease(4);
        live.record(completed);
        assert!(
            seen.has_changed().unwrap(),
            "the live owner's refresh must wake a waiter"
        );
        seen.mark_unchanged();
        let mut ended = live;
        ended.worker_ended = true;
        drop(ended);
        assert!(
            seen.has_changed().unwrap(),
            "the worker ending must wake a waiter"
        );
        assert_eq!(
            inventories.lock().unwrap()[&directory]
                .cache_activity
                .as_ref()
                .unwrap()
                .completed,
            1
        );
    }
}

//! Permission-gated background commands owned by chats.
//!
//! The host supplies the same command permission decision it uses for foreground tools. Each
//! accepted command uses the platform's process containment and output storage.

mod command;
pub use command::TaskCommand;
#[cfg(target_os = "linux")]
mod supervisor_linux;
#[cfg(target_os = "linux")]
pub use supervisor_linux::run as run_linux_supervisor;

#[cfg(unix)]
#[path = "process_unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "process_windows.rs"]
mod platform;
#[cfg(windows)]
pub mod windows_command;

#[cfg(unix)]
pub type LaunchCommand = tokio::process::Command;
#[cfg(windows)]
pub use windows_command::WindowsTaskCommand as LaunchCommand;

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fmt, fs, io,
    path::{Path, PathBuf},
    process::ExitStatus,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    sync::{RwLock, broadcast, mpsc, oneshot},
};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LaunchRequest {
    pub chat_id: String,
    pub project_dir: PathBuf,
    pub script: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PermissionDenied(pub String);

impl From<&str> for PermissionDenied {
    fn from(value: &str) -> Self {
        Self(value.into())
    }
}

impl From<String> for PermissionDenied {
    fn from(value: String) -> Self {
        Self(value)
    }
}

/// Adapter point for Tiller's existing command-permission decision.
pub trait CommandPermission: Send + Sync + 'static {
    fn authorize(&self, request: &LaunchRequest) -> Result<(), PermissionDenied>;
}

impl<F> CommandPermission for F
where
    F: Fn(&LaunchRequest) -> Result<(), PermissionDenied> + Send + Sync + 'static,
{
    fn authorize(&self, request: &LaunchRequest) -> Result<(), PermissionDenied> {
        self(request)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OutputStream {
    Stdout,
    Stderr,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OutputChunk {
    pub chat_id: String,
    pub task_id: Uuid,
    pub stream: OutputStream,
    pub bytes: Vec<u8>,
    pub elapsed_ms: u64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TaskPhase {
    /// The process exists, but no stdout or stderr has been observed yet.
    Starting,
    /// At least one stdout or stderr byte has been observed.
    Running,
    Exited,
    /// The process exited without producing stdout or stderr.
    ExitedSilent,
    /// The supervisor ended without evidence that its task and descendants settled.
    Unknown,
}

impl TaskPhase {
    fn active(self) -> bool {
        matches!(self, Self::Starting | Self::Running)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskExitStatus {
    pub success: bool,
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub stopped: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TaskSummary {
    pub chat_id: String,
    pub task_id: Uuid,
    pub project_dir: PathBuf,
    pub script: String,
    pub output_file: PathBuf,
    pub phase: TaskPhase,
    pub status: Option<TaskExitStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    pub started_at_ms: u64,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CompletionEvent {
    pub chat_id: String,
    pub task_id: Uuid,
    pub status: TaskExitStatus,
    pub elapsed_ms: u64,
    pub output_file: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

pub struct LaunchedTask {
    pub task_id: Uuid,
    pub output_file: PathBuf,
    pub output: broadcast::Receiver<OutputChunk>,
}

#[derive(Debug)]
pub enum TaskError {
    Invalid(String),
    PermissionDenied(String),
    Io(io::Error),
    NotFound,
    WrongChat,
    NotRunning,
    StopFailed,
}

impl fmt::Display for TaskError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(message) | Self::PermissionDenied(message) => out.write_str(message),
            Self::Io(error) => error.fmt(out),
            Self::NotFound => out.write_str("background task not found"),
            Self::WrongChat => out.write_str("background task belongs to another chat"),
            Self::NotRunning => out.write_str("background task is not running"),
            Self::StopFailed => out.write_str("background task could not be stopped"),
        }
    }
}

impl std::error::Error for TaskError {}

impl From<io::Error> for TaskError {
    fn from(value: io::Error) -> Self {
        Self::Io(value)
    }
}

struct StopRequest {
    complete: oneshot::Sender<bool>,
}

struct StoredTask {
    summary: TaskSummary,
    output: broadcast::Sender<OutputChunk>,
    stop: Option<mpsc::UnboundedSender<StopRequest>>,
}

struct Shared {
    tasks: RwLock<HashMap<Uuid, StoredTask>>,
    history_root: PathBuf,
}

fn history_path(root: &Path, task_id: Uuid) -> PathBuf {
    root.join(format!("{task_id}.task.json"))
}

#[cfg(target_os = "linux")]
fn save_summary(root: &Path, summary: &TaskSummary) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut file, summary)?;
    file.as_file().sync_all()?;
    file.persist(history_path(root, summary.task_id))
        .map_err(|error| error.error)?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn read_summary(path: &Path) -> io::Result<Vec<u8>> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > 16 * 1024 * 1024 {
        return Err(io::Error::other("Invalid background task record"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Err(io::Error::other("Invalid background task record link"));
        }
    }
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(
        &mut std::io::Read::take(file, 16 * 1024 * 1024 + 1),
        &mut bytes,
    )?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err(io::Error::other("Background task record is too large"));
    }
    Ok(bytes)
}

#[cfg(target_os = "linux")]
fn load_summaries(root: &Path) -> io::Result<HashMap<Uuid, StoredTask>> {
    let mut tasks = HashMap::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|name| name.strip_suffix(".task.json"))
            .and_then(|name| Uuid::parse_str(name).ok())
        else {
            continue;
        };
        if !entry.file_type()?.is_file() {
            continue;
        }
        let Ok(bytes) = read_summary(&entry.path()) else {
            continue;
        };
        let Ok(mut summary) = serde_json::from_slice::<TaskSummary>(&bytes) else {
            continue;
        };
        if summary.task_id != id || summary.output_file != root.join(format!("{id}.log")) {
            continue;
        }
        if summary.phase.active() {
            summary.phase = TaskPhase::Unknown;
            summary.status = None;
            summary.warning =
                Some("Tiller restarted before it could confirm this task's outcome.".into());
        }
        let (output, _) = broadcast::channel(128);
        tasks.insert(
            id,
            StoredTask {
                summary,
                output,
                stop: None,
            },
        );
    }
    Ok(tasks)
}

#[cfg(not(target_os = "linux"))]
fn save_summary(_root: &Path, _summary: &TaskSummary) -> io::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn load_summaries(_root: &Path) -> io::Result<HashMap<Uuid, StoredTask>> {
    Ok(HashMap::new())
}

enum PreparedCommand {
    Platform(LaunchCommand),
    #[cfg(target_os = "linux")]
    Supervised(TaskCommand, Arc<platform::SupervisorConfig>),
}

#[derive(Clone)]
pub struct TaskManager {
    output_filter: Option<fn(&str) -> bool>,
    output_safe_prefix: Option<fn(&[u8]) -> usize>,
    output_may_continue: Option<fn(&str) -> bool>,
    output_key_boundaries: Option<fn(&str) -> (bool, bool)>,
    output_root: PathBuf,
    _output_guard: Arc<platform::OutputRootGuard>,
    permission: Arc<dyn CommandPermission>,
    completion: mpsc::UnboundedSender<CompletionEvent>,
    shared: Arc<Shared>,
    #[cfg(target_os = "linux")]
    linux_supervisor: Option<Arc<platform::SupervisorConfig>>,
    #[cfg(test)]
    settlement_errors: Arc<std::sync::atomic::AtomicUsize>,
}

impl TaskManager {
    pub fn open(
        output_root: impl AsRef<Path>,
        permission: Arc<dyn CommandPermission>,
        completion: mpsc::UnboundedSender<CompletionEvent>,
    ) -> Result<Self, TaskError> {
        let output_guard = platform::prepare_output_root(output_root.as_ref())?;
        let output_root = output_root.as_ref().canonicalize()?;
        let saved = load_summaries(&output_root)?;
        Ok(Self {
            output_filter: None,
            output_safe_prefix: None,
            output_may_continue: None,
            output_key_boundaries: None,
            output_root: output_root.clone(),
            _output_guard: Arc::new(output_guard),
            permission,
            completion,
            shared: Arc::new(Shared {
                tasks: RwLock::new(saved),
                history_root: output_root,
            }),
            #[cfg(target_os = "linux")]
            linux_supervisor: None,
            #[cfg(test)]
            settlement_errors: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        })
    }

    /// Apply the host's private-data detector before a line reaches storage or subscribers.
    pub fn with_output_filter(mut self, sensitive: fn(&str) -> bool) -> Self {
        self.output_filter = Some(sensitive);
        self.output_safe_prefix = None;
        self.output_may_continue = None;
        self.output_key_boundaries = None;
        self
    }

    /// Release only prefixes that the host can prove cannot become sensitive.
    /// Callers must keep all callbacks in step with `sensitive`, including
    /// credentials split across reads or lines and private-key block bodies.
    /// Without these callbacks, the conservative filter holds complete lines.
    pub fn with_streaming_output_filter(
        mut self,
        sensitive: fn(&str) -> bool,
        safe_prefix: fn(&[u8]) -> usize,
        may_continue: fn(&str) -> bool,
        key_boundaries: fn(&str) -> (bool, bool),
    ) -> Self {
        self.output_filter = Some(sensitive);
        self.output_safe_prefix = Some(safe_prefix);
        self.output_may_continue = Some(may_continue);
        self.output_key_boundaries = Some(key_boundaries);
        self
    }

    /// Use a dedicated helper that runs `run_linux_supervisor` for described commands.
    #[cfg(target_os = "linux")]
    pub fn with_linux_supervisor(
        mut self,
        executable: impl AsRef<Path>,
        prefix: Vec<std::ffi::OsString>,
    ) -> io::Result<Self> {
        let executable = executable.as_ref().canonicalize()?;
        if !executable.is_file() {
            return Err(io::Error::other("Task supervisor is unavailable"));
        }
        self.linux_supervisor = Some(Arc::new(platform::SupervisorConfig { executable, prefix }));
        Ok(self)
    }

    pub async fn launch(&self, request: LaunchRequest) -> Result<LaunchedTask, TaskError> {
        #[cfg(target_os = "linux")]
        if self.linux_supervisor.is_some() {
            let mut command = TaskCommand::new("/usr/bin/sh");
            command.arg("-c").arg(&request.script);
            return self.launch_command(request, command).await;
        }
        self.launch_with_result(request, platform::shell_command)
            .await
    }

    /// Launch an explicitly described command under the task's project permission.
    pub async fn launch_command(
        &self,
        request: LaunchRequest,
        command: TaskCommand,
    ) -> Result<LaunchedTask, TaskError> {
        self.launch_command_with(request, |_| command).await
    }

    /// Build the command only after the project and command have been authorized.
    pub async fn launch_command_with(
        &self,
        request: LaunchRequest,
        command: impl FnOnce(&LaunchRequest) -> TaskCommand,
    ) -> Result<LaunchedTask, TaskError> {
        #[cfg(target_os = "linux")]
        if let Some(supervisor) = self.linux_supervisor.clone() {
            return self
                .launch_prepared(request, |request| {
                    Ok(PreparedCommand::Supervised(command(request), supervisor))
                })
                .await;
        }
        self.launch_with(request, |request| command(request).into_command())
            .await
    }

    /// Construct the host sandbox after canonicalizing and authorizing the request.
    pub async fn launch_with(
        &self,
        request: LaunchRequest,
        command: impl FnOnce(&LaunchRequest) -> LaunchCommand,
    ) -> Result<LaunchedTask, TaskError> {
        self.launch_with_result(request, |request| Ok(command(request)))
            .await
    }

    async fn launch_with_result(
        &self,
        request: LaunchRequest,
        command: impl FnOnce(&LaunchRequest) -> io::Result<LaunchCommand>,
    ) -> Result<LaunchedTask, TaskError> {
        self.launch_prepared(request, |request| {
            command(request).map(PreparedCommand::Platform)
        })
        .await
    }

    async fn launch_prepared(
        &self,
        mut request: LaunchRequest,
        command: impl FnOnce(&LaunchRequest) -> io::Result<PreparedCommand>,
    ) -> Result<LaunchedTask, TaskError> {
        if request.chat_id.trim().is_empty() || request.script.trim().is_empty() {
            return Err(TaskError::Invalid(
                "A chat ID and non-empty command are required.".into(),
            ));
        }
        request.project_dir = request.project_dir.canonicalize()?;
        if !request.project_dir.is_dir() {
            return Err(TaskError::Invalid(
                "The command working folder is not a directory.".into(),
            ));
        }
        self.permission
            .authorize(&request)
            .map_err(|error| TaskError::PermissionDenied(error.0))?;

        let task_id = Uuid::new_v4();
        let output_file = self.output_root.join(format!("{task_id}.log"));
        let std_file = platform::create_output(&output_file, &self._output_guard)?;
        let file = File::from_std(std_file);

        let started_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX);
        let summary = TaskSummary {
            chat_id: request.chat_id.clone(),
            task_id,
            project_dir: request.project_dir.clone(),
            script: request.script.clone(),
            output_file: output_file.clone(),
            phase: TaskPhase::Starting,
            status: None,
            warning: None,
            started_at_ms,
            elapsed_ms: 0,
        };
        let prepared = command(&request)?;
        // Record the attempt before launching. After a crash an unfinished record
        // is shown as unknown, never as a confirmed exit or as safe to replay.
        save_summary(&self.output_root, &summary)?;
        let spawned = match prepared {
            PreparedCommand::Platform(command) => platform::spawn(command, &request.project_dir),
            #[cfg(target_os = "linux")]
            PreparedCommand::Supervised(command, supervisor) => {
                platform::spawn_supervised(command, &request.project_dir, task_id, &supervisor)
                    .await
            }
        };
        let (mut child, process) = match spawned {
            Ok(spawned) => spawned,
            Err(error) => {
                let _ = fs::remove_file(history_path(&self.output_root, task_id));
                return Err(error.into());
            }
        };
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        let (output_tx, output_rx) = broadcast::channel(128);
        let (stop_tx, stop_rx) = mpsc::unbounded_channel();
        self.shared.tasks.write().await.insert(
            task_id,
            StoredTask {
                summary,
                output: output_tx.clone(),
                stop: Some(stop_tx),
            },
        );

        let monitor = Monitor {
            output_filter: self.output_filter,
            output_safe_prefix: self.output_safe_prefix,
            output_may_continue: self.output_may_continue,
            output_key_boundaries: self.output_key_boundaries,
            shared: self.shared.clone(),
            completion: self.completion.clone(),
            task_id,
            chat_id: request.chat_id,
            output_file: output_file.clone(),
            process,
            child,
            file,
            output_tx,
            stop_rx,
            #[cfg(test)]
            settlement_errors: self.settlement_errors.clone(),
        };
        tokio::spawn(monitor.run(stdout, stderr));
        Ok(LaunchedTask {
            task_id,
            output_file,
            output: output_rx,
        })
    }

    pub async fn list(&self, chat_id: &str) -> Vec<TaskSummary> {
        let now_ms: u64 = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .try_into()
            .unwrap_or(u64::MAX);
        let mut tasks = self
            .shared
            .tasks
            .read()
            .await
            .values()
            .filter(|task| task.summary.chat_id == chat_id)
            .map(|task| {
                let mut summary = task.summary.clone();
                if summary.phase.active() {
                    summary.elapsed_ms = now_ms.saturating_sub(summary.started_at_ms);
                }
                summary
            })
            .collect::<Vec<_>>();
        tasks.sort_by_key(|task| task.started_at_ms);
        tasks
    }

    pub async fn follow(
        &self,
        chat_id: &str,
        task_id: Uuid,
    ) -> Result<broadcast::Receiver<OutputChunk>, TaskError> {
        let tasks = self.shared.tasks.read().await;
        let task = tasks.get(&task_id).ok_or(TaskError::NotFound)?;
        if task.summary.chat_id != chat_id {
            return Err(TaskError::WrongChat);
        }
        Ok(task.output.subscribe())
    }

    pub async fn stop(&self, chat_id: &str, task_id: Uuid) -> Result<(), TaskError> {
        let stop = {
            let tasks = self.shared.tasks.read().await;
            let task = tasks.get(&task_id).ok_or(TaskError::NotFound)?;
            if task.summary.chat_id != chat_id {
                return Err(TaskError::WrongChat);
            }
            if !task.summary.phase.active() {
                return Err(TaskError::NotRunning);
            }
            task.stop.clone().ok_or(TaskError::NotRunning)?
        };
        let (complete, done) = oneshot::channel();
        stop.send(StopRequest { complete })
            .map_err(|_| TaskError::NotRunning)?;
        let stopped = tokio::time::timeout(Duration::from_secs(5), done)
            .await
            .map_err(|_| TaskError::StopFailed)?
            .map_err(|_| TaskError::StopFailed)?;
        if stopped {
            Ok(())
        } else {
            Err(TaskError::StopFailed)
        }
    }
}

enum PipeEvent {
    Observed,
    Bytes(OutputStream, Vec<u8>),
    Closed,
}

const OUTPUT_WARNING: &str = "Tiller could not save all task output. The output file may be incomplete.";

async fn read_pipe(
    mut pipe: impl AsyncRead + Unpin,
    stream: OutputStream,
    tx: mpsc::Sender<PipeEvent>,
    filter: Option<fn(&str) -> bool>,
    safe_prefix: Option<fn(&[u8]) -> usize>,
    may_continue: Option<fn(&str) -> bool>,
    key_boundaries: Option<fn(&str) -> (bool, bool)>,
) {
    let mut line = Vec::new();
    let mut discard = false;
    let mut pem = false;
    let mut buffer = vec![0; 8192];
    let mut observed = false;
    loop {
        match pipe.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(read) if filter.is_some() => {
                if !observed {
                    observed = true;
                    if tx.send(PipeEvent::Observed).await.is_err() { return; }
                }
                let detect = filter.unwrap();
                let mut safe = Vec::new();
                for &b in &buffer[..read] {
                    if b == b'\n' && !discard && !pem
                        && let Some(prefix) = safe_prefix {
                        let count = prefix(&line).min(line.len());
                        safe.extend(line.drain(..count));
                    }
                    if line.len() >= 65536 {
                        discard = true;
                        line.clear();
                    }
                    if !discard {
                        line.push(b);
                    }
                    if b == b'\n' {
                        let text = String::from_utf8_lossy(&line);
                        if !discard && !pem && may_continue.is_some_and(|check| check(&text)) {
                            continue;
                        }
                        let (begin, end) = key_boundaries.map_or_else(
                            || (text.contains("-----BEGIN") && text.contains("PRIVATE KEY-----"),
                                text.contains("-----END") && text.contains("PRIVATE KEY-----")),
                            |check| check(&text),
                        );
                        if discard || pem || begin || detect(&text) {
                            safe.extend_from_slice(b"[redacted]\n")
                        } else {
                            safe.extend_from_slice(&line)
                        }
                        pem = (pem || begin) && !end;
                        line.clear();
                        discard = false;
                    }
                }
                if !discard && !pem && let Some(prefix) = safe_prefix {
                    let count = prefix(&line).min(line.len());
                    safe.extend(line.drain(..count));
                }
                if !safe.is_empty() && tx.send(PipeEvent::Bytes(stream, safe)).await.is_err() {
                    return;
                }
            }
            Ok(read) => {
                if tx
                    .send(PipeEvent::Bytes(stream, buffer[..read].to_vec()))
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }
    }
    if !line.is_empty() || discard {
        if discard || pem || filter.is_some_and(|f| f(&String::from_utf8_lossy(&line))) {
            line = b"[redacted]".to_vec();
        }
        let _ = tx.send(PipeEvent::Bytes(stream, line)).await;
    }
    let _ = tx.send(PipeEvent::Closed).await;
}

struct Monitor {
    output_filter: Option<fn(&str) -> bool>,
    output_safe_prefix: Option<fn(&[u8]) -> usize>,
    output_may_continue: Option<fn(&str) -> bool>,
    output_key_boundaries: Option<fn(&str) -> (bool, bool)>,
    shared: Arc<Shared>,
    completion: mpsc::UnboundedSender<CompletionEvent>,
    task_id: Uuid,
    chat_id: String,
    output_file: PathBuf,
    process: platform::ProcessIdentity,
    child: tokio::process::Child,
    file: File,
    output_tx: broadcast::Sender<OutputChunk>,
    stop_rx: mpsc::UnboundedReceiver<StopRequest>,
    #[cfg(test)]
    settlement_errors: Arc<std::sync::atomic::AtomicUsize>,
}

impl Monitor {
    async fn run(
        mut self,
        stdout: impl AsyncRead + Unpin + Send + 'static,
        stderr: impl AsyncRead + Unpin + Send + 'static,
    ) {
        let (pipe_tx, mut pipe_rx) = mpsc::channel(32);
        tokio::spawn(read_pipe(
            stdout,
            OutputStream::Stdout,
            pipe_tx.clone(),
            self.output_filter,
            self.output_safe_prefix,
            self.output_may_continue,
            self.output_key_boundaries,
        ));
        tokio::spawn(read_pipe(
            stderr,
            OutputStream::Stderr,
            pipe_tx,
            self.output_filter,
            self.output_safe_prefix,
            self.output_may_continue,
            self.output_key_boundaries,
        ));
        let started = Instant::now();
        let mut produced_output = false;
        let mut stopped = false;
        let mut closed = 0;
        let mut exit: Option<ExitStatus> = None;
        let mut acknowledgements = Vec::<oneshot::Sender<bool>>::new();
        let mut wait_retry = tokio::time::Instant::now();
        let mut settlement_warning = false;
        let mut output_failed = false;

        loop {
            if exit.is_some() && closed == 2 {
                match self.settled() {
                    Ok(true) => {
                        if settlement_warning {
                            set_warning(&self.shared, self.task_id, output_failed.then_some(OUTPUT_WARNING)).await;
                        }
                        break;
                    }
                    Ok(false) if settlement_warning => {
                        settlement_warning = false;
                        set_warning(&self.shared, self.task_id, output_failed.then_some(OUTPUT_WARNING)).await;
                    }
                    Ok(false) => (),
                    Err(_) if !settlement_warning => {
                        settlement_warning = true;
                        set_warning(&self.shared, self.task_id, Some("Tiller cannot confirm that the task has stopped. It will keep checking.")).await;
                    }
                    Err(_) => (),
                }
            }
            let wait_retry_due = tokio::time::Instant::now() >= wait_retry;
            tokio::select! {
                // Keep the group leader unreaped while descendants hold the
                // pipes. Its PID still identifies the group for cancellation.
                status = self.child.wait(), if closed == 2 && exit.is_none() && wait_retry_due => {
                    match status {
                        Ok(status) => {
                            exit = Some(status);
                            set_warning(&self.shared, self.task_id, output_failed.then_some(OUTPUT_WARNING)).await;
                        }
                        Err(_) => {
                            set_warning(&self.shared, self.task_id, Some("Tiller cannot confirm the task's exit. It will keep checking.")).await;
                            wait_retry = tokio::time::Instant::now() + Duration::from_secs(1);
                        }
                    }
                }
                event = pipe_rx.recv(), if closed < 2 => {
                    match event {
                        Some(PipeEvent::Observed) => {
                            produced_output = true;
                            let mut tasks = self.shared.tasks.write().await;
                            if let Some(task) = tasks.get_mut(&self.task_id) {
                                task.summary.phase = TaskPhase::Running;
                            }
                        }
                        Some(PipeEvent::Bytes(stream, bytes)) => {
                            if !bytes.is_empty() {
                                produced_output = true;
                                if !output_failed {
                                    let written = self.file.write_all(&bytes).await.is_ok();
                                    if !written || self.file.flush().await.is_err() {
                                        output_failed = true;
                                        set_warning(&self.shared, self.task_id, Some(OUTPUT_WARNING)).await;
                                    }
                                }
                                {
                                    let mut tasks = self.shared.tasks.write().await;
                                    if let Some(task) = tasks.get_mut(&self.task_id) {
                                        task.summary.phase = TaskPhase::Running;
                                    }
                                }
                                let _ = self.output_tx.send(OutputChunk {
                                    chat_id: self.chat_id.clone(),
                                    task_id: self.task_id,
                                    stream,
                                    bytes,
                                    elapsed_ms: millis(started.elapsed()),
                                });
                            }
                        }
                        Some(PipeEvent::Closed) => closed += 1,
                        None => closed = 2,
                    }
                }
                request = self.stop_rx.recv() => {
                    if let Some(request) = request {
                        acknowledgements.retain(|sender| !sender.is_closed());
                        if stopped {
                            acknowledgements.push(request.complete);
                        } else if platform::stop(&self.process).is_ok() {
                            stopped = true;
                            acknowledgements.push(request.complete);
                        } else {
                            let _ = request.complete.send(false);
                        }
                    }
                }
                _ = tokio::time::sleep_until(wait_retry), if closed == 2 && exit.is_none() && !wait_retry_due => {}
                _ = tokio::time::sleep(if settlement_warning { Duration::from_secs(1) } else { Duration::from_millis(25) }), if exit.is_some() && closed == 2 => {}
            }
        }
        if self.file.flush().await.is_err() {
            output_failed = true;
        }
        let exit = exit.expect("monitor exits only after child wait");
        let elapsed_ms = millis(started.elapsed());
        let status = match platform::exit_status(&mut self.process, exit, stopped).await {
            Ok(status) => status,
            Err(_) => {
                let mut tasks = self.shared.tasks.write().await;
                if let Some(task) = tasks.get_mut(&self.task_id) {
                    task.summary.phase = TaskPhase::Unknown;
                    task.summary.status = None;
                    task.summary.elapsed_ms = elapsed_ms;
                    let unknown = "Tiller cannot confirm whether this task and its child processes stopped.";
                    task.summary.warning = Some(if output_failed {
                        format!("{unknown} {OUTPUT_WARNING}")
                    } else {
                        unknown.into()
                    });
                    task.stop = None;
                    if let Err(error) = save_summary(&self.shared.history_root, &task.summary) {
                        eprintln!("Could not save background task outcome: {error}");
                    }
                }
                drop(tasks);
                for acknowledgement in acknowledgements {
                    let _ = acknowledgement.send(false);
                }
                return;
            }
        };
        let stop_confirmed = status.stopped;
        let mut completion_warning = output_failed.then(|| OUTPUT_WARNING.to_owned());
        {
            let mut tasks = self.shared.tasks.write().await;
            if let Some(task) = tasks.get_mut(&self.task_id) {
                task.summary.phase = if produced_output {
                    TaskPhase::Exited
                } else {
                    TaskPhase::ExitedSilent
                };
                task.summary.status = Some(status.clone());
                task.summary.elapsed_ms = elapsed_ms;
                task.stop = None;
                task.summary.warning.clone_from(&completion_warning);
                if let Err(error) = save_summary(&self.shared.history_root, &task.summary) {
                    let warning = "Tiller could not save this task's outcome for reopening.";
                    completion_warning = Some(match completion_warning {
                        Some(existing) => format!("{existing} {warning}"),
                        None => warning.into(),
                    });
                    task.summary.warning.clone_from(&completion_warning);
                    eprintln!("Could not save background task outcome: {error}");
                }
            }
        }
        let _ = self.completion.send(CompletionEvent {
            chat_id: self.chat_id,
            task_id: self.task_id,
            status,
            elapsed_ms,
            output_file: self.output_file,
            warning: completion_warning,
        });
        for acknowledgement in acknowledgements {
            let _ = acknowledgement.send(stop_confirmed);
        }
    }

    fn settled(&self) -> io::Result<bool> {
        #[cfg(test)]
        if self
            .settlement_errors
            .fetch_update(
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
                |count| count.checked_sub(1),
            )
            .is_ok()
        {
            return Err(io::Error::other("Injected settlement query failure"));
        }
        platform::settled(&self.process)
    }
}

async fn set_warning(shared: &Shared, task_id: Uuid, warning: Option<&str>) {
    let mut tasks = shared.tasks.write().await;
    if let Some(task) = tasks.get_mut(&task_id) {
        task.summary.warning = warning.map(str::to_owned);
    }
}

#[cfg(all(test, unix))]
mod settlement_tests {
    use super::*;
    use std::sync::atomic::Ordering;

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn output_write_failure_is_reported_with_completion() {
        let project = tempfile::tempdir().unwrap();
        let history = tempfile::tempdir().unwrap();
        let task_id = Uuid::new_v4();
        let output_file = history.path().join(format!("{task_id}.log"));
        let (output_tx, _) = broadcast::channel(8);
        let (stop_tx, stop_rx) = mpsc::unbounded_channel();
        let summary = TaskSummary {
            chat_id: "chat".into(), task_id, project_dir: project.path().into(),
            script: "printf output".into(), output_file: output_file.clone(),
            phase: TaskPhase::Starting, status: None, warning: None,
            started_at_ms: 0, elapsed_ms: 0,
        };
        let shared = Arc::new(Shared {
            tasks: RwLock::new(HashMap::from([(task_id, StoredTask {
                summary, output: output_tx.clone(), stop: Some(stop_tx),
            })])),
            history_root: history.path().into(),
        });
        let mut command = tokio::process::Command::new("/bin/sh");
        command.args(["-c", "printf output"]);
        let (mut child, process) = platform::spawn(command, project.path()).unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let full = fs::OpenOptions::new().write(true).open("/dev/full").unwrap();
        let (completion, mut events) = mpsc::unbounded_channel();
        tokio::spawn(Monitor {
            output_filter: None, output_safe_prefix: None, output_may_continue: None,
            output_key_boundaries: None, shared: shared.clone(), completion, task_id,
            chat_id: "chat".into(), output_file, process, child,
            file: File::from_std(full), output_tx, stop_rx,
            settlement_errors: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        }.run(stdout, stderr));
        let event = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await.unwrap().unwrap();
        assert!(event.status.success);
        let json = serde_json::to_value(event).unwrap();
        assert!(json["warning"].as_str().is_some_and(|w| w.contains("output")));
        assert!(shared.tasks.read().await[&task_id].summary.warning.as_deref()
            .is_some_and(|w| w.contains("output")));
    }

    #[tokio::test]
    async fn failed_settlement_query_warns_before_real_completion() {
        let project = tempfile::tempdir().unwrap();
        let output = tempfile::tempdir().unwrap();
        let (tx, mut events) = mpsc::unbounded_channel();
        let manager =
            TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), tx).unwrap();
        manager.settlement_errors.store(1, Ordering::SeqCst);
        let task = manager
            .launch(LaunchRequest {
                chat_id: "chat".into(),
                project_dir: project.path().into(),
                script: "printf finished".into(),
            })
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if manager.list("chat").await[0].warning.is_some() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("missing settlement warning");
        assert!(
            events.try_recv().is_err(),
            "unconfirmed task emitted completion"
        );
        let event = tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(event.task_id, task.task_id);
        assert!(event.status.success);
        assert!(manager.list("chat").await[0].warning.is_none());
    }
}

fn millis(duration: Duration) -> u64 {
    duration.as_millis().try_into().unwrap_or(u64::MAX)
}

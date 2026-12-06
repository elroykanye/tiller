//! Permission-gated background commands owned by chats.
//!
//! The host supplies the same command permission decision it uses for foreground tools. Each
//! accepted command gets its own Unix process group, so stopping the task also stops descendants.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fmt, fs, io,
    os::unix::{fs::OpenOptionsExt, process::ExitStatusExt},
    path::{Path, PathBuf},
    process::{ExitStatus, Stdio},
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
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
    complete: oneshot::Sender<()>,
}

struct StoredTask {
    summary: TaskSummary,
    output: broadcast::Sender<OutputChunk>,
    stop: Option<mpsc::UnboundedSender<StopRequest>>,
}

struct Shared {
    tasks: RwLock<HashMap<Uuid, StoredTask>>,
}

#[derive(Clone)]
pub struct TaskManager {
    output_filter: Option<fn(&str) -> bool>,
    output_root: PathBuf,
    permission: Arc<dyn CommandPermission>,
    completion: mpsc::UnboundedSender<CompletionEvent>,
    shared: Arc<Shared>,
}

impl TaskManager {
    pub fn open(
        output_root: impl AsRef<Path>,
        permission: Arc<dyn CommandPermission>,
        completion: mpsc::UnboundedSender<CompletionEvent>,
    ) -> Result<Self, TaskError> {
        fs::create_dir_all(output_root.as_ref())?;
        fs::set_permissions(
            output_root.as_ref(),
            <fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o700),
        )?;
        Ok(Self {
            output_filter: None,
            output_root: output_root.as_ref().canonicalize()?,
            permission,
            completion,
            shared: Arc::new(Shared {
                tasks: RwLock::new(HashMap::new()),
            }),
        })
    }

    /// Apply the host's private-data detector before a line reaches storage or subscribers.
    pub fn with_output_filter(mut self, sensitive: fn(&str) -> bool) -> Self {
        self.output_filter = Some(sensitive);
        self
    }

    pub async fn launch(&self, request: LaunchRequest) -> Result<LaunchedTask, TaskError> {
        self.launch_with(request, |r| {
            let mut cmd = Command::new("/usr/bin/sh");
            cmd.arg("-c").arg(&r.script);
            cmd
        })
        .await
    }

    /// Construct the host sandbox after canonicalizing and authorizing the request.
    pub async fn launch_with(
        &self,
        mut request: LaunchRequest,
        command: impl FnOnce(&LaunchRequest) -> Command,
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
        let std_file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&output_file)?;
        let file = File::from_std(std_file);

        let mut command = command(&request);
        command
            .current_dir(&request.project_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .process_group(0);
        let mut child = command.spawn()?;
        let process_group = child.id().ok_or_else(|| {
            TaskError::Invalid("The command exited before its process ID was read.".into())
        })? as i32;
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        let (output_tx, output_rx) = broadcast::channel(128);
        let (stop_tx, stop_rx) = mpsc::unbounded_channel();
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
            started_at_ms,
            elapsed_ms: 0,
        };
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
            shared: self.shared.clone(),
            completion: self.completion.clone(),
            task_id,
            chat_id: request.chat_id,
            output_file: output_file.clone(),
            process_group,
            child,
            file,
            output_tx,
            stop_rx,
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
        tokio::time::timeout(Duration::from_secs(5), done)
            .await
            .map_err(|_| TaskError::StopFailed)?
            .map_err(|_| TaskError::StopFailed)
    }
}

enum PipeEvent {
    Bytes(OutputStream, Vec<u8>),
    Closed,
}

async fn read_pipe(
    mut pipe: impl AsyncRead + Unpin,
    stream: OutputStream,
    tx: mpsc::Sender<PipeEvent>,
    filter: Option<fn(&str) -> bool>,
) {
    let mut line = Vec::new();
    let mut discard = false;
    let mut pem = false;
    let mut buffer = vec![0; 8192];
    loop {
        match pipe.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(read) if filter.is_some() => {
                let detect = filter.unwrap();
                let mut safe = Vec::new();
                for &b in &buffer[..read] {
                    if line.len() >= 65536 {
                        discard = true;
                        line.clear();
                    }
                    if !discard {
                        line.push(b);
                    }
                    if b == b'\n' {
                        let text = String::from_utf8_lossy(&line);
                        let begin =
                            text.contains("-----BEGIN") && text.contains("PRIVATE KEY-----");
                        let end = text.contains("-----END") && text.contains("PRIVATE KEY-----");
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
    shared: Arc<Shared>,
    completion: mpsc::UnboundedSender<CompletionEvent>,
    task_id: Uuid,
    chat_id: String,
    output_file: PathBuf,
    process_group: i32,
    child: tokio::process::Child,
    file: File,
    output_tx: broadcast::Sender<OutputChunk>,
    stop_rx: mpsc::UnboundedReceiver<StopRequest>,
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
        ));
        tokio::spawn(read_pipe(
            stderr,
            OutputStream::Stderr,
            pipe_tx,
            self.output_filter,
        ));
        let started = Instant::now();
        let mut produced_output = false;
        let mut stopped = false;
        let mut closed = 0;
        let mut exit: Option<ExitStatus> = None;
        let mut acknowledgements = Vec::new();

        while exit.is_none() || closed < 2 {
            tokio::select! {
                // Keep the group leader unreaped while descendants hold the
                // pipes. Its PID still identifies the group for cancellation.
                status = self.child.wait(), if closed == 2 => {
                    exit = Some(match status {
                        Ok(status) => status,
                        Err(_) => synthetic_failure(),
                    });
                }
                event = pipe_rx.recv(), if closed < 2 => {
                    match event {
                        Some(PipeEvent::Bytes(stream, bytes)) => {
                            if !bytes.is_empty() {
                                produced_output = true;
                                let _ = self.file.write_all(&bytes).await;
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
                        acknowledgements.push(request.complete);
                        if !stopped {
                            stopped = true;
                            kill_group(self.process_group);
                        }
                    }
                }
            }
        }
        let _ = self.file.flush().await;
        let exit = exit.expect("monitor exits only after child wait");
        let elapsed_ms = millis(started.elapsed());
        let status = TaskExitStatus {
            success: !stopped && exit.success(),
            code: exit.code(),
            signal: exit.signal(),
            stopped,
        };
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
            }
        }
        let _ = self.completion.send(CompletionEvent {
            chat_id: self.chat_id,
            task_id: self.task_id,
            status,
            elapsed_ms,
            output_file: self.output_file,
        });
        for acknowledgement in acknowledgements {
            let _ = acknowledgement.send(());
        }
    }
}

fn millis(duration: Duration) -> u64 {
    duration.as_millis().try_into().unwrap_or(u64::MAX)
}

fn kill_group(process_group: i32) {
    // The process is the leader of this group. A negative PID targets every member, including
    // grandchildren that inherited the group.
    unsafe {
        libc::kill(-process_group, libc::SIGKILL);
    }
}

fn synthetic_failure() -> ExitStatus {
    ExitStatus::from_raw(127 << 8)
}

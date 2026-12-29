use super::{Engine, PiInventory, TurnError, pi_runtime_controls::PiInventoryLease};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::{OsStr, OsString},
    fs,
    io::{self, Seek, SeekFrom, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{BufReader, Lines},
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command},
    sync::oneshot,
    task::AbortHandle,
};

pub(super) const WORKFLOW_FILE: &str = "TILLER_CHAT_WORKFLOW_FILE";
const MAX_IDLE: usize = 6;
const MAX_WATCHED_PATHS: usize = 2048;

/// Owns the lifetime of an RPC subprocess independently of any one model turn.
/// Checkout transfers the pipes back to the active turn. Dropping either owner
/// closes the same subprocess without leaving an unattended session writer.
pub(super) struct PiWorker {
    pub child: Child,
    pub input: ChildStdin,
    pub output: Lines<BufReader<ChildStdout>>,
    pub diagnostics: Lines<BufReader<ChildStderr>>,
    pub inventory: Option<PiInventory>,
    pub loaded_sources: LoadedSources,
    pub binding: Option<tempfile::NamedTempFile>,
    /// Mail stays fenced while a checked-out managed worker runs a chat turn.
    pub mail_fence: Option<PathBuf>,
}

impl PiWorker {
    pub fn set_workflow(&mut self, workflow: Option<&Path>) -> io::Result<()> {
        if let Some(file) = &mut self.binding {
            let target = file.as_file_mut();
            target.set_len(0)?;
            target.seek(SeekFrom::Start(0))?;
            if let Some(workflow) = workflow {
                let socket = workflow
                    .to_str()
                    .ok_or_else(|| io::Error::other("Invalid chat workflow path."))?;
                target.write_all(socket.as_bytes())?;
                target.flush()?;
            }
        }
        Ok(())
    }
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct WorkerKey {
    program: OsString,
    args: Vec<OsString>,
    env: BTreeMap<OsString, Option<OsString>>,
    dir: PathBuf,
}

impl WorkerKey {
    pub fn for_command(command: &Command, dir: &Path) -> Self {
        let command = command.as_std();
        Self {
            program: command.get_program().to_owned(),
            args: command.get_args().map(OsStr::to_owned).collect(),
            env: command
                .get_envs()
                .map(|(key, value)| (key.to_owned(), value.map(OsStr::to_owned)))
                .collect(),
            dir: dir.to_owned(),
        }
    }
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    device: u64,
    inode: u64,
    size: u64,
    changed: i64,
    changed_nsec: i64,
    modified: i64,
    modified_nsec: i64,
    mode: u32,
}

impl FileStamp {
    fn read(path: &Path) -> Option<Self> {
        let metadata = fs::metadata(path).ok()?;
        Some(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            size: metadata.len(),
            changed: metadata.ctime(),
            changed_nsec: metadata.ctime_nsec(),
            modified: metadata.mtime(),
            modified_nsec: metadata.mtime_nsec(),
            mode: metadata.mode(),
        })
    }
}

pub(super) type LoadedSources = BTreeMap<PathBuf, Option<String>>;

pub(super) fn loaded_sources_are_current(sources: &LoadedSources) -> bool {
    sources.iter().all(|(path, stamp)| {
        let current = FileStamp::read(path).map(|metadata| {
            let changed =
                i128::from(metadata.changed) * 1_000_000_000 + i128::from(metadata.changed_nsec);
            format!("{}:{}:{changed}", metadata.device, metadata.inode)
        });
        current.as_ref() == stamp.as_ref()
    })
}

/// Reuse is abandoned if discovery inputs changed or the watch budget was
/// exceeded. Read metadata only; resource text is still loaded by Pi.
#[derive(PartialEq, Eq)]
pub(super) struct WorkerSources(BTreeMap<PathBuf, Option<FileStamp>>);

impl WorkerSources {
    pub fn capture(dir: &Path, inventory: Option<&PiInventory>) -> Option<Self> {
        let mut sources = BTreeMap::new();
        let mut add = |path: PathBuf| {
            let stamp = FileStamp::read(&path);
            sources.insert(path, stamp);
            (sources.len() < MAX_WATCHED_PATHS).then_some(())
        };
        for ancestor in dir.ancestors().take(128) {
            for name in [
                "AGENTS.override.md",
                "AGENTS.md",
                "AGENTS.MD",
                "CLAUDE.md",
                "CLAUDE.MD",
                ".git",
            ] {
                add(ancestor.join(name))?;
            }
        }
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let mut roots = vec![dir.join(".pi"), dir.join(".claude")];
        roots.extend(
            dir.ancestors()
                .take(128)
                .map(|parent| parent.join(".agents")),
        );
        if let Some(home) = &home {
            roots.extend([
                home.join(".agents"),
                home.join(".claude"),
                home.join(".pi/agent"),
            ]);
        }
        for root in roots {
            for name in [
                "settings.json",
                "mcp.json",
                "models.json",
                "auth.json",
                "trust.json",
                "project-trust.json",
                "AGENTS.md",
                "AGENTS.MD",
                "AGENTS.override.md",
                "CLAUDE.md",
                "CLAUDE.MD",
                "SYSTEM.md",
                "APPEND_SYSTEM.md",
                "npm",
                "git",
            ] {
                add(root.join(name))?;
            }
            let mut discovery: Vec<_> = ["skills", "extensions", "prompts", "themes"]
                .map(|name| root.join(name))
                .into();
            while let Some(path) = discovery.pop() {
                add(path.clone())?;
                match fs::symlink_metadata(&path) {
                    Ok(metadata) if metadata.is_dir() => {
                        for entry in fs::read_dir(&path).ok()? {
                            discovery.push(entry.ok()?.path());
                            if discovery.len() >= MAX_WATCHED_PATHS {
                                return None;
                            }
                        }
                    }
                    Ok(_) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(_) => return None,
                }
            }
        }
        for resource in inventory
            .into_iter()
            .flat_map(|snapshot| &snapshot.resources)
        {
            let Some(value) = resource.path.as_deref() else {
                continue;
            };
            let path = Path::new(value);
            if !path.is_absolute() {
                continue;
            }
            add(path.to_owned())?;
        }
        Some(Self(sources))
    }
}

type ClaimedWorker = (PiWorker, Option<PiInventoryLease>);
enum ClaimResult {
    Worker(ClaimedWorker),
    Retired,
}

struct Parked {
    key: WorkerKey,
    sources: WorkerSources,
    claim: Option<oneshot::Sender<oneshot::Sender<ClaimResult>>>,
    task: AbortHandle,
    released: Arc<AtomicBool>,
}

impl Parked {
    /// Take the process back from its idle task. `None` means it already ended or did not answer.
    async fn claim(mut self) -> Option<(WorkerKey, WorkerSources, ClaimedWorker)> {
        let (return_worker, worker) = oneshot::channel();
        self.claim.take()?.send(return_worker).ok()?;
        let ClaimResult::Worker(worker) = worker.await.ok()? else {
            return None;
        };
        let key = self.key.clone();
        let sources = std::mem::replace(&mut self.sources, WorkerSources(BTreeMap::new()));
        Some((key, sources, worker))
    }
}

async fn stop(mut worker: PiWorker) {
    let _ = tokio::time::timeout(Duration::from_secs(2), worker.child.kill()).await;
}

impl Drop for Parked {
    fn drop(&mut self) {
        if self.claim.is_some() {
            // Closing the claim channel asks the idle task to retire. The
            // task owns the process and may need to drain managed mail first.
            self.claim.take();
        }
    }
}

// The mail extension acknowledges only after it has fenced new admission and
// finished any admitted turn. A missing acknowledgement leaves the process
// alive; it is not evidence that the worker is safe to kill.
async fn fence_managed(worker: &mut PiWorker, directory: &Path) -> Option<PathBuf> {
    let Some(pid) = worker.child.id() else {
        return None;
    };
    let mut request = None;
    let mut stdout_open = true;
    let mut stderr_open = true;
    let mut can_wait = true;
    loop {
        if request.is_none() {
            let owner = fs::read(directory.join("owner.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
            if let Some(owner) = owner
                && owner["pid"].as_u64() == Some(u64::from(pid))
                && let Some(epoch) = owner["epoch"].as_str()
                && uuid::Uuid::parse_str(epoch).is_ok()
            {
                let marker = directory.join(format!("mail-retire-{epoch}"));
                let ack = directory.join(format!("mail-retired-{epoch}"));
                let _ = fs::remove_file(&ack);
                let nonce = uuid::Uuid::new_v4().to_string();
                let body = serde_json::json!({"version":1,"epoch":epoch,"pid":pid,"request":nonce});
                if fs::write(&marker, body.to_string()).is_ok() {
                    request = Some((epoch.to_owned(), marker, ack, nonce));
                }
            }
        }
        if let Some((epoch, marker, ack, nonce)) = &request {
            let matches = fs::read(ack)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .is_some_and(|value| {
                    value["epoch"].as_str() == Some(epoch.as_str())
                        && value["request"].as_str() == Some(nonce.as_str())
                        && value["pid"].as_u64() == Some(u64::from(pid))
                });
            if matches {
                return Some(marker.clone());
            }
        }
        tokio::select! {
            status = worker.child.wait(), if can_wait => {
                if status.is_ok() { return None; }
                can_wait = false;
            },
            line = worker.output.next_line(), if stdout_open => {
                if !matches!(line, Ok(Some(_))) { stdout_open = false; }
            },
            line = worker.diagnostics.next_line(), if stderr_open => {
                if !matches!(line, Ok(Some(_))) { stderr_open = false; }
            },
            _ = tokio::time::sleep(Duration::from_millis(250)) => {},
        }
    }
}

async fn finish_managed_retirement(mut worker: PiWorker, directory: &Path) -> bool {
    if worker.mail_fence.is_none() {
        let _ = fence_managed(&mut worker, directory).await;
    }
    if worker.child.kill().await.is_err() && worker.child.wait().await.is_err() {
        // Keep ownership if the OS cannot confirm exit.
        std::future::pending::<()>().await;
    }
    true
}

#[derive(Default)]
pub(super) struct WorkerPool {
    generation: u64,
    next_turn: u64,
    active: HashSet<String>,
    parked: HashMap<String, Parked>,
    retiring: HashMap<String, Vec<Arc<AtomicBool>>>,
}

impl WorkerPool {
    fn retire(&mut self, transcript: String, entry: Parked) {
        self.retiring
            .entry(transcript)
            .or_default()
            .push(Arc::clone(&entry.released));
        drop(entry);
    }
}

#[derive(Clone, Copy)]
pub(super) struct TurnEpoch {
    pub generation: u64,
    pub number: u64,
}

pub(super) struct SessionLease<'a> {
    engine: &'a Engine,
    pub session: &'a str,
    pub epoch: TurnEpoch,
}

impl Drop for SessionLease<'_> {
    fn drop(&mut self) {
        self.engine
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .active
            .remove(self.session);
    }
}

impl Engine {
    pub async fn handoff_for_supervision(&self, transcript: &str) -> Result<(), TurnError> {
        {
            let mut pool = self
                .pi_workers
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if let Some(entry) = pool.parked.remove(transcript) {
                pool.retire(transcript.to_owned(), entry);
            }
        }
        loop {
            let waiting = {
                let mut pool = self
                    .pi_workers
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                if let Some(entries) = pool.retiring.get_mut(transcript) {
                    entries.retain(|released| !released.load(Ordering::Acquire));
                    !entries.is_empty()
                } else {
                    false
                }
            };
            if !waiting {
                return match self.native_registry().owner(transcript) {
                    Ok(None) => Ok(()),
                    _ => Err(TurnError::NotStarted { message: "This session is still owned by another writer. Try again when it finishes.".into() }),
                };
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }
    fn retire_rejected_worker(
        &self,
        transcript: &str,
        worker: PiWorker,
        directory: Option<PathBuf>,
    ) {
        let Some(directory) = directory else {
            drop(worker);
            return;
        };
        let released = Arc::new(AtomicBool::new(false));
        self.pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .retiring
            .entry(transcript.to_owned())
            .or_default()
            .push(Arc::clone(&released));
        tokio::spawn(async move {
            if finish_managed_retirement(worker, &directory).await {
                released.store(true, Ordering::Release);
            }
        });
    }
    pub(super) fn start_pi_session<'a>(
        &'a self,
        session: &'a str,
    ) -> Result<SessionLease<'a>, &'static str> {
        let mut pool = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if !pool.active.insert(session.to_owned()) {
            return Err("That Pi session already has an active operation.");
        }
        pool.next_turn = pool.next_turn.wrapping_add(1);
        Ok(SessionLease {
            engine: self,
            session,
            epoch: TurnEpoch {
                generation: pool.generation,
                number: pool.next_turn,
            },
        })
    }

    /// Workers are filed by transcript, because the process holds that history's write lock: a chat's run and its
    /// next message have different operation ids but the same history. A worker that cannot be reused is stopped
    /// and waited for, so the process started in its place finds the lock free.
    pub(super) async fn take_parked_pi(
        &self,
        lease: &SessionLease<'_>,
        transcript: &str,
        config: Option<&WorkerKey>,
    ) -> Option<PiWorker> {
        let entry = loop {
            let candidate = {
                let mut pool = self
                    .pi_workers
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                let retiring = if let Some(entries) = pool.retiring.get_mut(transcript) {
                    entries.retain(|released| !released.load(Ordering::Acquire));
                    !entries.is_empty()
                } else {
                    false
                };
                let waiting = retiring
                    || pool.parked.get(transcript).is_some_and(|entry| {
                        entry.task.is_finished() && !entry.released.load(Ordering::Acquire)
                    });
                if waiting {
                    None
                } else {
                    let entry = pool.parked.remove(transcript);
                    if let Some(entry) = &entry {
                        pool.retiring
                            .entry(transcript.to_owned())
                            .or_default()
                            .push(Arc::clone(&entry.released));
                    }
                    Some(entry)
                }
            };
            if let Some(entry) = candidate {
                break entry?;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        };
        let (key, sources, worker) = entry.claim().await?;
        let (mut runtime, cache) = worker;
        if config != Some(&key)
            || runtime
                .child
                .try_wait()
                .map_or(true, |status| status.is_some())
            || !loaded_sources_are_current(&runtime.loaded_sources)
            || WorkerSources::capture(&key.dir, runtime.inventory.as_ref()).as_ref()
                != Some(&sources)
            || self
                .pi_workers
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .generation
                != lease.epoch.generation
        {
            let released = Arc::new(AtomicBool::new(false));
            self.pi_workers
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .retiring
                .entry(transcript.to_owned())
                .or_default()
                .push(Arc::clone(&released));
            let shutdown = tokio::spawn(async move {
                if runtime.child.kill().await.is_err() && runtime.child.wait().await.is_err() {
                    std::future::pending::<()>().await;
                }
                released.store(true, Ordering::Release);
            });
            let _ = shutdown.await;
            return None;
        }
        if let Some(cache) = cache {
            cache.resume();
        }
        Some(runtime)
    }

    pub(super) fn park_pi(
        &self,
        lease: &SessionLease<'_>,
        transcript: &str,
        key: WorkerKey,
        mut worker: PiWorker,
        cache: Option<PiInventoryLease>,
    ) {
        let managed_dir = key
            .env
            .get(OsStr::new("TILLER_NATIVE_SESSION_DIR"))
            .and_then(|value| value.as_ref())
            .map(PathBuf::from);
        if !loaded_sources_are_current(&worker.loaded_sources) || worker.set_workflow(None).is_err()
        {
            self.retire_rejected_worker(transcript, worker, managed_dir);
            return;
        }
        let Some(sources) = WorkerSources::capture(&key.dir, worker.inventory.as_ref()) else {
            self.retire_rejected_worker(transcript, worker, managed_dir);
            return;
        };
        let mut pool = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if pool.generation != lease.epoch.generation {
            drop(pool);
            self.retire_rejected_worker(transcript, worker, managed_dir);
            return;
        }
        let managed = managed_dir.is_some();
        let resume_mail = worker.mail_fence.take();
        let (claim, mut request) = oneshot::channel::<oneshot::Sender<ClaimResult>>();
        let released = Arc::new(AtomicBool::new(false));
        let task_released = Arc::clone(&released);
        let task = tokio::spawn(async move {
            let deadline = tokio::time::sleep(Duration::from_secs(30 * 60));
            tokio::pin!(deadline);
            loop {
                tokio::select! {
                    biased;
                    claim=&mut request=>{
                        if let Ok(receiver)=claim {
                            if let Some(directory) = &managed_dir {
                                let Some(fence) = fence_managed(&mut worker, directory).await else {
                                    task_released.store(true, Ordering::Release);
                                    let _ = receiver.send(ClaimResult::Retired);
                                    break;
                                };
                                worker.mail_fence = Some(fence);
                            }
                            match receiver.send(ClaimResult::Worker((worker,cache))) {
                                Ok(()) => task_released.store(true, Ordering::Release),
                                Err(ClaimResult::Worker((mut worker, _))) => {
                                    if worker.child.kill().await.is_err() && worker.child.wait().await.is_err() {
                                        std::future::pending::<()>().await;
                                    }
                                    task_released.store(true, Ordering::Release);
                                }
                                Err(ClaimResult::Retired) => unreachable!(),
                            }
                        }
                        else {
                            if let Some(directory) = &managed_dir { finish_managed_retirement(worker, directory).await; }
                            else { stop(worker).await; }
                            task_released.store(true, Ordering::Release);
                        }
                        break;
                    }
                    _=&mut deadline=>{
                        if let Some(directory) = &managed_dir {
                            finish_managed_retirement(worker, directory).await;
                        } else { stop(worker).await; }
                        task_released.store(true, Ordering::Release);
                        break;
                    },
                    status=worker.child.wait()=>{
                        if status.is_err() { std::future::pending::<()>().await; }
                        task_released.store(true, Ordering::Release);
                        break;
                    },
                    line=worker.output.next_line()=>{
                        let Ok(Some(line)) = line else {
                            if let Some(directory) = &managed_dir {
                                finish_managed_retirement(worker, directory).await;
                            } else { stop(worker).await; }
                            task_released.store(true, Ordering::Release);
                            break
                        };
                        if !managed && let Ok(event) = serde_json::from_str::<serde_json::Value>(&line)
                            && matches!(event["type"].as_str(), Some("agent_start" | "turn_start" | "message_start"))
                        {
                            // An extension started work outside a Tiller turn. Do not attach
                            // the next turn to a process with an unrelated operation in flight.
                            break;
                        }
                    },
                    line=worker.diagnostics.next_line()=>{
                        let Ok(Some(line))=line else {
                            if let Some(directory) = &managed_dir {
                                finish_managed_retirement(worker, directory).await;
                            } else { stop(worker).await; }
                            task_released.store(true, Ordering::Release);
                            break
                        };
                        if let Some(record)=line.strip_prefix("TILLER_PI_CACHE ") {
                            if let Some(inventory)=&mut worker.inventory { inventory.note_cache_event(record); }
                            if let Some(cache)=&cache { cache.record(record); }
                        }
                    },
                }
            }
        });
        pool.parked.retain(|_, entry| {
            !entry.task.is_finished() || !entry.released.load(Ordering::Acquire)
        });
        if pool.parked.len() >= MAX_IDLE
            && let Some(session) = pool.parked.keys().next().cloned()
        {
            if let Some(entry) = pool.parked.remove(&session) {
                pool.retire(session, entry);
            }
        }
        if let Some(entry) = pool.parked.remove(transcript) {
            pool.retire(transcript.to_owned(), entry);
        }
        let resume_identity = Arc::clone(&released);
        pool.parked.insert(
            transcript.to_owned(),
            Parked {
                key,
                sources,
                claim: Some(claim),
                task: task.abort_handle(),
                released,
            },
        );
        if let Some(fence) = resume_mail {
            let mut expected = fs::read(&fence).ok();
            let workers = Arc::clone(&self.pi_workers);
            let transcript = transcript.to_owned();
            tokio::spawn(async move {
                loop {
                    let retry = {
                        let pool = workers.lock().unwrap_or_else(|error| error.into_inner());
                        let still_owned = pool
                            .parked
                            .get(&transcript)
                            .is_some_and(|entry| Arc::ptr_eq(&entry.released, &resume_identity));
                        if !still_owned {
                            break;
                        }
                        match fs::read(&fence) {
                            Ok(current) => {
                                if expected.as_ref().is_some_and(|bytes| bytes != &current) {
                                    break;
                                }
                                if expected.is_none() {
                                    expected = Some(current);
                                }
                                match fs::remove_file(&fence) {
                                    Ok(()) => false,
                                    Err(error) if error.kind() == io::ErrorKind::NotFound => false,
                                    Err(error) => {
                                        eprintln!(
                                            "Could not resume managed mail; will retry: {}",
                                            error.kind()
                                        );
                                        true
                                    }
                                }
                            }
                            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
                            Err(error) => {
                                eprintln!(
                                    "Could not read managed mail fence; will retry: {}",
                                    error.kind()
                                );
                                true
                            }
                        }
                    };
                    if !retry {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            });
        }
    }

    pub(super) fn stop_idle_pi(&self) {
        let mut pool = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pool.generation = pool.generation.wrapping_add(1);
        let parked = std::mem::take(&mut pool.parked);
        for (transcript, entry) in parked {
            pool.retire(transcript, entry);
        }
    }

    /// Stop this transcript's idle worker and wait until it has let go of the history.
    pub(super) async fn discard_parked_pi(&self, transcript: &str) {
        let entry = {
            let mut pool = self
                .pi_workers
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let entry = pool.parked.remove(transcript);
            if let Some(entry) = &entry {
                pool.retiring
                    .entry(transcript.to_owned())
                    .or_default()
                    .push(Arc::clone(&entry.released));
            }
            entry
        };
        if let Some(entry) = entry
            && let Some((_, _, (worker, _))) = entry.claim().await
        {
            stop(worker).await;
        }
    }

    pub fn parked_pi_workers(&self) -> usize {
        self.pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .parked
            .values()
            .filter(|entry| !entry.task.is_finished())
            .count()
    }

    pub(super) fn new_turn_binding(&self, socket: &Path) -> io::Result<tempfile::NamedTempFile> {
        let mut file = tempfile::Builder::new()
            .prefix("workflow-")
            .tempfile_in(self.assets.join("workflows"))?;
        let socket = socket
            .to_str()
            .ok_or_else(|| io::Error::other("Invalid chat workflow path."))?;
        file.write_all(socket.as_bytes())?;
        file.as_file().flush()?;
        Ok(file)
    }
}

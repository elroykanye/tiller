use super::{Engine, PiInventory, pi_runtime_controls::PiInventoryLease};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::{OsStr, OsString},
    fs,
    io::{self, Seek, SeekFrom, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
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

struct Parked {
    key: WorkerKey,
    sources: WorkerSources,
    claim: Option<oneshot::Sender<oneshot::Sender<ClaimedWorker>>>,
    task: AbortHandle,
}

impl Parked {
    /// Take the process back from its idle task. `None` means it already ended or did not answer.
    async fn claim(mut self) -> Option<(WorkerKey, WorkerSources, ClaimedWorker)> {
        let (return_worker, worker) = oneshot::channel();
        self.claim.take()?.send(return_worker).ok()?;
        let worker = tokio::time::timeout(Duration::from_secs(2), worker)
            .await
            .ok()?
            .ok()?;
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
            self.task.abort();
        }
    }
}

#[derive(Default)]
pub(super) struct WorkerPool {
    generation: u64,
    next_turn: u64,
    active: HashSet<String>,
    parked: HashMap<String, Parked>,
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
        let entry = {
            let mut pool = self
                .pi_workers
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            pool.parked.remove(transcript)?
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
            stop(runtime).await;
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
        if !loaded_sources_are_current(&worker.loaded_sources) || worker.set_workflow(None).is_err()
        {
            return;
        }
        let Some(sources) = WorkerSources::capture(&key.dir, worker.inventory.as_ref()) else {
            return;
        };
        let mut pool = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if pool.generation != lease.epoch.generation {
            return;
        }
        let managed = key
            .env
            .contains_key(OsStr::new("TILLER_NATIVE_SESSION_DIR"));
        let (claim, mut request) = oneshot::channel::<oneshot::Sender<ClaimedWorker>>();
        let task = tokio::spawn(async move {
            let deadline = tokio::time::sleep(Duration::from_secs(30 * 60));
            tokio::pin!(deadline);
            loop {
                tokio::select! {
                    biased;
                    claim=&mut request=>{
                        if let Ok(receiver)=claim {let _=receiver.send((worker,cache));}
                        break;
                    }
                    _=&mut deadline=>break,
                    _=worker.child.wait()=>break,
                    line=worker.output.next_line()=>{
                        let Ok(Some(line)) = line else { break };
                        if !managed && let Ok(event) = serde_json::from_str::<serde_json::Value>(&line)
                            && matches!(event["type"].as_str(), Some("agent_start" | "turn_start" | "message_start"))
                        {
                            // An extension started work outside a Tiller turn. Do not attach
                            // the next turn to a process with an unrelated operation in flight.
                            break;
                        }
                    },
                    line=worker.diagnostics.next_line()=>{
                        let Ok(Some(line))=line else {break};
                        if let Some(record)=line.strip_prefix("TILLER_PI_CACHE ") {
                            if let Some(inventory)=&mut worker.inventory { inventory.note_cache_event(record); }
                            if let Some(cache)=&cache { cache.record(record); }
                        }
                    },
                }
            }
        });
        pool.parked.retain(|_, entry| !entry.task.is_finished());
        if pool.parked.len() >= MAX_IDLE
            && let Some(session) = pool.parked.keys().next().cloned()
        {
            pool.parked.remove(&session);
        }
        pool.parked.insert(
            transcript.to_owned(),
            Parked {
                key,
                sources,
                claim: Some(claim),
                task: task.abort_handle(),
            },
        );
    }

    pub(super) fn stop_idle_pi(&self) {
        let mut pool = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        pool.generation = pool.generation.wrapping_add(1);
        pool.parked.clear();
    }

    /// Stop this transcript's idle worker and wait until it has let go of the history.
    pub(super) async fn discard_parked_pi(&self, transcript: &str) {
        let entry = self
            .pi_workers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .parked
            .remove(transcript);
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

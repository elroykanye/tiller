//! User-controlled Linux shell sessions with bounded scrollback and private per-folder history.

#[cfg(windows)]
mod windows_job;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use rustix::{
    event::{PollFd, PollFlags, Timespec, poll},
    fd::{AsFd, OwnedFd},
    process::{Pid, PidfdFlags, Signal, pidfd_open, pidfd_send_signal},
};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    env, fs,
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, Receiver, SyncSender},
    },
    thread,
    time::Duration,
};
use uuid::Uuid;

const SCROLLBACK: usize = 256 * 1024;
const CHUNK: usize = 32 * 1024;
const MAX_SESSIONS: usize = 8;
const MAX_RETAINED_SESSIONS: usize = 16;
pub const INPUT_LIMIT: usize = 16 * 1024;

#[derive(Clone, Copy)]
pub struct Geometry {
    pub cols: u16,
    pub rows: u16,
}

impl Geometry {
    fn pty(self) -> PtySize {
        PtySize {
            cols: self.cols.clamp(2, 500),
            rows: self.rows.clamp(2, 300),
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

pub struct Frame {
    pub id: String,
    pub cwd: PathBuf,
    pub current_cwd: Option<PathBuf>,
    pub from: u64,
    pub next: u64,
    pub bytes: Vec<u8>,
    pub active: bool,
    pub stopping: bool,
    pub more: bool,
}

#[derive(Default)]
struct Transcript {
    bytes: VecDeque<u8>,
    start: u64,
}

impl Transcript {
    fn append(&mut self, bytes: &[u8]) {
        self.bytes.extend(bytes);
        let discard = self.bytes.len().saturating_sub(SCROLLBACK);
        self.bytes.drain(..discard);
        self.start += discard as u64;
    }
}

struct Work {
    input: String,
    size: Option<Geometry>,
}

struct Session {
    id: String,
    cwd: PathBuf,
    process_id: Arc<Mutex<Option<u32>>>,
    work: SyncSender<Work>,
    stop: Arc<AtomicBool>,
    active: Arc<AtomicBool>,
    transcript: Arc<Mutex<Transcript>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Session {
    fn is_active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    fn current_cwd(&self) -> Option<PathBuf> {
        // The worker clears this under the same lock before reaping the child. This
        // prevents reading an unrelated process after PID reuse.
        let pid = self
            .process_id
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        fs::read_link(format!("/proc/{}/cwd", (*pid)?)).ok()
    }

    fn frame(&self, cursor: u64) -> Frame {
        let active = self.is_active();
        let transcript = self.transcript.lock().unwrap_or_else(|e| e.into_inner());
        let end = transcript.start + transcript.bytes.len() as u64;
        let from = cursor.clamp(transcript.start, end);
        let bytes: Vec<_> = transcript
            .bytes
            .iter()
            .copied()
            .skip((from - transcript.start) as usize)
            .take(CHUNK)
            .collect();
        let next = from + bytes.len() as u64;
        Frame {
            id: self.id.clone(),
            cwd: self.cwd.clone(),
            current_cwd: self.current_cwd(),
            from,
            next,
            bytes,
            active,
            stopping: active && self.stop.load(Ordering::Acquire),
            more: next < end,
        }
    }
}

/// A shell's location and lifecycle without transferring its transcript.
pub struct Tab {
    pub id: String,
    pub cwd: PathBuf,
    pub current_cwd: Option<PathBuf>,
    pub number: Option<u64>,
    pub active: bool,
    pub stopping: bool,
}

struct OpenTab {
    target: String,
    number: Option<u64>,
    closed: bool,
    session: Session,
}

/// Interactive sessions grouped by project or run. Dropping the store closes the shells.
pub struct Sessions {
    history: PathBuf,
    next_number: AtomicU64,
    sessions: Mutex<Vec<OpenTab>>,
}

impl Sessions {
    pub fn new(history: PathBuf) -> Self {
        Self {
            history,
            next_number: AtomicU64::new(1),
            sessions: Mutex::new(Vec::new()),
        }
    }

    pub fn is_active(&self, target: &str) -> bool {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|entry| entry.target == target && entry.session.is_active())
    }

    pub fn attach(&self, target: &str) -> Option<Frame> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|entry| entry.target == target && entry.number.is_none() && !entry.closed)
            .map(|entry| entry.session.frame(0))
    }

    pub fn attach_tab(&self, target: &str, id: &str) -> Option<Frame> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|entry| entry.target == target && entry.session.id == id && !entry.closed)
            .map(|entry| entry.session.frame(0))
    }

    pub fn tabs(&self, target: &str) -> Vec<Tab> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|entry| entry.target == target && !entry.closed)
            .map(|entry| {
                let active = entry.session.is_active();
                Tab {
                    id: entry.session.id.clone(),
                    cwd: entry.session.cwd.clone(),
                    current_cwd: entry.session.current_cwd(),
                    number: entry.number,
                    active,
                    stopping: active && entry.session.stop.load(Ordering::Acquire),
                }
            })
            .collect()
    }

    pub fn start(&self, target: &str, cwd: &Path, size: Geometry) -> io::Result<Frame> {
        self.start_session(target, cwd, size, None)
    }

    pub fn start_tab(&self, target: &str, cwd: &Path, size: Geometry) -> io::Result<Frame> {
        let number = self.next_number.fetch_add(1, Ordering::Relaxed);
        self.start_session(target, cwd, size, Some(number))
    }

    fn history_file(&self, target: &str, cwd: &Path) -> PathBuf {
        let folder = Sha256::digest(cwd.as_os_str().as_encoded_bytes());
        self.history.join(format!("{target}-{folder:x}.history"))
    }

    fn start_session(
        &self,
        target: &str,
        cwd: &Path,
        size: Geometry,
        number: Option<u64>,
    ) -> io::Result<Frame> {
        if target.is_empty()
            || target.len() > 100
            || !target
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid terminal target.",
            ));
        }
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if number.is_none()
            && let Some(entry) = sessions.iter().find(|entry| {
                entry.target == target && entry.number.is_none() && entry.session.is_active()
            })
        {
            if entry.closed {
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "The previous shell is closing.",
                ));
            }
            return Ok(entry.session.frame(0));
        }
        if sessions
            .iter()
            .filter(|entry| entry.session.is_active())
            .count()
            >= MAX_SESSIONS
        {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "End another shell before opening a new one.",
            ));
        }
        fs::create_dir_all(&self.history)?;
        if !fs::symlink_metadata(&self.history)?.is_dir() {
            return Err(io::Error::other(
                "Terminal history location is unavailable.",
            ));
        }
        fs::set_permissions(&self.history, fs::Permissions::from_mode(0o700))?;
        let history = self.history_file(target, cwd);
        let history_file = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&history)?;
        let metadata = history_file.metadata()?;
        if !metadata.is_file() || metadata.nlink() != 1 {
            return Err(io::Error::other("Terminal history is unavailable."));
        }
        history_file.set_permissions(fs::Permissions::from_mode(0o600))?;
        let session = launch(cwd.to_owned(), history, size)?;
        let frame = session.frame(0);
        sessions
            .retain(|entry| entry.session.is_active() || (!entry.closed && entry.number.is_some()));
        if sessions.len() >= MAX_RETAINED_SESSIONS
            && let Some(oldest) = sessions.iter().position(|entry| !entry.session.is_active())
        {
            sessions.remove(oldest);
        }
        sessions.push(OpenTab {
            target: target.into(),
            number,
            closed: false,
            session,
        });
        Ok(frame)
    }

    pub fn exchange(
        &self,
        id: &str,
        cursor: u64,
        input: String,
        size: Option<Geometry>,
    ) -> io::Result<Frame> {
        if input.len() > INPUT_LIMIT {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Paste at most 16 KiB at a time.",
            ));
        }
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let session = sessions
            .iter()
            .find(|entry| !entry.closed && entry.session.id == id)
            .map(|entry| &entry.session)
            .ok_or_else(missing)?;
        if session.is_active()
            && !session.stop.load(Ordering::Acquire)
            && (!input.is_empty() || size.is_some())
        {
            match session.work.try_send(Work { input, size }) {
                Ok(()) | Err(mpsc::TrySendError::Disconnected(_)) => (),
                Err(mpsc::TrySendError::Full(_)) => {
                    return Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "The shell is busy. Try typing again.",
                    ));
                }
            }
        }
        Ok(session.frame(cursor))
    }

    pub fn end(&self, id: &str) -> io::Result<()> {
        let sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let session = sessions
            .iter()
            .find(|entry| !entry.closed && entry.session.id == id)
            .map(|entry| &entry.session)
            .ok_or_else(missing)?;
        session.stop.store(true, Ordering::Release);
        Ok(())
    }

    pub fn close(&self, id: &str) -> io::Result<()> {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let entry = sessions
            .iter_mut()
            .find(|entry| entry.session.id == id)
            .ok_or_else(missing)?;
        entry.closed = true;
        // Keep the entry until its process stops, so its checkout remains guarded in the meantime.
        entry.session.stop.store(true, Ordering::Release);
        Ok(())
    }
}

fn missing() -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        "This shell session is unavailable.",
    )
}

fn exited(process: impl AsFd) -> bool {
    let mut event = [PollFd::new(&process, PollFlags::IN)];
    poll(
        &mut event,
        Some(&Timespec {
            tv_sec: 0,
            tv_nsec: 0,
        }),
    )
    .is_ok_and(|count| count != 0)
}

fn terminate_jobs(leader: Pid) {
    // The leader is deliberately not reaped yet, so its session ID cannot be recycled.
    loop {
        let Ok(processes) = fs::read_dir("/proc") else {
            return;
        };
        let jobs: Vec<_> = processes
            .flatten()
            .filter_map(|entry| {
                let raw: i32 = entry.file_name().to_str()?.parse().ok()?;
                // Linux reports session 0 for kernel threads. Keep the raw return value.
                if raw <= 0
                    || raw == leader.as_raw_pid()
                    || unsafe { libc::getsid(raw) } != leader.as_raw_pid()
                {
                    return None;
                }
                let pid = Pid::from_raw(raw)?;
                let job = pidfd_open(pid, PidfdFlags::empty()).ok()?;
                // Confirm identity after opening the descriptor before sending a signal.
                (unsafe { libc::getsid(raw) } == leader.as_raw_pid() && !exited(&job))
                    .then_some(job)
            })
            .collect();
        if jobs.is_empty() {
            return;
        }
        let mut signalled = false;
        for job in jobs {
            signalled |= pidfd_send_signal(&job, Signal::KILL).is_ok();
        }
        if !signalled {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn shell_process(child: &dyn portable_pty::Child) -> io::Result<(Pid, OwnedFd)> {
    let pid = child
        .process_id()
        .and_then(|value| i32::try_from(value).ok())
        .and_then(Pid::from_raw)
        .ok_or_else(|| io::Error::other("The shell process ID is unavailable."))?;
    Ok((pid, pidfd_open(pid, PidfdFlags::empty())?))
}

fn launch(cwd: PathBuf, history: PathBuf, size: Geometry) -> io::Result<Session> {
    let (work, receive) = mpsc::sync_channel(32);
    let (ready, opened) = mpsc::sync_channel(1);
    let mut session = Session {
        id: Uuid::new_v4().to_string(),
        cwd: cwd.clone(),
        process_id: Arc::new(Mutex::new(None)),
        work,
        stop: Arc::new(AtomicBool::new(false)),
        active: Arc::new(AtomicBool::new(true)),
        transcript: Arc::new(Mutex::new(Transcript::default())),
        worker: None,
    };
    let process_id = session.process_id.clone();
    let stop = session.stop.clone();
    let active = session.active.clone();
    let transcript = session.transcript.clone();
    session.worker = Some(
        thread::Builder::new()
            .name("tiller-shell".into())
            .spawn(move || {
                let run_shell = || -> io::Result<()> {
                    let pair = native_pty_system()
                        .openpty(size.pty())
                        .map_err(io::Error::other)?;
                    let raw = pair
                        .master
                        .as_raw_fd()
                        .ok_or_else(|| io::Error::other("PTY descriptor is unavailable."))?;
                    // The master and its reader/writer clones share file status flags.
                    let flags = unsafe { libc::fcntl(raw, libc::F_GETFL) };
                    if flags < 0
                        || unsafe { libc::fcntl(raw, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    let mut reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
                    let mut writer = pair.master.take_writer().map_err(io::Error::other)?;
                    let mut command = CommandBuilder::new("/bin/bash");
                    command.args(["--noprofile", "--norc", "-O", "histappend", "-i"]);
                    command.cwd(cwd);
                    command.env_clear();
                    for key in [
                        "HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "LC_CTYPE",
                    ] {
                        if let Some(value) = env::var_os(key) {
                            command.env(key, value);
                        }
                    }
                    command.env("SHELL", "/bin/bash");
                    command.env("TERM", "xterm-256color");
                    command.env("HISTFILE", history);
                    command.env("HISTSIZE", "1000");
                    command.env("HISTFILESIZE", "2000");
                    command.env("HISTCONTROL", "ignorespace:ignoredups");
                    command.env("PROMPT_COMMAND", "shopt -s histappend; history -a");
                    command.env("PS1", "\\W \\$ ");
                    let mut child = pair
                        .slave
                        .spawn_command(command)
                        .map_err(io::Error::other)?;
                    drop(pair.slave);
                    let (session_id, process) = match shell_process(&*child) {
                        Ok(process) => process,
                        Err(problem) => {
                            let _ = child.kill();
                            let _ = child.wait();
                            return Err(problem);
                        }
                    };
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) =
                        child.process_id();
                    let _ = ready.send(Ok(()));
                    drive(
                        &receive,
                        &stop,
                        &transcript,
                        &*pair.master,
                        &mut reader,
                        &mut writer,
                        &process,
                    );
                    // Close every master handle so the kernel hangs up the foreground job, then reap bash.
                    drop(writer);
                    drop(reader);
                    drop(pair.master);
                    let _ = pidfd_send_signal(&process, Signal::KILL);
                    while !exited(&process) {
                        thread::sleep(Duration::from_millis(10));
                    }
                    terminate_jobs(session_id);
                    // Keep the child unreaped until all /proc cwd reads have finished.
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) = None;
                    let _ = child.wait();
                    Ok(())
                };
                if let Err(problem) = run_shell() {
                    let _ = ready.send(Err(problem));
                }
                active.store(false, Ordering::Release);
            })?,
    );
    opened
        .recv()
        .map_err(|_| io::Error::other("The shell could not start."))??;
    Ok(session)
}

fn drive(
    work: &Receiver<Work>,
    stop: &AtomicBool,
    transcript: &Mutex<Transcript>,
    master: &dyn portable_pty::MasterPty,
    reader: &mut dyn Read,
    writer: &mut dyn Write,
    process: &OwnedFd,
) {
    let mut pending = Vec::new();
    let mut output = [0; 8192];
    'session: while !stop.load(Ordering::Acquire) {
        if pending.is_empty()
            && let Ok(work) = work.try_recv()
        {
            if let Some(size) = work.size {
                let _ = master.resize(size.pty());
            }
            pending = work.input.into_bytes();
        }
        if !pending.is_empty() {
            match writer.write(&pending) {
                Ok(count) => {
                    pending.drain(..count);
                }
                Err(problem)
                    if matches!(
                        problem.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) => break,
            }
        }
        for _ in 0..8 {
            match reader.read(&mut output) {
                Ok(0) => break 'session,
                Ok(count) => transcript
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .append(&output[..count]),
                Err(problem)
                    if matches!(
                        problem.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) =>
                {
                    break;
                }
                Err(_) => break 'session,
            }
        }
        if exited(process) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn collect_until(sessions: &Sessions, frame: &mut Frame, expected: &str) -> String {
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut output = Vec::new();
        while Instant::now() < deadline {
            output.extend(&frame.bytes);
            if String::from_utf8_lossy(&output).contains(expected) {
                return String::from_utf8_lossy(&output).into_owned();
            }
            thread::sleep(Duration::from_millis(10));
            *frame = sessions
                .exchange(&frame.id, frame.next, String::new(), None)
                .unwrap();
        }
        panic!(
            "Expected {expected:?} in PTY output: {:?}",
            String::from_utf8_lossy(&output)
        );
    }

    fn wait_for_exit(sessions: &Sessions, target: &str) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while sessions.is_active(target) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(!sessions.is_active(target));
    }

    #[test]
    fn shell_reports_live_working_directory_after_cd() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let child = project.path().join("nested");
        fs::create_dir(&child).unwrap();
        let sessions = Sessions::new(runtime.path().join("history"));
        let mut shell = sessions
            .start(
                "project-test",
                project.path(),
                Geometry { cols: 80, rows: 24 },
            )
            .unwrap();
        collect_until(&sessions, &mut shell, "$ ");
        assert_eq!(shell.current_cwd.as_deref(), Some(project.path()));
        shell = sessions
            .exchange(&shell.id, shell.next, "cd nested\r".into(), None)
            .unwrap();
        collect_until(&sessions, &mut shell, "$ ");
        assert_eq!(shell.cwd, project.path());
        assert_eq!(shell.current_cwd.as_deref(), Some(child.as_path()));
        assert_eq!(
            sessions.tabs("project-test")[0].current_cwd.as_deref(),
            Some(child.as_path())
        );
        sessions.end(&shell.id).unwrap();
        wait_for_exit(&sessions, "project-test");
        assert!(
            sessions
                .attach("project-test")
                .unwrap()
                .current_cwd
                .is_none()
        );
    }

    #[test]
    fn interactive_shell_uses_target_geometry_and_private_history() {
        let runtime = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let history = runtime.path().join("history");
        let sessions = Sessions::new(history.clone());
        let mut shell = sessions
            .start(
                "project-test",
                target.path(),
                Geometry { cols: 90, rows: 25 },
            )
            .unwrap();
        collect_until(&sessions, &mut shell, "$ ");
        shell = sessions
            .exchange(
                &shell.id,
                shell.next,
                "pwd; stty size; printf '%s%s\\n' 'history-' 'check'\r".into(),
                Some(Geometry {
                    cols: 121,
                    rows: 37,
                }),
            )
            .unwrap();
        let text = collect_until(&sessions, &mut shell, "history-check");
        assert!(text.contains(target.path().to_str().unwrap()));
        assert!(text.contains("37 121"));
        collect_until(&sessions, &mut shell, "$ ");
        assert_eq!(sessions.attach("project-test").unwrap().id, shell.id);
        let history_file = sessions.history_file("project-test", target.path());
        let deadline = Instant::now() + Duration::from_secs(5);
        while !fs::read_to_string(&history_file)
            .unwrap()
            .contains("stty size")
        {
            assert!(
                Instant::now() < deadline,
                "Bash did not append the latest command"
            );
            thread::sleep(Duration::from_millis(10));
        }
        sessions.end(&shell.id).unwrap();
        wait_for_exit(&sessions, "project-test");
        assert_eq!(
            fs::metadata(&history_file).unwrap().permissions().mode() & 0o777,
            0o600
        );

        let mut restarted = sessions
            .start(
                "project-test",
                target.path(),
                Geometry { cols: 90, rows: 25 },
            )
            .unwrap();
        assert_ne!(restarted.id, shell.id);
        collect_until(&sessions, &mut restarted, "$ ");
        restarted = sessions
            .exchange(&restarted.id, restarted.next, "\x1b[A\r".into(), None)
            .unwrap();
        let recalled = collect_until(&sessions, &mut restarted, "history-check");
        assert!(recalled.contains("25 90"));
        sessions.end(&restarted.id).unwrap();
        wait_for_exit(&sessions, "project-test");

        let relocated = tempfile::tempdir().unwrap();
        let mut moved = sessions
            .start(
                "project-test",
                relocated.path(),
                Geometry { cols: 90, rows: 25 },
            )
            .unwrap();
        collect_until(&sessions, &mut moved, "$ ");
        moved = sessions
            .exchange(
                &moved.id,
                moved.next,
                "history; printf '%s%s\\n' 'relocated-' 'ready'\r".into(),
                None,
            )
            .unwrap();
        let new_history = collect_until(&sessions, &mut moved, "relocated-ready");
        assert!(
            !new_history.contains("stty size"),
            "commands from the previous folder crossed a relocation"
        );
    }

    #[test]
    fn independent_tabs_keep_output_and_guard_their_target_until_closed() {
        let runtime = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(runtime.path().join("history"));
        let size = Geometry { cols: 90, rows: 25 };
        let mut first = sessions.start_tab("run-test", target.path(), size).unwrap();
        let second = sessions.start_tab("run-test", target.path(), size).unwrap();
        assert_ne!(first.id, second.id);
        assert_eq!(sessions.tabs("run-test").len(), 2);
        assert!(sessions.attach_tab("run-other", &first.id).is_none());
        collect_until(&sessions, &mut first, "$ ");
        first = sessions
            .exchange(
                &first.id,
                first.next,
                "printf '%s%s\\n' 'first-' 'only'; exit\r".into(),
                None,
            )
            .unwrap();
        collect_until(&sessions, &mut first, "first-only");
        sessions
            .start_tab("project-other", target.path(), size)
            .unwrap();
        assert!(
            String::from_utf8_lossy(&sessions.attach_tab("run-test", &first.id).unwrap().bytes)
                .contains("first-only")
        );
        sessions.close(&first.id).unwrap();
        assert!(sessions.attach_tab("run-test", &first.id).is_none());
        assert!(sessions.is_active("run-test"));
        sessions.close(&second.id).unwrap();
        assert!(sessions.tabs("run-test").is_empty());
        wait_for_exit(&sessions, "run-test");
    }

    #[test]
    fn transcript_discards_old_bytes_without_rewinding_cursor() {
        let mut transcript = Transcript::default();
        transcript.append(&vec![7; SCROLLBACK]);
        transcript.append(b"new");
        assert_eq!(transcript.start, 3);
        assert_eq!(transcript.bytes.len(), SCROLLBACK);
        assert_eq!(transcript.bytes.back(), Some(&b'w'));
    }

    #[test]
    fn ending_a_shell_reaps_its_disowned_background_job() {
        let runtime = tempfile::tempdir().unwrap();
        let sessions = Sessions::new(runtime.path().join("history"));
        let mut shell = sessions
            .start("run-lease", runtime.path(), Geometry { cols: 90, rows: 25 })
            .unwrap();
        collect_until(&sessions, &mut shell, "$ ");
        shell = sessions
            .exchange(
                &shell.id,
                shell.next,
                "sleep 120 & disown; printf '%d%s\\n' \"$!\" _background\r".into(),
                None,
            )
            .unwrap();
        let output = collect_until(&sessions, &mut shell, "_background\r\n");
        let pid = output
            .lines()
            .find_map(|line| line.trim().strip_suffix("_background")?.parse().ok())
            .and_then(Pid::from_raw)
            .unwrap();
        let process = pidfd_open(pid, PidfdFlags::empty()).unwrap();
        assert!(!exited(&process));
        sessions.end(&shell.id).unwrap();
        wait_for_exit(&sessions, "run-lease");
        assert!(exited(&process));
    }
}

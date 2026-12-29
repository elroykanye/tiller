//! Linux PTY lifecycle and protected terminal history.
use super::*;
use portable_pty::{CommandBuilder, native_pty_system};
use rustix::{
    event::{PollFd, PollFlags, Timespec, poll},
    fd::{AsFd, OwnedFd},
    process::{Pid, PidfdFlags, Signal, pidfd_open, pidfd_send_signal},
};
use std::{
    env, fs,
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    sync::mpsc::{self, Receiver},
    time::Duration,
};

pub(super) fn current_cwd(pid: u32) -> Option<PathBuf> {
    fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

pub(super) type HistoryGuard = fs::File;

pub(super) fn prepare_history(directory: &Path, history: &Path) -> io::Result<HistoryGuard> {
    fs::create_dir_all(directory)?;
    if !fs::symlink_metadata(directory)?.is_dir() {
        return Err(io::Error::other(
            "Terminal history location is unavailable.",
        ));
    }
    fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
    let history_file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(history)?;
    let metadata = history_file.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(io::Error::other("Terminal history is unavailable."));
    }
    history_file.set_permissions(fs::Permissions::from_mode(0o600))?;
    Ok(history_file)
}

pub(super) fn exited(process: impl AsFd) -> bool {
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

pub(super) fn launch(
    cwd: PathBuf,
    history: PathBuf,
    size: Geometry,
    history_guard: HistoryGuard,
) -> io::Result<Session> {
    let (work, receive) = mpsc::sync_channel(32);
    let (ready, opened) = mpsc::sync_channel(1);
    let mut session = Session {
        id: Uuid::new_v4().to_string(),
        cwd: cwd.clone(),
        _history_guard: history_guard,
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

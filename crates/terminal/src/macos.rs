//! User-controlled macOS terminal, backed by the same portable PTY as Windows.
//!
//! This is not an agent command sandbox. Agent commands need a separate
//! platform isolation backend before they can be enabled on macOS.
use super::*;
use portable_pty::{CommandBuilder, native_pty_system};
use std::{
    env, fs,
    io::{Read, Write},
    os::unix::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    sync::mpsc::{self, Receiver},
    time::Duration,
};

fn path_from_bytes(bytes: impl IntoIterator<Item = u8>) -> Option<PathBuf> {
    let mut path = Vec::new();
    let mut terminated = false;
    for byte in bytes {
        if byte == 0 {
            terminated = true;
            break;
        }
        path.push(byte);
    }
    if !terminated || path.is_empty() {
        return None;
    }
    let path = PathBuf::from(std::ffi::OsString::from_vec(path));
    path.is_absolute().then_some(path)
}

#[cfg(target_os = "macos")]
pub(super) fn current_cwd(pid: u32) -> Option<PathBuf> {
    let pid = i32::try_from(pid).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::proc_vnodepathinfo>::uninit();
    let len = std::mem::size_of::<libc::proc_vnodepathinfo>();
    // The caller holds the process-ID lock until this completes; the worker
    // cannot reap the child and allow its PID to be reused during the lookup.
    let read = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            info.as_mut_ptr().cast(),
            len as i32,
        )
    };
    if read != len as i32 {
        return None;
    }
    // SAFETY: proc_pidinfo returned the entire requested structure.
    let info = unsafe { info.assume_init() };
    path_from_bytes(
        info.pvi_cdir
            .vip_path
            .iter()
            .flatten()
            .map(|byte| *byte as u8),
    )
}

#[cfg(not(target_os = "macos"))]
pub(super) fn current_cwd(_: u32) -> Option<PathBuf> {
    None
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
    let file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(history)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(io::Error::other("Terminal history is unavailable."));
    }
    file.set_permissions(fs::Permissions::from_mode(0o600))?;
    Ok(file)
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
                let run = || -> io::Result<()> {
                    let pair = native_pty_system()
                        .openpty(size.pty())
                        .map_err(io::Error::other)?;
                    let raw = pair
                        .master
                        .as_raw_fd()
                        .ok_or_else(|| io::Error::other("PTY descriptor is unavailable."))?;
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
                    let Some(pid) = child
                        .process_id()
                        .and_then(|value| i32::try_from(value).ok())
                        .filter(|value| *value > 1)
                    else {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(io::Error::other("The shell process ID is unavailable."));
                    };
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) =
                        Some(pid as u32);
                    let _ = ready.send(Ok(()));
                    drive(
                        &receive,
                        &stop,
                        &transcript,
                        &*pair.master,
                        &mut reader,
                        &mut writer,
                        pid,
                    );
                    // The unreaped child pins its process ID. Only signal its own
                    // session-leader group; closing the PTY also hangs up its foreground job.
                    if unsafe { libc::getsid(pid) } == pid && unsafe { libc::getpgid(pid) } == pid {
                        unsafe { libc::kill(-pid, libc::SIGKILL) };
                    }
                    drop(writer);
                    drop(reader);
                    drop(pair.master);
                    let _ = child.kill();
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) = None;
                    let _ = child.wait();
                    Ok(())
                };
                if let Err(problem) = run() {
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
    pid: i32,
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
                    .unwrap_or_else(|error| error.into_inner())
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
        if child_exited(pid) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn child_exited(pid: i32) -> bool {
    // WNOWAIT observes a direct child's exit without reaping it. Keeping the
    // child unreaped pins the PID until the worker has finished its cleanup.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let result = unsafe {
        libc::waitid(
            libc::P_PID,
            pid as libc::id_t,
            &mut info,
            libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
        )
    };
    result == 0 && unsafe { info.si_pid() } == pid
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_unix_terminal_streams_and_stops() {
        #[cfg(not(target_os = "macos"))]
        assert!(current_cwd(1).is_none());
        let fixture = tempfile::tempdir().unwrap();
        let history = fixture.path().join("history");
        let guard = prepare_history(fixture.path(), &history).unwrap();
        let session = launch(
            fixture.path().to_owned(),
            history,
            Geometry { cols: 80, rows: 24 },
            guard,
        )
        .unwrap();
        session
            .work
            .send(Work {
                input: "printf 'tiller_%s\\n' 'pty_fixture'\n".into(),
                size: None,
            })
            .unwrap();
        let start = std::time::Instant::now();
        loop {
            let output = session
                .transcript
                .lock()
                .unwrap()
                .bytes
                .iter()
                .copied()
                .collect::<Vec<_>>();
            if String::from_utf8_lossy(&output).contains("tiller_pty_fixture") {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "PTY did not return output"
            );
            thread::sleep(Duration::from_millis(20));
        }
        session.stop.store(true, Ordering::Release);
        drop(session);
    }

    #[test]
    fn portable_unix_terminal_reports_shell_exit() {
        let fixture = tempfile::tempdir().unwrap();
        let history = fixture.path().join("history");
        let guard = prepare_history(fixture.path(), &history).unwrap();
        let session = launch(
            fixture.path().to_owned(),
            history,
            Geometry { cols: 80, rows: 24 },
            guard,
        )
        .unwrap();
        session
            .work
            .send(Work {
                input: "exit\n".into(),
                size: None,
            })
            .unwrap();
        let start = std::time::Instant::now();
        while session.is_active() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "PTY did not close"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn history_refuses_a_symlink() {
        let fixture = tempfile::tempdir().unwrap();
        let target = fixture.path().join("target");
        let history = fixture.path().join("history");
        fs::write(&target, b"unchanged").unwrap();
        std::os::unix::fs::symlink(&target, &history).unwrap();
        assert!(prepare_history(fixture.path(), &history).is_err());
        assert_eq!(fs::read(target).unwrap(), b"unchanged");
    }

    #[test]
    fn cwd_paths_require_absolute_terminated_bytes() {
        assert_eq!(
            path_from_bytes(b"/tmp/fixture\0ignored".iter().copied()),
            Some(PathBuf::from("/tmp/fixture"))
        );
        assert!(path_from_bytes(b"relative\0".iter().copied()).is_none());
        assert!(path_from_bytes(b"/unterminated".iter().copied()).is_none());
    }

    // This runs the shared PTY adapter on Linux. The macOS behavior must also
    // be checked on macOS before the platform is considered supported.
    #[cfg(target_os = "linux")]
    #[test]
    fn closing_the_pty_ends_a_foreground_job() {
        use rustix::process::{Pid, PidfdFlags, Signal, pidfd_open, pidfd_send_signal};
        let fixture = tempfile::tempdir().unwrap();
        let history = fixture.path().join("history");
        let guard = prepare_history(fixture.path(), &history).unwrap();
        let session = launch(
            fixture.path().to_owned(),
            history,
            Geometry { cols: 80, rows: 24 },
            guard,
        )
        .unwrap();
        session
            .work
            .send(Work {
                input: "sleep 4 & printf '%d%s\\n' \"$!\" _fixturepid; fg %1\n".into(),
                size: None,
            })
            .unwrap();
        let started = std::time::Instant::now();
        let pid = loop {
            let bytes = session
                .transcript
                .lock()
                .unwrap()
                .bytes
                .iter()
                .copied()
                .collect::<Vec<_>>();
            let output = String::from_utf8_lossy(&bytes);
            if output.lines().any(|line| line.trim() == "sleep 4")
                && let Some(pid) = output
                    .lines()
                    .find_map(|line| line.trim().strip_suffix("_fixturepid")?.parse::<i32>().ok())
            {
                break pid;
            }
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "job did not start"
            );
            thread::sleep(Duration::from_millis(20));
        };
        let handle = pidfd_open(Pid::from_raw(pid).unwrap(), PidfdFlags::empty()).unwrap();
        session.stop.store(true, Ordering::Release);
        drop(session);
        let deadline = std::time::Instant::now() + Duration::from_secs(1);
        while !crate::platform::exited(&handle) && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        let ended = crate::platform::exited(&handle);
        if !ended {
            let _ = pidfd_send_signal(&handle, Signal::KILL);
        }
        assert!(ended, "foreground job survived terminal closure");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn shell_exit_is_not_hidden_by_a_background_pty_holder() {
        use rustix::process::{Pid, PidfdFlags, Signal, pidfd_open, pidfd_send_signal};
        let fixture = tempfile::tempdir().unwrap();
        let history = fixture.path().join("history");
        let guard = prepare_history(fixture.path(), &history).unwrap();
        let session = launch(
            fixture.path().to_owned(),
            history,
            Geometry { cols: 80, rows: 24 },
            guard,
        )
        .unwrap();
        session
            .work
            .send(Work {
                input: "sleep 4 & disown; printf '%d%s\\n' \"$!\" _fixturepid; exit\n".into(),
                size: None,
            })
            .unwrap();
        let started = std::time::Instant::now();
        let pid = loop {
            let bytes = session
                .transcript
                .lock()
                .unwrap()
                .bytes
                .iter()
                .copied()
                .collect::<Vec<_>>();
            let output = String::from_utf8_lossy(&bytes);
            if let Some(pid) = output
                .lines()
                .find_map(|line| line.trim().strip_suffix("_fixturepid")?.parse::<i32>().ok())
            {
                break pid;
            }
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "job did not start"
            );
            thread::sleep(Duration::from_millis(20));
        };
        let handle = pidfd_open(Pid::from_raw(pid).unwrap(), PidfdFlags::empty()).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(1);
        while session.is_active() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        let shell_ended = !session.is_active();
        // This is a pinned handle to the disposable fixture, even if the test fails.
        let _ = pidfd_send_signal(&handle, Signal::KILL);
        session.stop.store(true, Ordering::Release);
        drop(session);
        assert!(shell_ended, "a background PTY holder hid the shell's exit");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn terminal_tracks_a_changed_directory() {
        let fixture = tempfile::tempdir().unwrap();
        let nested = fixture.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let expected = nested.canonicalize().unwrap();
        let history = fixture.path().join("history");
        let guard = prepare_history(fixture.path(), &history).unwrap();
        let session = launch(
            fixture.path().to_owned(),
            history,
            Geometry { cols: 80, rows: 24 },
            guard,
        )
        .unwrap();
        session
            .work
            .send(Work {
                input: "cd nested\n".into(),
                size: None,
            })
            .unwrap();
        let start = std::time::Instant::now();
        loop {
            let pid = *session.process_id.lock().unwrap();
            if pid
                .and_then(current_cwd)
                .and_then(|path| path.canonicalize().ok())
                .as_deref()
                == Some(expected.as_path())
            {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "cwd did not change"
            );
            thread::sleep(Duration::from_millis(20));
        }
    }
}

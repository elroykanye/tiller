//! Windows ConPTY lifecycle; shared session state remains in the terminal core.
use super::*;
use crate::windows_job::TerminalJob;
use portable_pty::{CommandBuilder, native_pty_system};
use std::{
    env,
    io::{Read, Write},
    os::windows::io::BorrowedHandle,
    sync::mpsc::{self, TryRecvError, TrySendError},
    time::Duration,
};
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    System::Threading::{TerminateProcess, WaitForSingleObject},
};

pub(super) type HistoryGuard = crate::windows_history::HistoryGuard;

pub(super) fn prepare_history(directory: &Path, history: &Path) -> io::Result<HistoryGuard> {
    crate::windows_history::prepare(directory, history)
}

// Windows does not expose the current directory of an arbitrary process through
// a stable supported API. The shared UI falls back to the opening directory.
pub(super) fn current_cwd(_pid: u32) -> Option<PathBuf> {
    None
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
                    let mut reader = pair.master.try_clone_reader().map_err(io::Error::other)?;
                    let mut writer = pair.master.take_writer().map_err(io::Error::other)?;
                    let mut command = CommandBuilder::new(env::current_exe()?);
                    command.arg("--internal-terminal-helper");
                    command.arg(&history);
                    command.cwd(cwd);
                    command.env_clear();
                    for key in [
                        "SystemRoot",
                        "WINDIR",
                        "USERPROFILE",
                        "APPDATA",
                        "LOCALAPPDATA",
                        "PATH",
                        "TEMP",
                        "TMP",
                        "COMSPEC",
                        "PATHEXT",
                    ] {
                        if let Some(value) = env::var_os(key) {
                            command.env(key, value);
                        }
                    }
                    command.env("TERM", "xterm-256color");
                    let mut child = pair
                        .slave
                        .spawn_command(command)
                        .map_err(io::Error::other)?;
                    drop(pair.slave);
                    let raw = child.as_raw_handle().ok_or_else(|| {
                        io::Error::other("Terminal process handle is unavailable.")
                    })?;
                    // SAFETY: the child owns the handle and remains live while it is borrowed.
                    let borrowed = unsafe { BorrowedHandle::borrow_raw(raw) };
                    let job = match TerminalJob::attach(borrowed) {
                        Ok(job) => job,
                        Err(error) => {
                            // The helper cannot start PowerShell until the barrier is sent.
                            // SAFETY: raw is the handle for the helper created above.
                            unsafe {
                                TerminateProcess(raw, 1);
                                WaitForSingleObject(raw, 10_000);
                            }
                            return Err(error);
                        }
                    };
                    if let Err(error) = writer.write_all(b"TILLER-START\r") {
                        while job
                            .terminate_and_wait_for_empty_job(Duration::from_secs(10))
                            .is_err()
                        {
                            thread::sleep(Duration::from_secs(1));
                        }
                        // SAFETY: the helper's owned process handle remains live.
                        while unsafe { WaitForSingleObject(raw, 1000) } != WAIT_OBJECT_0 {
                            thread::sleep(Duration::from_millis(10));
                        }
                        return Err(error);
                    }
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) =
                        child.process_id();
                    let output = transcript.clone();
                    let reader_thread = thread::spawn(move || {
                        let mut buffer = [0; 8192];
                        loop {
                            match reader.read(&mut buffer) {
                                Ok(0) | Err(_) => break,
                                Ok(count) => output
                                    .lock()
                                    .unwrap_or_else(|error| error.into_inner())
                                    .append(&buffer[..count]),
                            }
                        }
                    });
                    let (write, writes) = mpsc::sync_channel::<Vec<u8>>(32);
                    let writer_thread = thread::spawn(move || {
                        while let Ok(bytes) = writes.recv() {
                            if writer.write_all(&bytes).is_err() {
                                break;
                            }
                        }
                    });
                    let _ = ready.send(Ok(()));
                    let mut pending = None;
                    while !stop.load(Ordering::Acquire) {
                        if let Some(bytes) = pending.take() {
                            match write.try_send(bytes) {
                                Ok(()) => (),
                                Err(TrySendError::Full(bytes)) => pending = Some(bytes),
                                Err(TrySendError::Disconnected(_)) => break,
                            }
                        }
                        if pending.is_none() {
                            match receive.try_recv() {
                                Ok(work) => {
                                    if let Some(size) = work.size {
                                        let _ = pair.master.resize(size.pty());
                                    }
                                    if !work.input.is_empty() {
                                        pending = Some(work.input.into_bytes());
                                    }
                                }
                                Err(TryRecvError::Empty) => (),
                                Err(TryRecvError::Disconnected) => break,
                            }
                        }
                        match child.try_wait() {
                            Ok(None) => (),
                            Ok(Some(_)) | Err(_) => break,
                        }
                        thread::sleep(Duration::from_millis(10));
                    }
                    drop(write);
                    // Do not report the session stopped if the kernel cannot establish that its job is empty.
                    while job
                        .terminate_and_wait_for_empty_job(Duration::from_secs(10))
                        .is_err()
                    {
                        thread::sleep(Duration::from_secs(1));
                    }
                    // SAFETY: raw remains the owned helper's process handle; wait for its actual exit.
                    while unsafe { WaitForSingleObject(raw, 1000) } != WAIT_OBJECT_0 {
                        thread::sleep(Duration::from_millis(10));
                    }
                    *process_id.lock().unwrap_or_else(|error| error.into_inner()) = None;
                    let _ = child.wait();
                    drop(pair.master);
                    let _ = writer_thread.join();
                    let _ = reader_thread.join();
                    Ok(())
                };
                if let Err(error) = run() {
                    let _ = ready.send(Err(error));
                }
                active.store(false, Ordering::Release);
            })?,
    );
    opened
        .recv()
        .map_err(|_| io::Error::other("The shell could not start."))??;
    Ok(session)
}

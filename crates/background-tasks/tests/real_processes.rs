use std::{fs, os::unix::fs::PermissionsExt, sync::Arc, time::Duration};
use tiller_background_tasks::{
    CompletionEvent, LaunchRequest, OutputStream, TaskManager, TaskPhase,
};
use tokio::{sync::mpsc, time::timeout};

#[cfg(target_os = "macos")]
#[link(name = "proc")]
unsafe extern "C" {}

fn request(chat: &str, root: &std::path::Path, script: impl Into<String>) -> LaunchRequest {
    LaunchRequest {
        chat_id: chat.into(),
        project_dir: root.into(),
        script: script.into(),
    }
}

fn supervise(manager: TaskManager) -> TaskManager {
    #[cfg(target_os = "linux")]
    {
        manager
            .with_linux_supervisor(
                std::env::var("CARGO_BIN_EXE_tiller-background-supervisor").unwrap(),
                vec![],
            )
            .unwrap()
    }
    #[cfg(not(target_os = "linux"))]
    {
        manager
    }
}

#[tokio::test]
async fn partial_filtered_output_marks_task_running_before_exit() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_output_filter(|_| false));
    let task = manager.launch(request("chat", project.path(), "printf working; sleep 3")).await.unwrap();
    timeout(Duration::from_secs(2), async {
        loop {
            if manager.list("chat").await[0].phase == TaskPhase::Running { break; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("partial output did not mark the running task");
    assert!(events.try_recv().is_err());
    manager.stop("chat", task.task_id).await.unwrap();
    let completed = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    assert!(completed.status.stopped);
    assert_eq!(manager.list("chat").await[0].phase, TaskPhase::Exited);
}

#[tokio::test]
async fn filtered_partial_output_does_not_expose_a_split_secret() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_output_filter(|line| line.contains("SYNTHETIC_PRIVATE_VALUE")));
    let mut task = manager.launch(request(
        "chat", project.path(), "printf SYNTHETIC_; sleep 0.2; printf 'PRIVATE_VALUE\\n'",
    )).await.unwrap();
    let chunk = timeout(Duration::from_secs(3), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(chunk.bytes, b"[redacted]\n");
    let event = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    assert_eq!(fs::read(event.output_file).unwrap(), b"[redacted]\n");
}

#[tokio::test]
async fn streams_safe_text_before_newline_and_still_stops_the_process() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let mut task = manager.launch(request("chat", project.path(), "printf 'Working...'; sleep 3")).await.unwrap();
    let chunk = timeout(Duration::from_secs(2), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(chunk.bytes, b"Working...");
    assert_eq!(fs::read(&task.output_file).unwrap(), b"Working...");
    assert_eq!(manager.list("chat").await[0].phase, TaskPhase::Running);
    assert!(events.try_recv().is_err());
    manager.stop("chat", task.task_id).await.unwrap();
    assert!(timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap().status.stopped);
}

#[tokio::test]
async fn streaming_filter_keeps_secret_fragments_out_of_stream_and_file() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let mut task = manager.launch(request(
        "chat", project.path(), "printf 'safe '; sleep 0.1; printf s; sleep 0.1; printf 'k-ABCDEFGHIJKLMNOP\\n'",
    )).await.unwrap();
    let first = timeout(Duration::from_secs(3), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(first.bytes, b"safe ");
    let second = timeout(Duration::from_secs(3), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(second.bytes, b"[redacted]\n");
    let event = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    assert_eq!(fs::read(event.output_file).unwrap(), b"safe [redacted]\n");
}

#[tokio::test]
async fn streaming_filter_holds_a_marker_split_by_an_encoded_character() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let mut task = manager.launch(request(
        "chat", project.path(), "printf 'safe s'; sleep 0.1; printf '%s\\n' '%6b-ABCDEFGHIJKLMNOP'",
    )).await.unwrap();
    let first = timeout(Duration::from_secs(3), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(first.bytes, b"safe ");
    let second = timeout(Duration::from_secs(3), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(second.bytes, b"[redacted]\n");
    let event = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    assert_eq!(fs::read(event.output_file).unwrap(), b"safe [redacted]\n");
}

#[tokio::test]
async fn streams_safe_stderr_without_a_newline() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, _events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let mut task = manager.launch(request("chat", project.path(), "printf 'Waiting...' >&2; sleep 3")).await.unwrap();
    let chunk = timeout(Duration::from_secs(2), task.output.recv()).await.unwrap().unwrap();
    assert_eq!(chunk.stream, OutputStream::Stderr);
    assert_eq!(chunk.bytes, b"Waiting...");
    manager.stop("chat", task.task_id).await.unwrap();
}

#[tokio::test]
async fn streaming_filter_keeps_private_key_body_hidden() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let task = manager.launch(request(
        "chat", project.path(),
        "printf '%s\\n' 'safe' '-----BEGIN PRIVATE KEY-----' 'SYNTHETIC_KEY_BODY' '-----END PRIVATE KEY-----' 'next'",
    )).await.unwrap();
    let event = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    let text = fs::read_to_string(event.output_file).unwrap();
    assert!(!text.contains("SYNTHETIC_KEY_BODY"));
    assert_eq!(text, "safe\n[redacted]\n[redacted]\n[redacted]\nnext\n");
    assert_eq!(event.task_id, task.task_id);
}

#[tokio::test]
async fn streaming_filter_hides_multiline_bearer_and_encoded_key_body() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(TaskManager::open(
        output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender,
    ).unwrap().with_streaming_output_filter(tiller_channel::private, tiller_channel::private_safe_prefix, tiller_channel::private_may_continue, tiller_channel::private_key_boundaries));
    let task = manager.launch(request(
        "chat", project.path(),
        "printf '%s\\n' 'Bearer' 'abcdefghijklmnopqrst' '-----BEGIN%20PRIVATE%20KEY-----' 'SYNTHETIC_KEY_BODY' '-----END%20PRIVATE%20KEY-----' 'next'",
    )).await.unwrap();
    let event = timeout(Duration::from_secs(3), events.recv()).await.unwrap().unwrap();
    let text = fs::read_to_string(event.output_file).unwrap();
    assert!(!text.contains("abcdefghijklmnopqrst"));
    assert!(!text.contains("SYNTHETIC_KEY_BODY"));
    assert_eq!(text, "[redacted]\n[redacted]\n[redacted]\n[redacted]\nnext\n");
    assert_eq!(event.task_id, task.task_id);
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn reopening_preserves_completed_history_and_marks_unfinished_work_unknown() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = supervise(
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap(),
    );
    let task = manager
        .launch(request("owner", project.path(), "sleep 1; printf finished"))
        .await
        .unwrap();
    let (sender, _events) = mpsc::unbounded_channel();
    let reopened =
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
    let row = reopened.list("owner").await.pop().unwrap();
    assert_eq!(row.task_id, task.task_id);
    assert_eq!(row.phase, TaskPhase::Unknown);
    assert!(row.status.is_none());
    assert!(reopened.list("other").await.is_empty());
    timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    let (sender, _events) = mpsc::unbounded_channel();
    let reopened =
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
    let row = reopened.list("owner").await.pop().unwrap();
    assert_eq!(row.phase, TaskPhase::Exited);
    assert!(row.status.unwrap().success);
    assert_eq!(fs::read_to_string(row.output_file).unwrap(), "finished");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn missing_supervisor_receipt_does_not_report_a_successful_completion() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender)
        .unwrap()
        .with_linux_supervisor("/bin/sh", vec!["-c".into(), "exit 0".into()])
        .unwrap();
    let task = manager
        .launch(request("chat", project.path(), "true"))
        .await
        .unwrap();
    let row = timeout(Duration::from_secs(5), async {
        loop {
            let row = manager.list("chat").await.into_iter().next().unwrap();
            if row.phase == TaskPhase::Unknown {
                break row;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("missing unknown status");
    assert!(row.status.is_none());
    assert!(row.warning.as_deref().unwrap().contains("cannot confirm"));
    assert!(events.try_recv().is_err());
    assert!(manager.stop("chat", task.task_id).await.is_err());
}

#[cfg(target_os = "linux")]
fn process_is_live(pid: i32) -> bool {
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| {
            stat.rsplit_once(") ")
                .and_then(|(_, fields)| fields.chars().next())
        })
        .is_some_and(|state| !matches!(state, 'Z' | 'X'))
}

#[cfg(target_os = "macos")]
fn process_is_live(pid: i32) -> bool {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    // SAFETY: info points to writable storage of the stated size.
    let bytes = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            std::mem::size_of::<libc::proc_bsdinfo>() as i32,
        )
    };
    if bytes == std::mem::size_of::<libc::proc_bsdinfo>() as i32 {
        // SAFETY: a full-sized successful result initializes the structure.
        return unsafe { info.assume_init() }.pbi_status != libc::SZOMB;
    }
    // proc_pidinfo can stop reporting an exited child before its zombie PID is
    // reaped. Ask the system process viewer for the kernel status in that case.
    let status = std::process::Command::new("/bin/ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .expect("could not query process status");
    if status.status.success() {
        let text = std::str::from_utf8(&status.stdout).expect("invalid process status");
        if let Some(state) = text.trim().chars().next() {
            return state != 'Z';
        }
    }
    // A failed inspection is not proof of exit unless the kernel says the PID
    // no longer exists. Permission or other errors must fail the fixture.
    if unsafe { libc::kill(pid, 0) } == -1 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            return false;
        }
        panic!("Could not inspect process {pid}: {error}");
    }
    panic!("Could not inspect the live process {pid}");
}

async fn completion_for(
    events: &mut mpsc::UnboundedReceiver<CompletionEvent>,
    id: uuid::Uuid,
) -> CompletionEvent {
    timeout(Duration::from_secs(5), async {
        loop {
            let event = events.recv().await.expect("completion channel closed");
            if event.task_id == id {
                break event;
            }
        }
    })
    .await
    .expect("task did not complete")
}

#[tokio::test]
async fn stopping_one_handle_preserves_another_process_in_the_same_chat() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager =
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
    let manager = supervise(manager);
    let mut first = manager
        .launch(request(
            "chat",
            project.path(),
            "printf stopped-task; sleep 10",
        ))
        .await
        .unwrap();
    let mut second = manager.launch(request("chat", project.path(),
        "printf ready; for i in $(seq 1 100); do if test -f continue; then printf finished; exit 0; fi; sleep 0.05; done; exit 1")).await.unwrap();
    assert_eq!(
        timeout(Duration::from_secs(3), first.output.recv())
            .await
            .unwrap()
            .unwrap()
            .bytes,
        b"stopped-task"
    );
    assert_eq!(
        timeout(Duration::from_secs(3), second.output.recv())
            .await
            .unwrap()
            .unwrap()
            .bytes,
        b"ready"
    );
    manager.stop("chat", first.task_id).await.unwrap();
    assert!(
        completion_for(&mut events, first.task_id)
            .await
            .status
            .stopped
    );
    assert!(
        manager
            .list("chat")
            .await
            .iter()
            .any(|row| row.task_id == second.task_id && row.phase == TaskPhase::Running)
    );
    fs::write(project.path().join("continue"), "").unwrap();
    assert_eq!(
        timeout(Duration::from_secs(3), second.output.recv())
            .await
            .unwrap()
            .unwrap()
            .bytes,
        b"finished"
    );
    let exit = completion_for(&mut events, second.task_id).await;
    assert!(exit.status.success && !exit.status.stopped);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn real_process_lifecycle_streams_stops_descendants_and_routes_completion() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let allowed = project.path().canonicalize().unwrap();
    let permission = Arc::new(move |launch: &LaunchRequest| {
        if launch.project_dir.canonicalize().ok().as_ref() == Some(&allowed) {
            Ok(())
        } else {
            Err("project is outside this chat's command permission".into())
        }
    });
    let (event_tx, mut events) = mpsc::unbounded_channel();
    let manager = TaskManager::open(output.path(), permission, event_tx).unwrap();
    let manager = supervise(manager);

    let mut streamed = manager
        .launch(request(
            "chat-stream",
            project.path(),
            "sleep 0.1; printf 'out-one\\n'; printf 'err-one\\n' >&2; sleep 0.1; printf 'out-two\\n'",
        ))
        .await
        .unwrap();
    let stream_id = streamed.task_id;
    assert_eq!(
        manager.list("chat-stream").await[0].phase,
        TaskPhase::Starting
    );
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let first = timeout(Duration::from_secs(3), streamed.output.recv())
        .await
        .unwrap()
        .unwrap();
    match first.stream {
        OutputStream::Stdout => stdout.extend(first.bytes),
        OutputStream::Stderr => stderr.extend(first.bytes),
    }
    assert_eq!(
        manager.list("chat-stream").await[0].phase,
        TaskPhase::Running
    );
    while stdout.windows(7).all(|part| part != b"out-two") {
        let item = timeout(Duration::from_secs(3), streamed.output.recv())
            .await
            .unwrap()
            .unwrap();
        match item.stream {
            OutputStream::Stdout => stdout.extend(item.bytes),
            OutputStream::Stderr => stderr.extend(item.bytes),
        }
    }
    assert!(stdout.windows(7).any(|part| part == b"out-one"));
    assert!(stderr.windows(7).any(|part| part == b"err-one"));
    let streamed_done = completion_for(&mut events, stream_id).await;
    assert_eq!(streamed_done.chat_id, "chat-stream");
    assert!(streamed_done.status.success);
    assert_eq!(streamed_done.output_file, streamed.output_file);
    assert!(streamed_done.elapsed_ms > 0);
    assert!(
        fs::read_to_string(&streamed.output_file)
            .unwrap()
            .contains("err-one")
    );
    assert_eq!(
        fs::metadata(&streamed.output_file)
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );

    let silent = manager
        .launch(request("chat-silent", project.path(), "true"))
        .await
        .unwrap();
    let silent_done = completion_for(&mut events, silent.task_id).await;
    assert!(silent_done.status.success);
    assert_eq!(
        manager.list("chat-silent").await[0].phase,
        TaskPhase::ExitedSilent
    );

    let failed = manager
        .launch(request("chat-failure", project.path(), "exit 23"))
        .await
        .unwrap();
    let failed_done = completion_for(&mut events, failed.task_id).await;
    assert_eq!(failed_done.chat_id, "chat-failure");
    assert_eq!(failed_done.status.code, Some(23));
    assert!(!failed_done.status.success);

    let child_pid = project.path().join("child.pid");
    let cancelled = manager
        .launch(request(
            "chat-cancel",
            project.path(),
            format!("sleep 30 & echo $! > '{}'; wait", child_pid.display()),
        ))
        .await
        .unwrap();
    let pid: i32 = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(pid) = fs::read_to_string(&child_pid)
                .unwrap_or_default()
                .trim()
                .parse()
            {
                break pid;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    manager
        .stop("chat-cancel", cancelled.task_id)
        .await
        .unwrap();
    let cancelled_done = completion_for(&mut events, cancelled.task_id).await;
    assert!(cancelled_done.status.stopped);
    timeout(Duration::from_secs(2), async {
        while process_is_live(pid) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("child process survived cancellation");

    let other = manager
        .launch(request("chat-owner", project.path(), "sleep 30"))
        .await
        .unwrap();
    assert!(manager.follow("wrong-chat", other.task_id).await.is_err());
    assert!(manager.list("wrong-chat").await.is_empty());
    assert!(manager.stop("wrong-chat", other.task_id).await.is_err());
    manager.stop("chat-owner", other.task_id).await.unwrap();
    let owner_done = completion_for(&mut events, other.task_id).await;
    assert_eq!(owner_done.chat_id, "chat-owner");

    let denied = tempfile::tempdir().unwrap();
    assert!(
        manager
            .launch(request("chat-denied", denied.path(), "true"))
            .await
            .is_err()
    );
}

#[tokio::test]
async fn stopping_a_task_after_the_shell_exits_still_stops_its_child() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager =
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
    let manager = supervise(manager);
    let mut task = manager
        .launch(request(
            "chat",
            project.path(),
            "sleep 4 & printf '%s %s\\n' \"$$\" \"$!\"",
        ))
        .await
        .unwrap();
    let line = timeout(Duration::from_secs(2), task.output.recv())
        .await
        .unwrap()
        .unwrap();
    let line = std::str::from_utf8(&line.bytes).unwrap();
    let (shell, descendant) = line.trim().split_once(' ').unwrap();
    let (shell, descendant) = (shell.parse().unwrap(), descendant.parse().unwrap());
    timeout(Duration::from_secs(2), async {
        while process_is_live(shell) {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("fixture shell did not exit");
    // Let the monitor observe the shell exit before requesting cancellation.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(process_is_live(descendant));

    timeout(Duration::from_secs(1), manager.stop("chat", task.task_id))
        .await
        .expect("stop waited for the descendant to finish on its own")
        .unwrap();
    let completion = completion_for(&mut events, task.task_id).await;
    assert!(completion.status.stopped);
    assert!(!completion.status.success);
    // The kill is queued when stop sends it, and the killed sleep closes its output pipe before the kernel finishes
    // its exit, so completion can arrive while /proc still shows it running. Under a CPU-capped run this check failed
    // 16 times in 30 when it was immediate (9 Dec). The sleep would otherwise live 4 s, so dying within 2 s still
    // proves the stop killed it.
    timeout(Duration::from_secs(2), async {
        while process_is_live(descendant) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("stop did not kill the shell's child");
}

#[tokio::test]
async fn child_without_inherited_output_remains_stoppable_after_shell_exits() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager =
        TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
    let manager = supervise(manager);
    let pid_file = project.path().join("child.pid");
    let task = manager
        .launch(request(
            "chat",
            project.path(),
            format!(
                "sleep 5 >/dev/null 2>&1 & echo $! > '{}'; exit 0",
                pid_file.display()
            ),
        ))
        .await
        .unwrap();
    let pid: i32 = timeout(Duration::from_secs(3), async {
        loop {
            if let Ok(pid) = fs::read_to_string(&pid_file)
                .unwrap_or_default()
                .trim()
                .parse()
            {
                break pid;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("child did not start");
    assert!(process_is_live(pid));
    if let Ok(event) = timeout(Duration::from_millis(500), events.recv()).await {
        // Let this short-lived fixture finish before failing; it may already
        // have been reparented after the shell exited.
        let _ = timeout(Duration::from_secs(7), async {
            while process_is_live(pid) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        panic!("Task completed while its child was still running: {event:?}");
    }
    manager.stop("chat", task.task_id).await.unwrap();
    assert!(
        completion_for(&mut events, task.task_id)
            .await
            .status
            .stopped
    );
    timeout(Duration::from_secs(2), async {
        while process_is_live(pid) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("stop did not kill the child without inherited output");
}

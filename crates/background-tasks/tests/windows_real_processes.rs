#![cfg(windows)]

use std::{
    ffi::c_void,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::Arc,
    time::Duration,
};
use tiller_background_tasks::{
    LaunchRequest, OutputStream, TaskCommand, TaskManager, TaskPhase,
    windows_command::WindowsTaskCommand,
};
use tokio::{sync::mpsc, time::timeout};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
    fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
}

fn request(chat: &str, directory: &std::path::Path, script: &str) -> LaunchRequest {
    LaunchRequest {
        chat_id: chat.into(),
        project_dir: directory.into(),
        script: script.into(),
    }
}

#[tokio::test]
async fn explicit_command_preserves_windows_interpreter_arguments_and_environment() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (tx, mut events) = mpsc::unbounded_channel();
    let manager = TaskManager::open(
        output.path().join("private"),
        Arc::new(|_: &LaunchRequest| Ok(())),
        tx,
    )
    .unwrap();
    let system = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap());
    let mut command = TaskCommand::new(system.join("System32").join("cmd.exe"));
    command
        .env("TILLER_DISCARDED", "unwanted")
        .env_clear()
        .env("SystemRoot", &system)
        .env("TILLER_INCLUDED", "expected")
        .args(["/D", "/S", "/C"])
        .raw_arg("\"echo %TILLER_INCLUDED%\"");
    let mut task = manager
        .launch_command(
            request("chat-command", project.path(), "approved test"),
            command,
        )
        .await
        .unwrap();
    let chunk = timeout(Duration::from_secs(10), task.output.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(String::from_utf8_lossy(&chunk.bytes).contains("expected"));
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event.task_id, task.task_id);
    assert!(event.status.success);
}

#[test]
fn private_output_creation_is_relative_and_never_reuses_a_file() {
    use std::io::Write;
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("private");
    let guards = tiller_native_sessions::windows_private_dir::ensure_tree(&directory).unwrap();
    let parent = guards.last().unwrap();
    let name = std::ffi::OsStr::new("output.log");
    let mut file =
        tiller_native_sessions::windows_private_dir::create_new_file(parent, name).unwrap();
    file.write_all(b"retained").unwrap();
    assert_eq!(std::fs::read(directory.join(name)).unwrap(), b"retained");
    assert!(tiller_native_sessions::windows_private_dir::create_new_file(parent, name).is_err());
    assert!(
        tiller_native_sessions::windows_private_dir::create_new_file(
            parent,
            std::ffi::OsStr::new("..\\escape.log")
        )
        .is_err()
    );
    assert!(!root.path().join("escape.log").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn real_windows_tasks_stream_exit_and_stop_a_detached_child() {
    let project = tempfile::tempdir().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (tx, mut events) = mpsc::unbounded_channel();
    let manager = TaskManager::open(
        output.path().join("private"),
        Arc::new(|_: &LaunchRequest| Ok(())),
        tx,
    )
    .unwrap();

    let mut streamed = manager
        .launch(request(
            "chat-stream",
            project.path(),
            "echo hello & echo trouble 1>&2",
        ))
        .await
        .unwrap();
    let stream_id = streamed.task_id;
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    while stdout.is_empty() || stderr.is_empty() {
        let chunk = match timeout(Duration::from_secs(10), streamed.output.recv()).await {
            Ok(Ok(chunk)) => chunk,
            result => panic!(
                "Missing streamed output: {result:?}; stdout={stdout:?}, stderr={stderr:?}, task={:?}, completion={:?}, output_file={:?}",
                manager.list("chat-stream").await,
                events.try_recv(),
                std::fs::read(&streamed.output_file)
            ),
        };
        match chunk.stream {
            OutputStream::Stdout => stdout.extend(chunk.bytes),
            OutputStream::Stderr => stderr.extend(chunk.bytes),
        }
    }
    assert!(String::from_utf8_lossy(&stdout).contains("hello"));
    assert!(String::from_utf8_lossy(&stderr).contains("trouble"));
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-stream", stream_id)
    );
    assert!(event.status.success);
    assert!(event.output_file.is_file());

    let mut quoted = manager
        .launch(request(
            "chat-quoted",
            project.path(),
            r#"echo "two words" & echo second"#,
        ))
        .await
        .unwrap();
    let mut text = Vec::new();
    loop {
        match timeout(Duration::from_secs(10), quoted.output.recv()).await {
            Ok(Ok(chunk)) if chunk.stream == OutputStream::Stdout => text.extend(chunk.bytes),
            Ok(Ok(_)) => (),
            Ok(Err(_)) => break,
            Err(_) => break,
        }
        if String::from_utf8_lossy(&text).contains("second") {
            break;
        }
    }
    assert!(String::from_utf8_lossy(&text).contains("\"two words\""));
    assert!(String::from_utf8_lossy(&text).contains("second"));
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-quoted", quoted.task_id)
    );
    assert!(event.status.success);

    let silent = manager
        .launch(request("chat-silent", project.path(), "exit /b 0"))
        .await
        .unwrap();
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-silent", silent.task_id)
    );
    assert!(event.status.success);
    assert_eq!(
        manager.list("chat-silent").await[0].phase,
        TaskPhase::ExitedSilent
    );
    let failed = manager
        .launch(request("chat-failed", project.path(), "exit /b 23"))
        .await
        .unwrap();
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-failed", failed.task_id)
    );
    assert_eq!(event.status.code, Some(23));

    let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
    let script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)";
    let mut command = WindowsTaskCommand::new(node);
    command.args(["-e", script]);
    let mut task = manager
        .launch_with(
            request("chat-stop", project.path(), "node child fixture"),
            |_| command,
        )
        .await
        .unwrap();
    let line = timeout(Duration::from_secs(15), task.output.recv())
        .await
        .unwrap()
        .unwrap();
    let pid = std::str::from_utf8(&line.bytes)
        .unwrap()
        .trim()
        .parse::<u32>()
        .unwrap();
    // SAFETY: the PID belongs to the test-created descendant and access is query/synchronize only.
    let raw = unsafe { OpenProcess(0x0010_0000 | 0x1000, 0, pid) };
    assert!(!raw.is_null());
    let descendant = unsafe { OwnedHandle::from_raw_handle(raw) };
    // SAFETY: descendant is a live owned process handle.
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.as_raw_handle(), 0) },
        258
    );
    assert!(manager.stop("another-chat", task.task_id).await.is_err());
    manager.stop("chat-stop", task.task_id).await.unwrap();
    // SAFETY: descendant remains open; wait for the actual process exit.
    assert_eq!(
        unsafe { WaitForSingleObject(descendant.as_raw_handle(), 10_000) },
        0
    );
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-stop", task.task_id)
    );
    assert!(event.status.stopped && !event.status.success);

    let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
    let script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});c.unref();console.log(process.pid,c.pid);const t=setInterval(()=>{if(require('fs').existsSync('parent-exit'))clearInterval(t)},20)";
    let mut command = WindowsTaskCommand::new(node);
    command.args(["-e", script]);
    let mut task = manager
        .launch_with(
            request("chat-orphan", project.path(), "detached child fixture"),
            |_| command,
        )
        .await
        .unwrap();
    let line = timeout(Duration::from_secs(15), task.output.recv())
        .await
        .unwrap()
        .unwrap();
    let line = std::str::from_utf8(&line.bytes).unwrap();
    let (parent_pid, child_pid) = line.trim().split_once(' ').unwrap();
    let parent_pid = parent_pid.parse::<u32>().unwrap();
    let child_pid = child_pid.parse::<u32>().unwrap();
    // SAFETY: both PIDs belong to the test-created processes; these handles
    // have query and synchronize access only.
    let parent_raw = unsafe { OpenProcess(0x0010_0000 | 0x1000, 0, parent_pid) };
    let child_raw = unsafe { OpenProcess(0x0010_0000 | 0x1000, 0, child_pid) };
    assert!(!parent_raw.is_null() && !child_raw.is_null());
    let parent = unsafe { OwnedHandle::from_raw_handle(parent_raw) };
    let child = unsafe { OwnedHandle::from_raw_handle(child_raw) };
    std::fs::write(project.path().join("parent-exit"), b"").unwrap();
    // SAFETY: both owned process handles remain live through these waits.
    assert_eq!(
        unsafe { WaitForSingleObject(parent.as_raw_handle(), 10_000) },
        0
    );
    assert_eq!(
        unsafe { WaitForSingleObject(child.as_raw_handle(), 0) },
        258
    );
    assert!(
        timeout(Duration::from_millis(250), events.recv())
            .await
            .is_err()
    );
    manager.stop("chat-orphan", task.task_id).await.unwrap();
    assert_eq!(
        unsafe { WaitForSingleObject(child.as_raw_handle(), 10_000) },
        0
    );
    let event = timeout(Duration::from_secs(10), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (event.chat_id.as_str(), event.task_id),
        ("chat-orphan", task.task_id)
    );
    assert!(event.status.stopped && !event.status.success);
}

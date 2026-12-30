//! Exercise the portable file observer through the real background-task manager.
use std::{sync::Arc, time::Duration};
use tiller_background_tasks::{LaunchRequest, LaunchedTask, TaskCommand, TaskManager};
use tokio::{sync::mpsc, time::timeout};

async fn expect_output(task: &mut LaunchedTask, expected: &str) {
    timeout(Duration::from_secs(15), async {
        let mut bytes = Vec::new();
        while !String::from_utf8_lossy(&bytes).contains(expected) {
            bytes.extend(task.output.recv().await.unwrap().bytes);
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn observer_completion_and_cancellation_belong_to_the_right_chat() {
    let project = tempfile::tempdir().unwrap();
    let project_path = project.path().canonicalize().unwrap();
    let output = tempfile::tempdir().unwrap();
    let (sender, mut events) = mpsc::unbounded_channel();
    let manager = TaskManager::open(
        output.path().join("private"),
        Arc::new(|_: &LaunchRequest| Ok(())),
        sender,
    )
    .unwrap();
    std::fs::write(project_path.join("ready.txt"), b"ready").unwrap();
    let make_command = |name: &str| {
        let mut command = TaskCommand::new(env!("CARGO_BIN_EXE_watch-worker"));
        command
            .arg(&project_path)
            .arg(name)
            .args(["1", "30"])
            .env_clear();
        #[cfg(windows)]
        if let Some(root) = std::env::var_os("SystemRoot") {
            command.env("SystemRoot", root);
        }
        command
    };
    let request = |chat: &str| LaunchRequest {
        chat_id: chat.into(),
        project_dir: project_path.clone(),
        script: "Observe a project file".into(),
    };
    let mut ready = manager
        .launch_command(request("chat-ready"), make_command("ready.txt"))
        .await
        .unwrap();
    expect_output(&mut ready, "Watching ready.txt").await;
    let event = timeout(Duration::from_secs(15), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (&event.chat_id, event.task_id),
        (&"chat-ready".to_owned(), ready.task_id)
    );
    assert!(event.status.success);
    assert!(
        std::fs::read_to_string(&event.output_file)
            .unwrap()
            .contains("Source modification time:")
    );

    let mut pending = manager
        .launch_command(request("chat-waiting"), make_command("later.txt"))
        .await
        .unwrap();
    expect_output(&mut pending, "Watching later.txt").await;
    assert!(manager.stop("chat-ready", pending.task_id).await.is_err());
    manager.stop("chat-waiting", pending.task_id).await.unwrap();
    let event = timeout(Duration::from_secs(15), events.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (&event.chat_id, event.task_id),
        (&"chat-waiting".to_owned(), pending.task_id)
    );
    assert!(event.status.stopped);
}

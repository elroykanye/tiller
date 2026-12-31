use std::sync::Arc;
use tiller_core::{Chat, Workbench, store};
use tiller_providers::PiRuntime;
use tiller_server::Runner;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

async fn get(address: std::net::SocketAddr, path: &str) -> String {
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    String::from_utf8(response).unwrap()
}

#[cfg(all(target_os = "linux", feature = "test-supervisor"))]
async fn post(address: std::net::SocketAddr, path: &str, body: &str) -> String {
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream.write_all(format!(
        "POST {path} HTTP/1.1\r\nHost: localhost\r\nOrigin: tiller://app\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()
    ).as_bytes()).await.unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    String::from_utf8(response).unwrap()
}

#[cfg(all(target_os = "linux", feature = "test-supervisor"))]
#[tokio::test]
async fn supervised_watch_is_listed_only_for_its_owning_chat() {
    let runtime = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    std::fs::write(project.path().join("ready.txt"), b"ready").unwrap();
    let chats: Vec<Chat> = ["owner", "other"]
        .into_iter()
        .map(|id| {
            serde_json::from_value(serde_json::json!({
        "id": id, "title": id, "model": "GPT", "busy": false, "messages": [], "project_id": "p"
    })).unwrap()
        })
        .collect();
    let project_record = serde_json::from_value(serde_json::json!({
        "id": "p", "name": "fixture", "root": project.path().canonicalize().unwrap(), "check": ""
    }))
    .unwrap();
    store(
        &runtime.path().join("state.json"),
        &Workbench {
            chats,
            projects: vec![project_record],
            ..Workbench::default()
        },
    )
    .unwrap();
    let pi = PiRuntime {
        node: "/missing/node".into(),
        cli: "/missing/pi".into(),
        sdk: "/missing/sdk".into(),
        claude_bridge: "/missing/bridge".into(),
    };
    let helper = std::env::var_os("TILLER_TEST_BACKGROUND_SUPERVISOR").expect("hosted test helper");
    let runner = Arc::new(
        Runner::open_with_pi_and_task_supervisor(
            runtime.path(),
            "tiller://app".into(),
            Some(pi),
            Some(helper.into()),
        )
        .unwrap(),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, runner.router()).await.unwrap() });
    let response = post(
        address,
        "/api/chats/owner/background",
        r#"{"action":"watch","path":"ready.txt","timeout_seconds":5,"interval_seconds":1}"#,
    )
    .await;
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.contains("\"task_id\""), "{response}");
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let response = get(address, "/api/chats/owner/background").await;
            if response.contains("\"phase\":\"exited\"")
                || response.contains("\"phase\":\"exited_silent\"")
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("supervised watch did not complete");
    let other = get(address, "/api/chats/other/background").await;
    assert!(other.contains("\"tasks\":[]"), "{other}");
    server.abort();
}

#[tokio::test]
async fn background_list_distinguishes_unknown_chat_from_empty_known_chat() {
    let runtime = tempfile::tempdir().unwrap();
    let chat: Chat = serde_json::from_value(serde_json::json!({
        "id": "known-chat", "title": "Known", "model": "GPT", "busy": false, "messages": []
    }))
    .unwrap();
    store(
        &runtime.path().join("state.json"),
        &Workbench {
            chats: vec![chat],
            ..Workbench::default()
        },
    )
    .unwrap();
    let pi = PiRuntime {
        node: "/missing/node".into(),
        cli: "/missing/pi".into(),
        sdk: "/missing/sdk".into(),
        claude_bridge: "/missing/bridge".into(),
    };
    let runner =
        Arc::new(Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = runner.router();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let known = get(address, "/api/chats/known-chat/background").await;
    assert!(known.starts_with("HTTP/1.1 200"), "{known}");
    assert!(known.contains("\"tasks\":[]"), "{known}");
    let unknown = get(address, "/api/chats/unknown-chat/background").await;
    assert!(unknown.starts_with("HTTP/1.1 404"), "{unknown}");
    server.abort();
}

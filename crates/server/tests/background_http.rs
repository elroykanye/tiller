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

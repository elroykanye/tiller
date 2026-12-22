use tiller_providers::PiRuntime;
use tiller_server::Runner;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn coverage_is_available_to_the_desktop_before_export() {
    let runtime = tempfile::tempdir().unwrap();
    let pi = PiRuntime {
        node: "/missing/node".into(),
        cli: "/missing/pi".into(),
        sdk: "/missing/sdk".into(),
        claude_bridge: "/missing/bridge".into(),
    };
    let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, runner.router()).await.unwrap() });
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream.write_all(b"GET /api/workspace/backup/coverage HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await.unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    let response = String::from_utf8(response).unwrap();
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("HTTP/1.1 200"), "{headers}: {body}");
    let coverage: serde_json::Value = serde_json::from_str(body).unwrap();
    let excluded = coverage["excluded"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    for word in [
        "Pi native",
        "notebooks",
        "schedules",
        "connector",
        "project files",
        "filesystem grants",
    ] {
        assert!(excluded.contains(word), "missing {word}: {excluded}");
    }
    assert_eq!(coverage["format"], "tiller-workspace");
    assert_eq!(coverage["version"], 1);
    server.abort();
}

async fn request(
    address: std::net::SocketAddr,
    method: &str,
    path: &str,
    body: &str,
) -> (u16, serde_json::Value) {
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream.write_all(format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nOrigin: tiller://app\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
    let mut response = Vec::new();
    stream.read_to_end(&mut response).await.unwrap();
    let response = String::from_utf8(response).unwrap();
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, serde_json::from_str(body).unwrap())
}

#[tokio::test]
async fn retrying_a_confirmed_preview_does_not_import_a_second_copy() {
    let runtime = tempfile::tempdir().unwrap();
    let pi = PiRuntime {
        node: "/missing/node".into(),
        cli: "/missing/pi".into(),
        sdk: "/missing/sdk".into(),
        claude_bridge: "/missing/bridge".into(),
    };
    let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, runner.router()).await.unwrap() });
    let backup = serde_json::json!({"projects":[],"chats":[{"id":"source","title":"Imported once","model":"GPT","busy":false,"messages":[]}],"runs":[]}).to_string();
    let (status, preview) =
        request(address, "POST", "/api/workspace/backup/preview", &backup).await;
    assert_eq!(status, 200, "{preview}");
    let confirm = serde_json::json!({"token":preview["token"]}).to_string();
    let (first_status, first) =
        request(address, "POST", "/api/workspace/backup/confirm", &confirm).await;
    let (second_status, second) =
        request(address, "POST", "/api/workspace/backup/confirm", &confirm).await;
    assert_eq!((first_status, second_status), (200, 200));
    assert_eq!(first, second);
    let (_, state) = request(address, "GET", "/api/state", "").await;
    assert_eq!(
        state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["title"] == "Imported once")
            .count(),
        1
    );
    server.abort();
}

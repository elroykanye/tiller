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

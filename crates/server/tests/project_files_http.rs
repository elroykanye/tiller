use std::fs;
use tiller_core::{Project, Workbench, store};
use tiller_server::Runner;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[tokio::test]
async fn file_list_reports_when_its_four_thousand_entries_are_incomplete() {
    let runtime = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    for i in 0..4107 {
        fs::write(project.path().join(format!("file-{i:04}.txt")), "x").unwrap();
    }
    let project_record: Project = serde_json::from_value(serde_json::json!({
        "id":"project", "name":"fixture", "root":project.path(), "check":""
    }))
    .unwrap();
    store(
        &runtime.path().join("state.json"),
        &Workbench {
            projects: vec![project_record],
            ..Workbench::default()
        },
    )
    .unwrap();
    let runner = Runner::open(runtime.path(), "http://127.0.0.1".into()).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, runner.router()).await.unwrap() });
    async fn files(address: std::net::SocketAddr) -> serde_json::Value {
        let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
        stream.write_all(b"GET /api/projects/project/files HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await.unwrap();
        let mut response = Vec::new();
        stream.read_to_end(&mut response).await.unwrap();
        let response = String::from_utf8(response).unwrap();
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        assert!(headers.starts_with("HTTP/1.1 200"), "{headers}: {body}");
        serde_json::from_str(body).unwrap()
    }
    let value = files(address).await;
    assert_eq!(value["paths"].as_array().unwrap().len(), 4000);
    assert_eq!(
        value["truncated"], true,
        "the client must be told the list is partial"
    );
    for i in 4000..4107 {
        fs::remove_file(project.path().join(format!("file-{i:04}.txt"))).unwrap();
    }
    let exact = files(address).await;
    assert_eq!(exact["paths"].as_array().unwrap().len(), 4000);
    assert_eq!(
        exact["truncated"], false,
        "an exact-size complete listing is not truncated"
    );
    assert_eq!(exact["incomplete"], false);
    server.abort();
}

mod key_broker;

#[tokio::test]
async fn rejects_wrong_nonce_and_delivers_once() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let dir = tempfile::tempdir().unwrap();
    let broker = key_broker::key_broker(dir.path(), "synthetic-value".into()).unwrap();
    #[cfg(unix)]
    async fn connect(path: &std::path::Path) -> std::io::Result<tokio::net::UnixStream> {
        tokio::net::UnixStream::connect(path).await
    }
    #[cfg(windows)]
    async fn connect(
        path: &std::path::Path,
    ) -> std::io::Result<tiller_native_sessions::windows_pipe::ClientStream> {
        tiller_native_sessions::windows_pipe::connect(path).await
    }
    let mut wrong = connect(&broker.path).await.unwrap();
    wrong.write_all(b"wrong\n").await.unwrap();
    let mut rejected = String::new();
    wrong.read_to_string(&mut rejected).await.unwrap();
    assert!(rejected.is_empty());
    let mut right = connect(&broker.path).await.unwrap();
    right
        .write_all(format!("{}\n", broker.nonce).as_bytes())
        .await
        .unwrap();
    let mut result = String::new();
    right.read_to_string(&mut result).await.unwrap();
    assert_eq!(result, "synthetic-value");
    assert_eq!(
        std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().is_file())
            .count(),
        0
    );
}

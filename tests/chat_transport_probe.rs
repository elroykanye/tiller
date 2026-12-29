mod transport;

#[tokio::test]
async fn per_turn_transport_serves_multiple_connections() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = transport::Listener::open().unwrap();
    for byte in [b'a', b'b'] {
        let address = listener.path.clone();
        let client = tokio::spawn(async move {
            #[cfg(unix)]
            let mut stream = tokio::net::UnixStream::connect(address).await.unwrap();
            #[cfg(windows)]
            let mut stream = tiller_native_sessions::windows_pipe::connect(&address)
                .await
                .unwrap();
            stream.write_all(&[byte]).await.unwrap();
            let mut reply = [0u8; 1];
            stream.read_exact(&mut reply).await.unwrap();
            assert_eq!(reply[0], byte + 1);
        });
        let mut server = listener.accept().await.unwrap();
        let mut input = [0u8; 1];
        server.read_exact(&mut input).await.unwrap();
        server.write_all(&[input[0] + 1]).await.unwrap();
        client.await.unwrap();
    }
}

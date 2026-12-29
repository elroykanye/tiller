//! One-use in-memory delivery of connector values to a Pi child.
use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub(super) struct KeyBroker {
    pub(super) path: PathBuf,
    pub(super) nonce: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for KeyBroker {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) fn key_broker(directory: &Path, data: String) -> io::Result<KeyBroker> {
    #[cfg(unix)]
    let path = directory.join("keys.sock");
    #[cfg(unix)]
    let listener = tokio::net::UnixListener::bind(&path)?;
    #[cfg(windows)]
    let path = {
        let _ = directory;
        PathBuf::from(format!(
            r"\\.\pipe\tiller-connector-{}",
            uuid::Uuid::new_v4().simple()
        ))
    };
    #[cfg(windows)]
    let listener = tiller_native_sessions::windows_pipe::bind(&path)?;
    let nonce = uuid::Uuid::new_v4().to_string();
    let expected = nonce.clone();
    let task = tokio::spawn(async move {
        let _ = tokio::time::timeout(Duration::from_secs(180), async move {
            loop {
                #[cfg(unix)]
                let mut stream = match listener.accept().await {
                    Ok((stream, _)) => stream,
                    Err(_) => break,
                };
                #[cfg(windows)]
                let mut stream = match tiller_native_sessions::windows_pipe::accept(&listener).await
                {
                    Ok(stream) => stream,
                    Err(_) => break,
                };
                let mut bytes = [0u8; 64];
                let ok = tokio::time::timeout(Duration::from_secs(2), async {
                    let mut used = 0;
                    while used < bytes.len() {
                        if stream.read(&mut bytes[used..used + 1]).await? == 0 {
                            break;
                        }
                        used += 1;
                        if bytes[used - 1] == b'\n' {
                            break;
                        }
                    }
                    Ok::<usize, io::Error>(used)
                })
                .await;
                if matches!(ok, Ok(Ok(n)) if n == expected.len()+1)
                    && bytes.get(expected.len()) == Some(&b'\n')
                    && bytes.get(..expected.len()) == Some(expected.as_bytes())
                {
                    let _ = stream.write_all(data.as_bytes()).await;
                    let _ = stream.shutdown().await;
                    break;
                }
            }
        })
        .await;
    });
    Ok(KeyBroker { path, nonce, task })
}

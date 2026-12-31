//! A private, per-turn endpoint for chat workflow requests.
use std::{io, path::PathBuf};

#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};

pub(super) struct Listener {
    _directory: tempfile::TempDir,
    pub(super) path: PathBuf,
    #[cfg(unix)]
    listener: UnixListener,
    #[cfg(windows)]
    listener: tiller_native_sessions::windows_pipe::Listener,
}

impl Listener {
    pub(super) fn open() -> io::Result<Self> {
        let directory = tempfile::Builder::new().prefix("tiller-chat-").tempdir()?;
        #[cfg(unix)]
        let path = directory.path().join("workflow.sock");
        #[cfg(unix)]
        let listener = UnixListener::bind(&path)?;
        // The random address is a per-turn capability. The pipe also rejects
        // remote clients and uses Tiller's user-only security descriptor.
        #[cfg(windows)]
        let path = PathBuf::from(format!(
            r"\\.\pipe\tiller-chat-{}",
            uuid::Uuid::new_v4().simple()
        ));
        #[cfg(windows)]
        let listener = tiller_native_sessions::windows_pipe::bind(&path)?;
        Ok(Self {
            _directory: directory,
            path,
            listener,
        })
    }

    #[cfg(unix)]
    pub(super) async fn accept(&self) -> io::Result<UnixStream> {
        self.listener.accept().await.map(|(stream, _)| stream)
    }

    #[cfg(windows)]
    pub(super) async fn accept(
        &self,
    ) -> io::Result<tiller_native_sessions::windows_pipe::ServerStream> {
        tiller_native_sessions::windows_pipe::accept(&self.listener).await
    }
}

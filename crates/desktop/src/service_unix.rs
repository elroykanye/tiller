//! Unix-domain transport and peer authentication for the local desktop service.
use std::{
    fs, io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};
use tokio::net::{UnixListener, UnixStream};

pub(super) type Stream = UnixStream;

pub(super) fn endpoint(profile: &Path) -> PathBuf {
    profile.join(super::SOCKET)
}

pub(super) fn bind(socket: &Path) -> io::Result<UnixListener> {
    if socket.try_exists()? {
        fs::remove_file(socket)?;
    }
    let listener = UnixListener::bind(socket)?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

pub(super) async fn accept(listener: &UnixListener) -> io::Result<UnixStream> {
    listener.accept().await.map(|(stream, _)| stream)
}

pub(super) async fn connect(socket: &Path) -> io::Result<UnixStream> {
    UnixStream::connect(socket).await
}

#[cfg(target_os = "linux")]
pub(super) fn same_binary(stream: &UnixStream) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    let pid = stream
        .peer_cred()?
        .pid()
        .ok_or_else(|| io::Error::other("Missing peer identity"))?;
    let peer = fs::metadata(format!("/proc/{pid}/exe"))?;
    let this = fs::metadata("/proc/self/exe")?;
    Ok(this.dev() == peer.dev() && this.ino() == peer.ino())
}

#[cfg(target_os = "macos")]
pub(super) fn same_binary(stream: &UnixStream) -> io::Result<bool> {
    super::super::macos_peer::same_binary(stream)
}

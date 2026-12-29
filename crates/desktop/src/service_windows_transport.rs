//! Windows local pipe transport. Peer authentication is a separate required
//! step before this transport can be connected to the desktop service.
use std::{
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tiller_native_sessions::windows_private_dir;
use tokio::{
    net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions},
    sync::Mutex,
};

const ERROR_PIPE_BUSY: i32 = 231;

pub(super) type ClientStream = NamedPipeClient;
pub(super) type ServerStream = NamedPipeServer;

pub(super) struct Listener {
    address: PathBuf,
    next: Mutex<NamedPipeServer>,
}

pub(super) fn endpoint(profile: &Path) -> io::Result<PathBuf> {
    let profile = std::path::absolute(profile)?;
    let (volume, file) = windows_private_dir::directory_identity(&profile)?;
    Ok(PathBuf::from(format!(
        r"\\.\pipe\Tiller-desktop-v1-{volume:08x}-{file:016x}"
    )))
}

fn new_pipe(address: &Path, first: bool) -> io::Result<NamedPipeServer> {
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        .reject_remote_clients(true);
    windows_private_dir::with_user_only_security_attributes(|attributes| {
        // SAFETY: the descriptor and attributes remain live until creation returns.
        unsafe {
            options.create_with_security_attributes_raw(
                address,
                (attributes as *const _ as *mut std::ffi::c_void),
            )
        }
    })
}

pub(super) fn bind(address: &Path) -> io::Result<Listener> {
    Ok(Listener {
        address: address.to_path_buf(),
        next: Mutex::new(new_pipe(address, true)?),
    })
}

pub(super) async fn accept(listener: &Listener) -> io::Result<ServerStream> {
    let mut next = listener.next.lock().await;
    next.connect().await?;
    let successor = new_pipe(&listener.address, false)?;
    Ok(std::mem::replace(&mut *next, successor))
}

pub(super) async fn connect(address: &Path) -> io::Result<ClientStream> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        match ClientOptions::new().open(address) {
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "The Tiller service is busy.",
                    ));
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            result => return result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn private_pipe_accepts_successive_connections_and_rejects_a_second_owner() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let profile = root.path().join("profile");
            let _guards = windows_private_dir::ensure_tree(&profile).unwrap();
            let address = endpoint(&profile).unwrap();
            assert_eq!(address, endpoint(&profile).unwrap());
            let listener = bind(&address).unwrap();
            assert!(bind(&address).is_err());
            for message in [b"first".as_slice(), b"second".as_slice()] {
                let mut client = connect(&address).await.unwrap();
                let mut server = accept(&listener).await.unwrap();
                client.write_all(message).await.unwrap();
                let mut received = vec![0; message.len()];
                server.read_exact(&mut received).await.unwrap();
                assert_eq!(received, message);
            }
        });
    }

    #[test]
    fn connects_from_another_process() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let profile = root.path().join("profile");
            let _guards = windows_private_dir::ensure_tree(&profile).unwrap();
            let address = endpoint(&profile).unwrap();
            let listener = bind(&address).unwrap();
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "transport::tests::pipe_client_fixture",
                    "--nocapture",
                ])
                .env("TILLER_PIPE_FIXTURE_ADDRESS", &address)
                .spawn()
                .unwrap();
            let result = tokio::time::timeout(Duration::from_secs(15), async {
                let mut server = accept(&listener).await?;
                let mut message = [0; 5];
                server.read_exact(&mut message).await?;
                Ok::<_, io::Error>(message)
            })
            .await;
            if result.is_err() {
                let _ = child.kill();
            }
            let status = child.wait().unwrap();
            assert_eq!(result.unwrap().unwrap(), *b"hello");
            assert!(status.success());
        });
    }

    #[test]
    fn pipe_client_fixture() {
        let Some(address) = std::env::var_os("TILLER_PIPE_FIXTURE_ADDRESS") else {
            return;
        };
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let mut client = connect(Path::new(&address)).await.unwrap();
            client.write_all(b"hello").await.unwrap();
        });
    }
}

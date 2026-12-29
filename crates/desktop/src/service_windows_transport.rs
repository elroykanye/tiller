//! Windows local pipe transport with kernel-backed peer image checks.
use std::{
    ffi::c_void,
    io,
    os::windows::io::{AsRawHandle, OwnedHandle},
    path::{Path, PathBuf},
    time::Duration,
};
use tiller_native_sessions::windows_private_dir;
use tokio::{
    net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions},
    sync::Mutex,
};

const ERROR_PIPE_BUSY: i32 = 231;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetNamedPipeClientProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
    fn GetNamedPipeServerProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
}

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

fn authenticate(handle: *mut c_void, server: bool) -> io::Result<Option<OwnedHandle>> {
    let query = |pid: &mut u32| {
        // SAFETY: the pipe handle is live and pid is writable.
        let ok = unsafe {
            if server {
                GetNamedPipeServerProcessId(handle, pid)
            } else {
                GetNamedPipeClientProcessId(handle, pid)
            }
        };
        if ok == 0 || *pid == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    };
    let mut first = 0;
    query(&mut first)?;
    let process = tiller_native_sessions::windows_process_identity::matching_process(first)?;
    let mut second = 0;
    query(&mut second)?;
    Ok(if first == second { process } else { None })
}

pub(super) fn authenticate_client(stream: &ServerStream) -> io::Result<Option<OwnedHandle>> {
    authenticate(stream.as_raw_handle(), false)
}

pub(super) fn authenticate_server(stream: &ClientStream) -> io::Result<Option<OwnedHandle>> {
    authenticate(stream.as_raw_handle(), true)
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
                let _server_peer = authenticate_server(&client).unwrap().unwrap();
                let _client_peer = authenticate_client(&server).unwrap().unwrap();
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
                let _peer = authenticate_client(&server)?.ok_or_else(|| {
                    io::Error::new(io::ErrorKind::PermissionDenied, "Wrong pipe client")
                })?;
                let mut message = [0; 5];
                server.read_exact(&mut message).await?;
                server.write_all(b"ok").await?;
                Ok::<_, io::Error>(message)
            })
            .await;
            if !matches!(&result, Ok(Ok(_))) {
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
            let _peer = authenticate_server(&client).unwrap().unwrap();
            client.write_all(b"hello").await.unwrap();
            let mut reply = [0; 2];
            client.read_exact(&mut reply).await.unwrap();
            assert_eq!(reply, *b"ok");
        });
    }

    #[test]
    fn rejects_a_client_running_a_different_executable() {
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
            let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join("System32/WindowsPowerShell/v1.0/powershell.exe");
            let script = "$p = [IO.Pipes.NamedPipeClientStream]::new('.', $env:TILLER_PIPE_FIXTURE_NAME, [IO.Pipes.PipeDirection]::InOut); $p.Connect(10000); [void]$p.ReadByte(); $p.Dispose()";
            let mut child = std::process::Command::new(powershell)
                .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script])
                .env("TILLER_PIPE_FIXTURE_NAME", address.file_name().unwrap())
                .spawn()
                .unwrap();
            let result = tokio::time::timeout(Duration::from_secs(15), async {
                let mut server = accept(&listener).await?;
                let peer = authenticate_client(&server)?;
                server.write_all(b"x").await?;
                Ok::<_, io::Error>(peer.is_none())
            }).await;
            if !matches!(&result, Ok(Ok(_))) {
                let _ = child.kill();
            }
            let status = child.wait().unwrap();
            assert!(result.unwrap().unwrap());
            assert!(status.success());
        });
    }

    #[test]
    fn rejects_a_server_running_a_different_executable() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let profile = root.path().join("profile");
            let _guards = windows_private_dir::ensure_tree(&profile).unwrap();
            let address = endpoint(&profile).unwrap();
            let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
                .join("System32/WindowsPowerShell/v1.0/powershell.exe");
            let script = "$p = [IO.Pipes.NamedPipeServerStream]::new($env:TILLER_PIPE_FIXTURE_NAME, [IO.Pipes.PipeDirection]::InOut); $p.WaitForConnection(); [void]$p.ReadByte(); $p.Dispose()";
            let mut child = std::process::Command::new(powershell)
                .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script])
                .env("TILLER_PIPE_FIXTURE_NAME", address.file_name().unwrap())
                .spawn()
                .unwrap();
            let result = tokio::time::timeout(Duration::from_secs(15), async {
                let mut client = loop {
                    match connect(&address).await {
                        Ok(client) => break client,
                        Err(error) if error.kind() == io::ErrorKind::NotFound => {
                            tokio::time::sleep(Duration::from_millis(25)).await;
                        }
                        Err(error) => return Err(error),
                    }
                };
                let peer = authenticate_server(&client)?;
                client.write_all(b"x").await?;
                Ok::<_, io::Error>(peer.is_none())
            }).await;
            if !matches!(&result, Ok(Ok(_))) {
                let _ = child.kill();
            }
            let status = child.wait().unwrap();
            assert!(result.unwrap().unwrap());
            assert!(status.success());
        });
    }
}

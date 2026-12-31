//! Desktop endpoint built on the shared private Windows pipe transport.
#[cfg(test)]
use std::time::Duration;
use std::{
    io,
    path::{Path, PathBuf},
};
pub(super) use tiller_native_sessions::windows_pipe::{
    accept, authenticate_client, authenticate_server, bind, connect,
};
use tiller_native_sessions::windows_private_dir;

pub(super) fn endpoint(profile: &Path) -> io::Result<PathBuf> {
    let profile = std::path::absolute(profile)?;
    let key = windows_private_dir::directory_endpoint_key(&profile)?;
    Ok(PathBuf::from(format!(r"\\.\pipe\Tiller-desktop-v1-{key}")))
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
            assert_eq!(address, endpoint(&profile.canonicalize().unwrap()).unwrap());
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
                .arg("--exact")
                .arg(format!(
                    "{}::pipe_client_fixture",
                    module_path!()
                        .split_once("::")
                        .expect("nested test module")
                        .1
                ))
                .arg("--nocapture")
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

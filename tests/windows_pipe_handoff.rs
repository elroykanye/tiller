//! Test whether Node can hand its connected pipe to a native verifier on Windows.
use std::{
    error::Error, ffi::c_void, os::windows::io::BorrowedHandle, path::PathBuf, time::Duration,
};
use tiller_native_sessions::{windows_pipe, windows_private_dir};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetStdHandle(which: u32) -> *mut c_void;
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--internal-verify-native-server"))
    {
        const STD_INPUT_HANDLE: u32 = -10i32 as u32;
        // SAFETY: Windows returns the process's live standard input handle.
        let raw = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
        if raw.is_null() || raw as isize == -1 {
            return Err("No inherited pipe handle".into());
        }
        // SAFETY: the handle is borrowed and stays live through authentication.
        let handle = unsafe { BorrowedHandle::borrow_raw(raw) };
        let _peer = windows_pipe::authenticate_server_handle(handle)?.ok_or("Wrong pipe server")?;
        return Ok(());
    }
    let temp = tempfile::tempdir()?;
    let profile = temp.path().join("profile");
    let _guards = windows_private_dir::ensure_tree(&profile)?;
    let key = windows_private_dir::directory_endpoint_key(&profile)?;
    let address = PathBuf::from(format!(r"\\.\pipe\Tiller-handoff-proof-{key}"));
    let listener = windows_pipe::bind(&address)?;
    let node = std::env::var_os("TILLER_HANDOFF_NODE").ok_or("Missing Node fixture")?;
    let script = r#"
      const {pathToFileURL}=require('node:url');
      (async()=>{
        const bad=process.env.TILLER_EXPECT_BAD_SERVER==='1';
        const {openNativePipe}=await import(pathToFileURL(process.env.TILLER_NATIVE_PIPE_MODULE));
        try {
          const socket=await openNativePipe('unused','service');
          if(bad){socket.end('unexpected data');process.exitCode=2;return;}
          socket.on('data',()=>socket.end()); socket.on('error',e=>{console.error(e.message);process.exitCode=1;});
          socket.write('hello');
        } catch(e) { if(!bad){console.error(e.message);process.exitCode=1;} }
      })().catch(e=>{console.error(e.message);process.exitCode=1;});
    "#;
    let mut command = tokio::process::Command::new(&node);
    command
        .args(["-e", script])
        .env("TILLER_NATIVE_SERVICE_PIPE", &address)
        .env("TILLER_NATIVE_IDENTITY_HELPER", std::env::current_exe()?)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let child = command.spawn()?;
    let node_pid = child.id().ok_or("Node fixture PID is unavailable")?;
    let mut server =
        tokio::time::timeout(Duration::from_secs(15), windows_pipe::accept(&listener)).await??;
    if windows_pipe::client_process_id(&server)? != node_pid {
        return Err("The pipe did not identify the originating Node process".into());
    }
    let (_client_guard, start) =
        tiller_native_sessions::windows_process_identity::guard_process(node_pid)?;
    if start != tiller_native_sessions::process_identity::start(node_pid)? {
        return Err("The pipe client creation identity changed".into());
    }
    let mut message = [0; 5];
    tokio::time::timeout(Duration::from_secs(10), server.read_exact(&mut message)).await??;
    if &message != b"hello" {
        return Err("Unexpected native pipe message".into());
    }
    server.write_all(b"ok").await?;
    let output = tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await??;
    drop(server);
    if !output.status.success() {
        return Err(format!(
            "Node could not hand the connected pipe to the verifier: {}",
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    let fake_name = format!("Tiller-handoff-fake-{key}");
    let fake_address = format!(r"\\.\pipe\{fake_name}");
    let powershell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("Missing system root")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let fake_script = "$p = [IO.Pipes.NamedPipeServerStream]::new($env:TILLER_FAKE_PIPE, [IO.Pipes.PipeDirection]::InOut); [Console]::Out.WriteLine('ready'); $p.WaitForConnection(); $b=$p.ReadByte(); $p.Dispose(); if($b -ge 0){exit 9}";
    let mut fake = tokio::process::Command::new(powershell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            fake_script,
        ])
        .env("TILLER_FAKE_PIPE", &fake_name)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut ready = String::new();
    let mut fake_stdout = BufReader::new(fake.stdout.take().ok_or("Missing fake server output")?);
    tokio::time::timeout(Duration::from_secs(15), fake_stdout.read_line(&mut ready)).await??;
    if ready.trim() != "ready" {
        return Err("Fake server did not start".into());
    }
    let mut rejected = tokio::process::Command::new(node);
    rejected
        .args(["-e", script])
        .env("TILLER_NATIVE_SERVICE_PIPE", fake_address)
        .env("TILLER_NATIVE_IDENTITY_HELPER", std::env::current_exe()?)
        .env("TILLER_EXPECT_BAD_SERVER", "1")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let output = tokio::time::timeout(Duration::from_secs(15), rejected.output()).await??;
    if !output.status.success() {
        return Err(format!(
            "Wrong server was not rejected: {}",
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    let status = tokio::time::timeout(Duration::from_secs(15), fake.wait()).await??;
    if !status.success() {
        return Err("An untrusted server received native session data".into());
    }
    println!("The real server was authenticated and an impostor received no session data.");
    Ok(())
}

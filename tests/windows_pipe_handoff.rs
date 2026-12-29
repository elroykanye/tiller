//! Test whether Node can hand its connected pipe to a native verifier on Windows.
use std::{
    error::Error, ffi::c_void, os::windows::io::BorrowedHandle, path::PathBuf, time::Duration,
};
use tiller_native_sessions::{windows_pipe, windows_private_dir};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetStdHandle(which: u32) -> *mut c_void;
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--verify-stdin")) {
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
      const net=require('node:net'); const {spawn}=require('node:child_process');
      const socket=net.createConnection(process.argv[1]);
      socket.on('error', e=>{ console.error(e.message); process.exitCode=1; });
      socket.on('connect',()=>{
        try {
          const verifier=spawn(process.argv[2],['--verify-stdin'],{stdio:[socket,'ignore','pipe']});
          let problem=''; verifier.stderr.on('data', data=>{problem+=data;});
          const timer=setTimeout(()=>verifier.kill(),5000); timer.unref();
          verifier.on('error',e=>{console.error(e.message);process.exitCode=2;socket.end();});
          verifier.on('exit',code=>{
            clearTimeout(timer);
            if(code!==0) { console.error(problem || `verifier exited ${code}`); process.exitCode=2; }
            socket.end();
          });
        } catch(e) { console.error(e.message); process.exitCode=3; socket.end(); }
      });
    "#;
    let mut command = tokio::process::Command::new(node);
    command
        .args(["-e", script])
        .arg(&address)
        .arg(std::env::current_exe()?)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let child = command.spawn()?;
    let server =
        tokio::time::timeout(Duration::from_secs(15), windows_pipe::accept(&listener)).await??;
    let output = tokio::time::timeout(Duration::from_secs(15), child.wait_with_output()).await??;
    drop(server);
    if !output.status.success() {
        return Err(format!(
            "Node could not hand the connected pipe to the verifier: {}",
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    println!("Node handed its connected pipe to the authenticated server verifier.");
    Ok(())
}

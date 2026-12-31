//! Check whether a lock acquired in a child survives on Node's inherited file handle.
use std::{
    error::Error,
    ffi::c_void,
    fs::{File, OpenOptions},
    mem::ManuallyDrop,
    os::windows::io::FromRawHandle,
    time::Duration,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetStdHandle(which: u32) -> *mut c_void;
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--lock-stdin")) {
        // SAFETY: Windows returns this child process's inherited standard input handle.
        let raw = unsafe { GetStdHandle(-10i32 as u32) };
        if raw.is_null() || raw as isize == -1 {
            return Err("No inherited file handle".into());
        }
        // SAFETY: this process owns its standard handle; it remains open until process exit.
        let file = ManuallyDrop::new(unsafe { File::from_raw_handle(raw) });
        file.try_lock()
            .map_err(|e| format!("Could not acquire inherited lock: {e:?}"))?;
        return Ok(());
    }
    let temp = tempfile::tempdir()?;
    let lock_path = temp.path().join("writer.lock");
    let node = std::env::var_os("TILLER_HANDOFF_NODE").ok_or("Missing Node fixture")?;
    let script = r#"
      const fs=require('node:fs');const {spawn}=require('node:child_process');
      const fd=fs.openSync(process.env.TILLER_LOCK_PATH,'w+');
      const helper=spawn(process.env.TILLER_LOCK_HELPER,['--lock-stdin'],{stdio:[fd,'ignore','pipe']});
      let problem=''; helper.stderr.on('data',data=>problem+=data);
      helper.on('error',e=>{console.error(e.message);process.exitCode=1;fs.closeSync(fd);});
      helper.on('exit',code=>{
        if(code!==0){console.error(problem||`helper exited ${code}`);process.exitCode=1;fs.closeSync(fd);return;}
        console.log('ready');process.stdin.once('data',()=>{fs.closeSync(fd);process.exit(0);});
      });
    "#;
    let mut child = tokio::process::Command::new(node)
        .args(["-e", script])
        .env("TILLER_LOCK_PATH", &lock_path)
        .env("TILLER_LOCK_HELPER", std::env::current_exe()?)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdout = BufReader::new(child.stdout.take().ok_or("Missing Node output")?);
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(15), stdout.read_line(&mut line)).await??;
    if line.trim() != "ready" {
        let output = child.wait_with_output().await?;
        return Err(format!(
            "Lock helper did not start: {}",
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    let other = OpenOptions::new().read(true).write(true).open(&lock_path)?;
    if other.try_lock().is_ok() {
        return Err("The inherited lock did not survive the locking helper's exit".into());
    }
    child
        .stdin
        .as_mut()
        .ok_or("Missing Node input")?
        .write_all(b"done\n")
        .await?;
    let status = tokio::time::timeout(Duration::from_secs(10), child.wait()).await??;
    if !status.success() {
        return Err("Node lock fixture failed".into());
    }
    other
        .try_lock()
        .map_err(|e| format!("Lock did not release after Node exited: {e:?}"))?;
    println!("The lock survived helper exit and released with the Node file handle.");
    Ok(())
}

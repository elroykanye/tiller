//! Exercise an in-process Node file lock against Rust's competing lock.
use std::{error::Error, fs::OpenOptions, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("writer.lock");
    let node = std::env::var_os("TILLER_HANDOFF_NODE").ok_or("Missing Node fixture")?;
    let addon = std::env::var_os("TILLER_TEST_WRITER_ADDON").ok_or("Missing addon fixture")?;
    let script = r#"
      const fs=require('node:fs');const addon=require(process.env.TILLER_TEST_WRITER_ADDON);
      const fd=fs.openSync(process.env.TILLER_LOCK_PATH,'w+');
      if(!addon.lock(fd)){console.error('native lock failed');process.exit(1);}
      console.log('ready');process.stdin.once('data',()=>{fs.closeSync(fd);process.exit(0);});
    "#;
    let mut child = tokio::process::Command::new(node)
        .args(["-e", script])
        .env("TILLER_LOCK_PATH", &path)
        .env("TILLER_TEST_WRITER_ADDON", addon)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut reader = BufReader::new(child.stdout.take().ok_or("Missing Node output")?);
    let mut ready = String::new();
    tokio::time::timeout(Duration::from_secs(15), reader.read_line(&mut ready)).await??;
    if ready.trim() != "ready" {
        let output = child.wait_with_output().await?;
        return Err(format!(
            "Node addon did not acquire a lock (status {:?}, first output {:?}): {}",
            output.status.code(),
            ready,
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    let other = OpenOptions::new().read(true).write(true).open(&path)?;
    if other.try_lock().is_ok() {
        return Err("Another process acquired Node's native writer lock".into());
    }
    child
        .stdin
        .as_mut()
        .ok_or("Missing Node input")?
        .write_all(b"done\n")
        .await?;
    if !tokio::time::timeout(Duration::from_secs(10), child.wait())
        .await??
        .success()
    {
        return Err("Node lock fixture failed".into());
    }
    other
        .try_lock()
        .map_err(|e| format!("Node did not release the lock: {e:?}"))?;
    println!("Node's in-process lock excluded a competing writer and released on close.");
    Ok(())
}

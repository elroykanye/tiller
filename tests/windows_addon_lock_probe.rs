//! Exercise an in-process Node file lock against Rust's competing lock.
use std::{error::Error, fs::OpenOptions, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("writer.lock");
    let linked = root.path().join("linked.lock");
    let alias = root.path().join("alias.lock");
    std::fs::write(&linked, b"preserve")?;
    std::fs::hard_link(&linked, &alias)?;
    let node = std::env::var_os("TILLER_HANDOFF_NODE").ok_or("Missing Node fixture")?;
    let addon = std::env::var_os("TILLER_TEST_WRITER_ADDON").ok_or("Missing addon fixture")?;
    let script = r#"
      const addon=require(process.env.TILLER_TEST_WRITER_ADDON);
      let rejected=false;
      try { addon.lock(process.env.TILLER_LINKED_PATH); } catch { rejected=true; }
      if (!rejected) throw new Error('hard-linked lock was accepted');
      globalThis.guard=addon.lock(process.env.TILLER_LOCK_PATH);
      global.gc();
      console.log('ready');process.stdin.once('data',()=>process.exit(0));
    "#;
    let mut child = tokio::process::Command::new(node)
        .args(["--expose-gc", "-e", script])
        .env("TILLER_LOCK_PATH", &path)
        .env("TILLER_LINKED_PATH", &linked)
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
    if std::fs::read(&alias)? != b"preserve" {
        return Err("A rejected hard link was modified".into());
    }
    println!("Node's in-process lock excluded a competing writer and released on close.");
    Ok(())
}

#![cfg(windows)]

use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};
use tiller_native_sessions::Registry;

#[test]
#[ignore = "requires the hosted Node addon fixture"]
fn node_holds_the_real_session_reservation_until_exit() {
    let root = tempfile::tempdir().unwrap();
    let registry = Registry::at(&root.path().join("profile"));
    let session = registry.create(root.path()).unwrap();
    let dir = registry.directory(&session.id).unwrap();
    let history = format!("fixture_{}.jsonl", session.id);
    std::fs::write(dir.join(&history), b"header\ntorn\xff").unwrap();
    std::fs::create_dir(dir.join("usage-pending")).unwrap();
    let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
    let addon = std::env::var_os("TILLER_TEST_WRITER_ADDON").expect("hosted writer addon");
    let mut child = Command::new(&node)
        .args(["--expose-gc", "-e", "const addon=require(process.env.ADDON); globalThis.lease=addon.lock(process.env.SESSION); if(JSON.parse(addon.readSession(lease,'session.json')).id!==require('node:path').basename(process.env.SESSION)) process.exit(7); addon.recoverHistory(lease,process.env.HISTORY); addon.appendHistory(lease,process.env.HISTORY,'{\"type\":\"message\"}\\n'); addon.saveSession(lease,'owner.json','first',false); addon.saveSession(lease,'owner.json','second',true); if(addon.readSession(lease,'owner.json')!=='second') process.exit(8); addon.saveSession(lease,'usage-pending/abc.pending','',false); addon.saveSession(lease,process.env.HISTORY+'.interrupted-00000000-0000-4000-8000-000000000001',Buffer.from([255,0,1]),false); try { addon.saveSession(lease,'session.json','bad',true); process.exit(6); } catch {} try { addon.appendHistory({},process.env.HISTORY,'{}\\n'); process.exit(4); } catch {} try { addon.appendHistory(lease,'other.jsonl','{}\\n'); process.exit(5); } catch {} addon.syncDirectory(process.env.SESSION); addon.syncDirectory(require('node:path').join(process.env.SESSION,'usage-pending')); try { addon.syncDirectory(require('node:path').join(process.env.SESSION,'missing')); process.exit(3); } catch {} global.gc(); console.log('ready'); process.stdin.once('data',()=>process.exit(0));"])
        .env("ADDON", &addon)
        .env("SESSION", &dir)
        .env("HISTORY", &history)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn().unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), "ready");
    assert!(dir.join("usage-pending/abc.pending").is_file());
    let recovered = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(&format!("{history}.interrupted-"))
                && !path
                    .to_string_lossy()
                    .contains("00000000-0000-4000-8000-000000000001")
        })
        .unwrap();
    assert_eq!(std::fs::read(recovered).unwrap(), b"torn\xff");
    assert_eq!(std::fs::read(dir.join("owner.json")).unwrap(), b"second");
    assert_eq!(
        std::fs::read(dir.join(format!(
            "{history}.interrupted-00000000-0000-4000-8000-000000000001"
        )))
        .unwrap(),
        [255, 0, 1]
    );
    assert_eq!(
        std::fs::read(dir.join(&history)).unwrap(),
        b"header\n{\"type\":\"message\"}\n"
    );
    assert_eq!(
        registry
            .lock_fresh_writer(&session.id)
            .err()
            .unwrap()
            .kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert!(std::fs::rename(&dir, dir.with_extension("moved")).is_err());
    child.stdin.take().unwrap().write_all(b"done\n").unwrap();
    assert!(child.wait().unwrap().success());
    drop(registry.lock_fresh_writer(&session.id).unwrap());

    for marker in ["admission-unresolved.json", "claim-reservation.json"] {
        let marker_path = dir.join(marker);
        std::fs::write(&marker_path, b"pending").unwrap();
        let result = Command::new(&node)
            .args(["-e", "try { require(process.env.ADDON).lock(process.env.SESSION); process.exit(2); } catch { process.exit(0); }"])
            .env("ADDON", &addon)
            .env("SESSION", &dir)
            .status().unwrap();
        assert!(result.success(), "Node accepted an unresolved reservation");
        assert_eq!(std::fs::read(&marker_path).unwrap(), b"pending");
        std::fs::remove_file(marker_path).unwrap();
    }

    let mut abrupt = Command::new(&node)
        .args(["-e", "globalThis.lease=require(process.env.ADDON).lock(process.env.SESSION); console.log('ready'); setInterval(()=>{},1000);"])
        .env("ADDON", &addon)
        .env("SESSION", &dir)
        .stdout(Stdio::piped())
        .spawn().unwrap();
    line.clear();
    BufReader::new(abrupt.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), "ready");
    assert!(registry.lock_fresh_writer(&session.id).is_err());
    abrupt.kill().unwrap();
    abrupt.wait().unwrap();
    drop(registry.lock_fresh_writer(&session.id).unwrap());
}

#[test]
#[ignore = "requires the hosted Node addon fixture"]
fn managed_node_writer_uses_windows_session_operations() {
    let root = tempfile::tempdir().unwrap();
    let registry = Registry::at(&root.path().join("profile"));
    let session = registry.create(root.path()).unwrap();
    let dir = registry.directory(&session.id).unwrap();
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut child = Command::new(std::env::var_os("NODE_EXE").unwrap())
        .arg("--expose-gc")
        .arg(repo.join("tests/windows_native_writer_integration.mjs"))
        .current_dir(root.path())
        .env(
            "TILLER_TEST_WRITER_MODULE",
            repo.join("crates/providers/assets/native-writer.mjs"),
        )
        .env("TILLER_TEST_SESSION", &dir)
        .env("TILLER_TEST_SESSION_ID", &session.id)
        .env(
            "TILLER_NATIVE_WRITER_ADDON",
            std::env::var_os("TILLER_TEST_WRITER_ADDON").unwrap(),
        )
        .env(
            "TILLER_NATIVE_IDENTITY_HELPER",
            std::env::var_os("TILLER_TEST_IDENTITY_HELPER").unwrap(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), "ready");
    assert!(registry.lock_fresh_writer(&session.id).is_err());
    let history =
        std::fs::read_to_string(dir.join(format!("fixture_{}.jsonl", session.id))).unwrap();
    let records: Vec<serde_json::Value> = history
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(records.len(), 3);
    assert_eq!(records[2]["content"], "second");
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(
            &std::fs::read(dir.join("context-usage.json")).unwrap()
        )
        .unwrap()["input"],
        42
    );
    child.stdin.take().unwrap().write_all(b"done\n").unwrap();
    assert!(child.wait().unwrap().success());
    drop(registry.lock_fresh_writer(&session.id).unwrap());
}

#[test]
#[ignore = "requires the hosted Pi and Node addon fixture"]
fn real_pi_session_uses_the_windows_writer() {
    let root = tempfile::tempdir().unwrap();
    let registry = Registry::at(&root.path().join("profile"));
    let session = registry.create(root.path()).unwrap();
    let dir = registry.directory(&session.id).unwrap();
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut child = Command::new(std::env::var_os("NODE_EXE").unwrap())
        .arg("--import")
        .arg("data:text/javascript,await%20import((await%20import('node:url')).pathToFileURL(process.env.TILLER_TEST_PRELOAD))")
        .arg(repo.join("tests/windows_real_pi_writer.mjs"))
        .current_dir(root.path())
        .env("TILLER_TEST_PRELOAD", repo.join("crates/providers/assets/pi-runtime.mjs"))
        .env(
            "WORKBENCH_PI_SDK",
            repo.join(
                "crates/desktop/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js",
            ),
        )
        .env("TILLER_NATIVE_SESSION_DIR", &dir)
        .env("TILLER_NATIVE_SURFACE", "desktop")
        .env("TILLER_TEST_SESSION_ID", &session.id)
        .env(
            "TILLER_NATIVE_WRITER_ADDON",
            std::env::var_os("TILLER_TEST_WRITER_ADDON").unwrap(),
        )
        .env(
            "TILLER_NATIVE_IDENTITY_HELPER",
            std::env::var_os("TILLER_TEST_IDENTITY_HELPER").unwrap(),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(line.trim(), "ready");
    assert!(registry.lock_fresh_writer(&session.id).is_err());
    let history = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .ends_with(&format!("_{}.jsonl", session.id))
        })
        .unwrap();
    let text = std::fs::read_to_string(history).unwrap();
    assert!(text.contains("Windows writer fixture"));
    child.stdin.take().unwrap().write_all(b"done\n").unwrap();
    assert!(child.wait().unwrap().success());
}

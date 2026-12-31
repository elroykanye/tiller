#![cfg(target_os = "linux")]

use std::{
    io::{Read, Write},
    net::Shutdown,
    os::{
        fd::AsRawFd,
        unix::{net::UnixStream, process::CommandExt},
    },
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

fn launch(script: &str) -> (Child, UnixStream, String) {
    let (mut reader, writer) = UnixStream::pair().unwrap();
    reader
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let fd = writer.as_raw_fd();
    let attempt = uuid::Uuid::new_v4().to_string();
    let mut command =
        Command::new(std::env::var("CARGO_BIN_EXE_tiller-background-supervisor").unwrap());
    command
        .args([attempt.as_str(), &std::process::id().to_string(), "200"])
        .env_clear()
        .env("SUPERVISOR_ONLY", "hidden")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: dup2 uses an existing descriptor and a reserved target before exec.
    unsafe {
        command.pre_exec(move || {
            if fd == 200 {
                if libc::fcntl(200, libc::F_SETFD, 0) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            } else if libc::dup2(fd, 200) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn().unwrap();
    drop(writer);
    let request = serde_json::json!({
        "program": b"/bin/sh".as_slice(),
        "arguments": [b"-c".as_slice(), script.as_bytes()],
        "environment": [[b"PATH".as_slice(), b"/usr/bin:/bin".as_slice()],
                        [b"TASK_ONLY".as_slice(), b"expected".as_slice()]],
    });
    let bytes = serde_json::to_vec(&request).unwrap();
    reader
        .write_all(&(bytes.len() as u32).to_be_bytes())
        .unwrap();
    reader.write_all(&bytes).unwrap();
    reader.shutdown(Shutdown::Write).unwrap();
    let mut ready = [0u8; b"TILLER_TASK_READY_V1\n".len()];
    reader.read_exact(&mut ready).unwrap();
    assert_eq!(&ready, b"TILLER_TASK_READY_V1\n");
    (child, reader, attempt)
}

fn wait(child: &mut Child, duration: Duration) -> std::process::ExitStatus {
    let deadline = Instant::now() + duration;
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            return status;
        }
        assert!(Instant::now() < deadline, "supervisor did not finish");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn receipt(mut reader: UnixStream) -> serde_json::Value {
    let mut text = String::new();
    reader.read_to_string(&mut text).unwrap();
    serde_json::from_str(&text).unwrap()
}

#[test]
fn supervisor_reports_the_original_exit_after_all_children_finish() {
    let (mut child, reader, attempt) = launch("exit 23");
    assert!(wait(&mut child, Duration::from_secs(5)).success());
    let result = receipt(reader);
    assert_eq!(result["attempt"], attempt);
    assert_eq!(result["type"], "settled");
    assert_eq!(result["code"], 23);
    assert_eq!(result["stopped"], false);
    assert_eq!(result["local_descendants_reaped"], true);
}

#[test]
fn supervisor_does_not_leak_its_environment_into_the_task() {
    let (mut child, reader, _) =
        launch("test -z \"$SUPERVISOR_ONLY\" && test \"$TASK_ONLY\" = expected");
    assert!(wait(&mut child, Duration::from_secs(5)).success());
    assert_eq!(receipt(reader)["code"], 0);
}

#[test]
fn supervisor_stops_an_adopted_child_after_the_shell_exits() {
    let root = tempfile::tempdir().unwrap();
    let pid_file = root.path().join("child.pid");
    let script = format!(
        "sleep 5 >/dev/null 2>&1 & echo $! > '{}'; exit 23",
        pid_file.display()
    );
    let (mut child, reader, attempt) = launch(&script);
    let deadline = Instant::now() + Duration::from_secs(3);
    let pid: i32 = loop {
        if let Ok(pid) = std::fs::read_to_string(&pid_file)
            .unwrap_or_default()
            .trim()
            .parse()
        {
            break pid;
        }
        assert!(Instant::now() < deadline, "fixture child did not start");
        std::thread::sleep(Duration::from_millis(10));
    };
    std::thread::sleep(Duration::from_millis(100));
    assert!(child.try_wait().unwrap().is_none());
    // SAFETY: child is our unreaped helper; its PID cannot be reused here.
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGUSR1) }, 0);
    assert!(wait(&mut child, Duration::from_secs(4)).success());
    let result = receipt(reader);
    assert_eq!(result["attempt"], attempt);
    assert_eq!(result["code"], 23);
    assert_eq!(result["stopped"], true);
    assert_eq!(result["local_descendants_reaped"], true);
    assert!(!std::path::Path::new(&format!("/proc/{pid}")).exists());
}

#[test]
fn supervisor_stops_an_adopted_child_that_created_a_new_session() {
    let root = tempfile::tempdir().unwrap();
    let pid_file = root.path().join("detached.pid");
    let script = format!(
        "/usr/bin/setsid /bin/sh -c 'echo $$ > \"{}\"; exec sleep 5' >/dev/null 2>&1 & exit 0",
        pid_file.display()
    );
    let (mut child, reader, attempt) = launch(&script);
    let deadline = Instant::now() + Duration::from_secs(3);
    let pid: i32 = loop {
        if let Ok(pid) = std::fs::read_to_string(&pid_file)
            .unwrap_or_default()
            .trim()
            .parse()
        {
            break pid;
        }
        assert!(
            Instant::now() < deadline,
            "detached fixture child did not start"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(child.try_wait().unwrap().is_none());
    // SAFETY: child is our unreaped helper, so its PID still identifies it.
    assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGUSR1) }, 0);
    assert!(wait(&mut child, Duration::from_secs(4)).success());
    let result = receipt(reader);
    assert_eq!(result["attempt"], attempt);
    assert_eq!(result["stopped"], true);
    assert_eq!(result["local_descendants_reaped"], true);
    assert!(!std::path::Path::new(&format!("/proc/{pid}")).exists());
}

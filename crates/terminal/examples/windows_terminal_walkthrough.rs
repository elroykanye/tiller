//! Real ConPTY walkthrough on a disposable Windows profile.
#[cfg(not(windows))]
fn main() {}

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
        time::{Duration, Instant},
    };
    use tiller_terminal::{Frame, Geometry, Sessions};
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{
            OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            WaitForSingleObject,
        },
    };

    let mut args = std::env::args_os();
    let _ = args.next();
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--internal-terminal-helper")) {
        let history = args.next().ok_or("Missing history")?;
        std::process::exit(tiller_terminal::run_windows_terminal_helper(&history)?);
    }
    fn collect(
        sessions: &Sessions,
        frame: &mut Frame,
        marker: &str,
    ) -> Result<String, Box<dyn std::error::Error>> {
        let until = Instant::now() + Duration::from_secs(30);
        let mut output = Vec::new();
        let mut answered_cursor_queries = 0;
        while Instant::now() < until {
            output.extend_from_slice(&frame.bytes);
            // A real terminal emulator replies to the console's cursor-position query.
            let queries = output
                .windows(4)
                .filter(|bytes| *bytes == b"\x1b[6n")
                .count();
            if queries > answered_cursor_queries {
                answered_cursor_queries += 1;
                *frame = sessions.exchange(&frame.id, frame.next, "\x1b[1;1R".into(), None)?;
                continue;
            }
            let text = String::from_utf8_lossy(&output);
            let found = if marker == "CHILD_PID=" {
                text.split(marker)
                    .skip(1)
                    .any(|part| part.chars().next().is_some_and(|ch| ch.is_ascii_digit()))
            } else {
                text.contains(marker)
            };
            if found {
                return Ok(text.into_owned());
            }
            if !frame.active {
                return Err(format!("Shell exited before {marker}: {text}").into());
            }
            std::thread::sleep(Duration::from_millis(25));
            *frame = sessions.exchange(&frame.id, frame.next, String::new(), None)?;
        }
        Err(format!(
            "Timed out waiting for {marker}: {}",
            String::from_utf8_lossy(&output)
        )
        .into())
    }
    let root = tempfile::tempdir()?;
    let profile = root.path().join("profile");
    let _profile = tiller_native_sessions::windows_private_dir::ensure_tree(&profile)?;
    let sessions = Sessions::new(profile.join("history"));
    let mut frame = sessions.start("fixture", &profile, Geometry { cols: 90, rows: 25 })?;
    frame = sessions.exchange(
        &frame.id,
        frame.next,
        "Write-Output ('TILLER_' + 'EXECUTED')\r".into(),
        None,
    )?;
    let output = collect(&sessions, &mut frame, "TILLER_EXECUTED")?;
    if output.contains("TILLER-START") {
        return Err("The internal start barrier was visible in the terminal".into());
    }
    frame = sessions.exchange(&frame.id, frame.next, "$p=Start-Process -FilePath $env:ComSpec -ArgumentList '/d','/c','ping -n 120 127.0.0.1 > nul' -PassThru -WindowStyle Hidden; Write-Output ('CHILD_PID=' + $p.Id)\r".into(), Some(Geometry { cols: 100, rows: 30 }))?;
    let output = collect(&sessions, &mut frame, "CHILD_PID=")?;
    let pid: u32 = output
        .split("CHILD_PID=")
        .find_map(|part| {
            let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse().ok()
        })
        .ok_or("No child PID in shell output")?;
    // SAFETY: open a wait handle for the test-owned child before stopping its terminal.
    let raw = unsafe {
        OpenProcess(
            PROCESS_SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        )
    };
    if raw.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    // SAFETY: OpenProcess returned a uniquely owned handle.
    let child = unsafe { OwnedHandle::from_raw_handle(raw) };
    sessions.end(&frame.id)?;
    let until = Instant::now() + Duration::from_secs(20);
    while sessions.is_active("fixture") && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(25));
    }
    if sessions.is_active("fixture") {
        return Err("Terminal did not stop".into());
    }
    // SAFETY: the child handle remains live and belongs to this test.
    if unsafe { WaitForSingleObject(child.as_raw_handle(), 10_000) } != WAIT_OBJECT_0 {
        return Err("Terminal child did not exit".into());
    }
    println!("ConPTY command, resize, and child cleanup passed");
    Ok(())
}

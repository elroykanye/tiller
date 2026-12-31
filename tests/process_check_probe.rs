#[cfg(windows)]
mod gate_process_windows;
mod process_check;

#[cfg(windows)]
#[tokio::test]
async fn windows_check_returns_output_and_enforces_timeout() {
    use std::time::Duration;
    let mut command = tokio::process::Command::new("cmd.exe");
    command.args(["/D", "/C", "echo fixture"]);
    let output = process_check::run(command, Duration::from_secs(10))
        .await
        .unwrap()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("fixture"));
    let mut slow = tokio::process::Command::new("powershell.exe");
    slow.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 20"]);
    assert!(
        process_check::run(slow, Duration::from_millis(250))
            .await
            .is_none()
    );
}

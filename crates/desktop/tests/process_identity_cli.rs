#[test]
fn identity_helper_reports_the_observed_process_and_rejects_invalid_input() {
    let executable = env!("CARGO_BIN_EXE_tiller");
    let pid = std::process::id();
    let expected = tiller_native_sessions::process_identity::start(pid).unwrap();
    let output = std::process::Command::new(executable)
        .args(["--internal-process-identity", &pid.to_string()])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), expected);
    let invalid = std::process::Command::new(executable)
        .args(["--internal-process-identity", "0"])
        .output()
        .unwrap();
    assert!(!invalid.status.success());
}

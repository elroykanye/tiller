#![cfg(windows)]

#[test]
fn freshly_created_private_stage_passes_javascript_acl_check() {
    let root = tempfile::tempdir().unwrap();
    let stage = root.path().join("private-stage");
    let _guard = tiller_native_sessions::windows_private_dir::create_new(&stage).unwrap();
    let verifier = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../desktop/pi/patches/verify-stage.mjs");
    let node = std::env::var_os("NODE_EXE").expect("hosted Node executable");
    let output = std::process::Command::new(node)
        .args(["--input-type=module", "-e", "const {pathToFileURL}=await import('node:url'); const {verifyStage}=await import(pathToFileURL(process.argv[1])); await verifyStage(process.argv[2]);"])
        .arg(verifier).arg(stage).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

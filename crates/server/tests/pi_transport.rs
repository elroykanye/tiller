use sha2::{Digest, Sha256};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};
use tiller_providers::{Engine, PiRuntime, ToolAccess};

#[tokio::test]
async fn pi_receives_oversize_text_on_stdin() {
    let state = tempfile::tempdir().unwrap();
    let prompt = format!("  @literal\n{}\n  ", "日本語".repeat(16_000));
    assert!(prompt.len() > 128 * 1024);
    let digest = format!("{:x}", Sha256::digest(format!(".{prompt}.")));
    let claude = state.path().join("subscription-status");
    fs::write(
        &claude,
        "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
    )
    .unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    let pi = state.path().join("test-pi");
    fs::write(
        &pi,
        format!(
            r#"#!/bin/sh
set -eu
while [ "$1" != -- ]; do shift; done
test "$#" -eq 1
test "${{TILLER_FRAMED_STDIN:-}}" = 1
actual=$(sha256sum)
test "${{actual%% *}}" = '{digest}'
printf '%s\n' '{{"type":"agent_end","messages":[{{"role":"assistant","stopReason":"stop","content":[{{"type":"text","text":"Exact framed prompt received."}}]}}]}}'
printf '%s\n' '{{"type":"agent_settled","aborted":false}}'
"#
        ),
    )
    .unwrap();
    let engine = Engine::new(state.path().into(), claude, pi.clone())
        .unwrap()
        .with_pi(PiRuntime {
            node: PathBuf::from("/bin/sh"),
            cli: pi.clone(),
            sdk: pi.clone(),
            claude_bridge: pi,
        });
    let result = engine
        .call_classified(
            "Claude",
            state.path(),
            "test-session",
            &prompt,
            ToolAccess::None,
            None,
            |_, _| {},
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(result.text, "Exact framed prompt received.");
}

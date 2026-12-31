#![cfg(unix)]

use sha2::{Digest, Sha256};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};
use tiller_providers::{
    Engine, PiModelProfile, PiModelProfiles, PiRuntime, PiSettings, Thinking, ToolAccess,
};

#[tokio::test]
async fn project_turn_keeps_pi_native_instruction_discovery() {
    let state = tempfile::tempdir().unwrap();
    let project = state.path().join("project");
    fs::create_dir(&project).unwrap();
    fs::write(project.join("CLAUDE.md"), "Workspace instructions.").unwrap();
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
        r#"#!/bin/sh
set -eu
case " $* " in *' --mode rpc --no-session '*)
    read -r request
    printf '%s\n' '{"type":"response","id":"1","command":"get_available_models","success":true,"data":{"models":[{"provider":"claude-code-cli","id":"sonnet"},{"provider":"claude-code-cli","id":"haiku"}]}}'
    exit 0;; esac
test -f CLAUDE.md
disabled=0
thinking=inherit
tools=
model=
while [ "$1" != -- ]; do
    case "$1" in
        --no-context-files|--no-approve|--no-extensions|--no-mcp|--no-skills|--no-prompt-templates|--no-themes)
            disabled=$((disabled+1)) ;;
        --approve) exit 1 ;;
        --thinking) thinking="$2"; shift ;;
        --tools) tools="$2"; shift ;;
        --model) model="$2"; shift ;;
    esac
    shift
done
case "$2" in
    Read)
        test "$disabled:$thinking" = 0:inherit
        case "$tools" in *mcp__*) ;; *) exit 1 ;; esac ;;
    Configured) test "$disabled:$thinking:$tools:$model" = 7:high:read,ls,grep:sonnet
        test "${TILLER_SELECTED_MODEL:-}:${TILLER_SELECTED_PROVIDER:-}" = sonnet:claude-code-cli ;;
    Reviewer) test "$disabled:$thinking:$tools:$model" = 7:low:read,ls,grep:haiku
        test "${TILLER_SELECTED_MODEL:-}:${TILLER_SELECTED_PROVIDER:-}" = haiku:claude-code-cli ;;
    Unavailable) printf '%s\n' 'TILLER_MODEL_UNAVAILABLE' >&2; exit 78 ;;
    *) exit 1 ;;
esac
printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Discovery enabled."}]}]}'
printf '%s\n' '{"type":"agent_settled","aborted":false}'
"#,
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
    for access in [ToolAccess::ReadOnly, ToolAccess::Project] {
        let result = engine
            .call_scoped("Claude", &project, "test-session", "Read", access)
            .await
            .unwrap();
        assert_eq!(result.text, "Discovery enabled.");
    }
    engine
        .save_settings(PiSettings {
            thinking: Thinking::High,
            context_files: false,
            project_resources: false,
            native_mcp: false,
            extensions: false,
            skills: false,
            prompt_templates: false,
            themes: false,
            claude_model: Some("sonnet".into()),
            profiles: PiModelProfiles {
                review: PiModelProfile {
                    claude_model: Some("haiku".into()),
                    thinking: Thinking::Low,
                    ..PiModelProfile::default()
                },
                ..PiModelProfiles::default()
            },
            gpt_model: None,
            ..PiSettings::default()
        })
        .unwrap();
    engine
        .call_scoped(
            "Claude",
            &project,
            "test-session",
            "Configured",
            ToolAccess::Proposal,
        )
        .await
        .unwrap();
    engine
        .call_scoped(
            "Claude",
            &project,
            "test-session",
            "Reviewer",
            ToolAccess::ReadOnly,
        )
        .await
        .unwrap();
    let problem = engine
        .call_scoped(
            "Claude",
            &project,
            "test-session",
            "Unavailable",
            ToolAccess::Proposal,
        )
        .await
        .err()
        .expect("a stale model must not fall back");
    assert!(
        problem
            .to_string()
            .contains("selected model is no longer available")
    );
}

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
case " $* " in *' --mode rpc --no-session '*)
    read -r request
    printf '%s\n' '{{"type":"response","id":"1","command":"get_available_models","success":true,"data":{{"models":[{{"provider":"claude-code-cli","id":"sonnet"}}]}}}}'
    exit 0;; esac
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

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    response::IntoResponse,
};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Duration};
use tiller_desktop::ORIGIN;
use tiller_server::{PiRuntime, Runner};
use tower::ServiceExt;
#[path = "common/fixture_pi.rs"]
mod fixture_pi;
use fixture_pi::fixture_completion;

const PAGE: &str = "<!doctype html>\n<html lang=\"en\"><head><title>Hello World</title></head><body><h1>Hello, World!</h1></body></html>\n";

async fn call(router: &Router, path: &str, data: Option<Value>) -> (StatusCode, Value) {
    let mut builder = Request::builder().uri(path).header("origin", ORIGIN);
    if data.is_some() {
        builder = builder
            .method("POST")
            .header("content-type", "application/json");
    }
    let response = router
        .clone()
        .oneshot(
            builder
                .body(data.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&body).unwrap_or_else(|e| {
            panic!(
                "{path} returned {status}: {e}: {}",
                String::from_utf8_lossy(&body[..body.len().min(300)])
            )
        }),
    )
}

// Pi exited in 40 ms to 1.7 s in ten runs, but once took over 10 s under a loaded, CPU-capped run (9 Dec). When the
// wait times out, the panic carries the load average and Pi's whole process tree, so the next failure shows whether
// load or a lingering child held it.
async fn pi_exits_within_10s(
    child: &mut tokio::process::Child,
    what: &str,
) -> std::process::ExitStatus {
    let pid = child.id().unwrap_or(0);
    match tokio::time::timeout(Duration::from_secs(10), child.wait()).await {
        Ok(status) => status.unwrap(),
        Err(_) => {
            let load = fs::read_to_string("/proc/loadavg").unwrap_or_default();
            let mut parents = Vec::new();
            for entry in fs::read_dir("/proc").into_iter().flatten().flatten() {
                let Ok(id) = entry.file_name().to_string_lossy().parse::<u32>() else {
                    continue;
                };
                let Ok(stat) = fs::read_to_string(format!("/proc/{id}/stat")) else {
                    continue;
                };
                let Some((_, fields)) = stat.rsplit_once(") ") else {
                    continue;
                };
                let mut fields = fields.split(' ');
                let state = fields.next().unwrap_or("?").to_owned();
                let parent = fields
                    .next()
                    .and_then(|x| x.parse::<u32>().ok())
                    .unwrap_or(0);
                parents.push((id, parent, state));
            }
            let mut tree = vec![pid];
            let mut index = 0;
            while index < tree.len() {
                let id = tree[index];
                tree.extend(
                    parents
                        .iter()
                        .filter(|(_, parent, _)| *parent == id)
                        .map(|(child, _, _)| *child),
                );
                index += 1;
            }
            let lines = tree
                .iter()
                .map(|id| {
                    let state = parents
                        .iter()
                        .find(|(x, _, _)| x == id)
                        .map_or("gone", |(_, _, state)| state.as_str());
                    let command = fs::read(format!("/proc/{id}/cmdline"))
                        .map(|bytes| String::from_utf8_lossy(&bytes).replace('\0', " "))
                        .unwrap_or_default();
                    format!(
                        "{id} {state} {}",
                        command.chars().take(200).collect::<String>()
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            panic!(
                "{what} did not exit within 10 s; load {}; process tree:\n{lines}",
                load.trim()
            );
        }
    }
}

/// A team's own agents can change it between a test's read and its command. Then the engine asks for a reload, so reload
/// and send again. A test that expects a refusal uses `call`, which never retries.
async fn request(router: &Router, path: &str, mut data: Option<Value>) -> Value {
    let (mut status, mut value) = call(router, path, data.clone()).await;
    for _ in 0..5 {
        let (Some(team_url), Some(command)) = (path.strip_suffix("/commands"), data.as_mut())
        else {
            break;
        };
        if status != StatusCode::CONFLICT || value["error"] != "Team changed; reload and retry" {
            break;
        }
        let (_, board) = call(router, team_url, None).await;
        let Some(team) = board["teams"]
            .as_array()
            .and_then(|teams| teams.iter().find(|team| team["id"] == command["teamId"]))
        else {
            break;
        };
        command["revision"] = team["revision"].clone();
        (status, value) = call(router, path, data.clone()).await;
    }
    assert!(status.is_success(), "{path}: {status} {value}");
    value
}

#[test]
fn pi_script_connector_requires_approval_and_runs_in_project() {
    run_managed_chat_fixture(
        "pi_script_connector_requires_approval_and_runs_in_project",
        ManagedFixture::Script,
    );
}

#[test]
fn pi_script_connector_denial_prevents_execution() {
    run_managed_chat_fixture(
        "pi_script_connector_denial_prevents_execution",
        ManagedFixture::ScriptDeny,
    );
}

#[test]
fn project_run_accepts_a_third_pi_provider_and_exact_model() {
    run_managed_chat_fixture(
        "project_run_accepts_a_third_pi_provider_and_exact_model",
        ManagedFixture::CustomProvider,
    );
}

#[test]
fn projectless_run_accepts_a_third_pi_provider_and_exact_model() {
    run_managed_chat_fixture(
        "projectless_run_accepts_a_third_pi_provider_and_exact_model",
        ManagedFixture::CustomProviderFolderless,
    );
}

#[test]
fn pi_skill_toggle_changes_the_next_turn_and_inventory() {
    run_managed_chat_fixture(
        "pi_skill_toggle_changes_the_next_turn_and_inventory",
        ManagedFixture::SkillToggle,
    );
}

#[test]
fn managed_chat_runs_edit_test_fix_cycle_with_both_provider_adapters() {
    run_managed_chat_fixture(
        "managed_chat_runs_edit_test_fix_cycle_with_both_provider_adapters",
        ManagedFixture::Coding,
    );
}

#[test]
#[ignore = "Runs a real Bash process for over five minutes"]
fn managed_chat_outlasts_former_whole_turn_and_wake_deadlines() {
    run_managed_chat_fixture(
        "managed_chat_outlasts_former_whole_turn_and_wake_deadlines",
        ManagedFixture::Sustained,
    );
}

#[test]
fn existing_worker_and_reviewer_complete_a_correction_loop() {
    run_managed_chat_fixture(
        "existing_worker_and_reviewer_complete_a_correction_loop",
        ManagedFixture::Assignment,
    );
}

#[test]
fn acknowledged_live_input_is_recoverable_after_pi_writer_exit() {
    run_managed_chat_fixture(
        "acknowledged_live_input_is_recoverable_after_pi_writer_exit",
        ManagedFixture::Recovery,
    );
}

#[test]
fn managed_chat_uses_explicit_source_worktree_and_evidence_roots() {
    run_managed_chat_fixture(
        "managed_chat_uses_explicit_source_worktree_and_evidence_roots",
        ManagedFixture::Roots,
    );
}

#[test]
fn team_planning_assignment_edit_and_operator_review_use_native_pi_sessions() {
    run_managed_chat_fixture(
        "team_planning_assignment_edit_and_operator_review_use_native_pi_sessions",
        ManagedFixture::Team,
    );
}

#[test]
fn expired_team_edit_approval_can_be_requested_again_on_the_same_build_task() {
    run_managed_chat_fixture(
        "expired_team_edit_approval_can_be_requested_again_on_the_same_build_task",
        ManagedFixture::Team,
    );
}

#[test]
fn expired_review_approval_does_not_override_a_later_verified_pass_in_the_same_claim() {
    run_managed_chat_fixture(
        "expired_review_approval_does_not_override_a_later_verified_pass_in_the_same_claim",
        ManagedFixture::Team,
    );
}

#[test]
fn a_denied_review_write_cannot_complete_a_team_task() {
    run_managed_chat_fixture(
        "a_denied_review_write_cannot_complete_a_team_task",
        ManagedFixture::Team,
    );
}

#[test]
fn stopped_review_retries_after_a_writer_dies_during_approval() {
    run_managed_chat_fixture(
        "stopped_review_retries_after_a_writer_dies_during_approval",
        ManagedFixture::Team,
    );
}

#[test]
fn a_build_with_verified_writes_can_retry_a_missing_report() {
    run_managed_chat_fixture(
        "a_build_with_verified_writes_can_retry_a_missing_report",
        ManagedFixture::Team,
    );
}

#[test]
fn conversational_team_chats_then_builds_without_a_plan_gate() {
    run_managed_chat_fixture(
        "conversational_team_chats_then_builds_without_a_plan_gate",
        ManagedFixture::TeamChat,
    );
}

#[test]
fn failed_lane_pi_turn_is_visible_in_team_channel() {
    run_managed_chat_fixture(
        "failed_lane_pi_turn_is_visible_in_team_channel",
        ManagedFixture::TeamFailure,
    );
}

#[test]
fn real_pi_usage_pauses_team_until_budget_decision() {
    run_managed_chat_fixture(
        "real_pi_usage_pauses_team_until_budget_decision",
        ManagedFixture::TeamBudget,
    );
}

#[test]
fn team_lane_commits_its_real_pi_work_in_full_auto() {
    run_managed_chat_fixture(
        "team_lane_commits_its_real_pi_work_in_full_auto",
        ManagedFixture::TeamGit,
    );
}

#[test]
fn full_auto_manager_accepts_only_after_real_pi_review_and_gate() {
    run_managed_chat_fixture(
        "full_auto_manager_accepts_only_after_real_pi_review_and_gate",
        ManagedFixture::TeamAutoReview,
    );
}

#[test]
fn edit_auto_team_requests_human_review_after_real_pi_work() {
    run_managed_chat_fixture(
        "edit_auto_team_requests_human_review_after_real_pi_work",
        ManagedFixture::TeamHumanReview,
    );
}

#[test]
fn team_manager_reviews_a_lane_in_another_project() {
    run_managed_chat_fixture(
        "team_manager_reviews_a_lane_in_another_project",
        ManagedFixture::TeamCrossReview,
    );
}

#[test]
fn team_dependency_download_requires_exact_human_approval() {
    run_managed_chat_fixture(
        "team_dependency_download_requires_exact_human_approval",
        ManagedFixture::TeamPackages,
    );
}

#[test]
fn lane_edit_grant_applies_only_to_the_current_real_pi_task() {
    run_managed_chat_fixture(
        "lane_edit_grant_applies_only_to_the_current_real_pi_task",
        ManagedFixture::TeamPhoneGrant,
    );
}

#[test]
fn team_lane_runs_approved_script_connector_through_real_pi() {
    run_managed_chat_fixture(
        "team_lane_runs_approved_script_connector_through_real_pi",
        ManagedFixture::TeamScript,
    );
}

#[test]
fn worktree_lane_respects_owning_project_script_restriction() {
    run_managed_chat_fixture(
        "worktree_lane_respects_owning_project_script_restriction",
        ManagedFixture::TeamScript,
    );
}

#[test]
fn team_manager_requests_script_approval_and_resumes() {
    run_managed_chat_fixture(
        "team_manager_requests_script_approval_and_resumes",
        ManagedFixture::TeamScript,
    );
}

#[test]
fn team_outside_edits_require_exact_human_approval() {
    run_managed_chat_fixture(
        "team_outside_edits_require_exact_human_approval",
        ManagedFixture::TeamOutside,
    );
}

#[test]
fn projectless_personal_assistant_uses_real_pi_team_status() {
    run_managed_chat_fixture(
        "projectless_personal_assistant_uses_real_pi_team_status",
        ManagedFixture::PaStatus,
    );
}

#[test]
fn projectless_pa_asks_granted_manager_and_receives_real_pi_reply() {
    run_managed_chat_fixture(
        "projectless_pa_asks_granted_manager_and_receives_real_pi_reply",
        ManagedFixture::PaMessage,
    );
}

#[test]
fn linked_team_managers_exchange_real_pi_messages_without_shared_files() {
    run_managed_chat_fixture(
        "linked_team_managers_exchange_real_pi_messages_without_shared_files",
        ManagedFixture::ManagerLink,
    );
}

#[test]
fn projectless_pa_recommends_team_but_only_human_approval_creates_it() {
    run_managed_chat_fixture(
        "projectless_pa_recommends_team_but_only_human_approval_creates_it",
        ManagedFixture::PaRecommendation,
    );
}

#[test]
fn interrupted_team_lane_recovers_its_real_pi_history_after_restart() {
    run_managed_chat_fixture(
        "interrupted_team_lane_recovers_its_real_pi_history_after_restart",
        ManagedFixture::TeamCrash,
    );
}

#[test]
fn scheduled_job_wakes_its_real_pi_session_without_the_window() {
    run_managed_chat_fixture(
        "scheduled_job_wakes_its_real_pi_session_without_the_window",
        ManagedFixture::NativeSchedule,
    );
}

#[test]
fn denying_team_dependency_download_stops_the_pi_turn() {
    run_managed_chat_fixture(
        "denying_team_dependency_download_stops_the_pi_turn",
        ManagedFixture::TeamPackagesDeny,
    );
}

#[test]
fn projectless_task_runs_in_real_pi_without_fixture_files() {
    run_managed_chat_fixture(
        "projectless_task_runs_in_real_pi_without_fixture_files",
        ManagedFixture::Projectless,
    );
}

#[test]
fn project_run_permissions_enforce_real_pi_tools() {
    run_managed_chat_fixture(
        "project_run_permissions_enforce_real_pi_tools",
        ManagedFixture::RunPermissions,
    );
}

#[test]
fn lane_mode_changes_take_effect_during_real_pi_turn() {
    run_managed_chat_fixture(
        "lane_mode_changes_take_effect_during_real_pi_turn",
        ManagedFixture::TeamModes,
    );
}

#[test]
fn multiple_team_lanes_run_concurrently_on_real_pi() {
    run_managed_chat_fixture(
        "multiple_team_lanes_run_concurrently_on_real_pi",
        ManagedFixture::TeamConcurrent,
    );
}

#[test]
fn solo_chat_uses_the_exact_selected_pi_model() {
    run_managed_chat_fixture(
        "solo_chat_uses_the_exact_selected_pi_model",
        ManagedFixture::ModelChoice,
    );
}

#[test]
fn existing_pi_chat_becomes_team_manager_without_losing_history() {
    run_managed_chat_fixture(
        "existing_pi_chat_becomes_team_manager_without_losing_history",
        ManagedFixture::TeamAdopt,
    );
}

#[test]
fn manager_plan_mode_requires_approval_before_dispatch() {
    run_managed_chat_fixture(
        "manager_plan_mode_requires_approval_before_dispatch",
        ManagedFixture::ManagerPlan,
    );
}

#[test]
fn manager_parks_once_when_plan_turn_settles_without_plan() {
    run_managed_chat_fixture(
        "manager_parks_once_when_plan_turn_settles_without_plan",
        ManagedFixture::Team,
    );
}

#[test]
fn manager_plans_before_queued_channel_chat() {
    run_managed_chat_fixture(
        "manager_plans_before_queued_channel_chat",
        ManagedFixture::Team,
    );
}

#[test]
fn team_gate_success_is_offered_after_real_pi_work() {
    run_managed_chat_fixture(
        "team_gate_success_is_offered_after_real_pi_work",
        ManagedFixture::TeamHumanReview,
    );
}
#[test]
fn team_gate_acceptance_succeeds_on_real_pi() {
    run_managed_chat_fixture(
        "team_gate_acceptance_succeeds_on_real_pi",
        ManagedFixture::TeamAutoReview,
    );
}
#[test]
fn team_gate_failure_blocks_real_pi_work() {
    run_managed_chat_fixture(
        "team_gate_failure_blocks_real_pi_work",
        ManagedFixture::TeamHumanReview,
    );
}
#[test]
fn team_gate_timeout_blocks_real_pi_work() {
    run_managed_chat_fixture(
        "team_gate_timeout_blocks_real_pi_work",
        ManagedFixture::TeamHumanReview,
    );
}

#[test]
fn terminal_owned_pi_streams_live_work_into_tiller() {
    run_managed_chat_fixture(
        "terminal_owned_pi_streams_live_work_into_tiller",
        ManagedFixture::TerminalLive,
    );
}

#[test]
fn manager_retry_plan_is_working_while_pi_answers() {
    run_managed_chat_fixture(
        "manager_retry_plan_is_working_while_pi_answers",
        ManagedFixture::Team,
    );
}

#[test]
fn manager_running_turn_and_reply_have_one_pi_source() {
    run_managed_chat_fixture(
        "manager_running_turn_and_reply_have_one_pi_source",
        ManagedFixture::TeamChat,
    );
}

#[test]
fn pa_uses_available_pi_default_when_only_gpt_is_connected() {
    run_managed_chat_fixture(
        "pa_uses_available_pi_default_when_only_gpt_is_connected",
        ManagedFixture::PaDefault,
    );
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ManagedFixture {
    TerminalLive,
    PaDefault,
    SkillToggle,
    CustomProvider,
    CustomProviderFolderless,
    Script,
    ScriptDeny,
    NativeSchedule,
    TeamCrash,
    PaRecommendation,
    ManagerLink,
    PaMessage,
    PaStatus,
    TeamOutside,
    TeamScript,
    TeamPhoneGrant,
    TeamPackagesDeny,
    TeamPackages,
    TeamCrossReview,
    TeamHumanReview,
    TeamAutoReview,
    TeamGit,
    TeamBudget,
    TeamFailure,
    ManagerPlan,
    TeamAdopt,
    ModelChoice,
    TeamConcurrent,
    TeamModes,
    RunPermissions,
    Projectless,
    Team,
    TeamChat,
    Coding,
    Sustained,
    Assignment,
    Recovery,
    Roots,
    Lifecycle,
}

fn run_managed_chat_fixture(test_name: &str, scenario: ManagedFixture) {
    const FIXTURE: &str = "TILLER_MANAGED_CHAT_CYCLE_FIXTURE";
    if let Some(root) = std::env::var_os(FIXTURE) {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(managed_chat_fixture(std::path::Path::new(&root), scenario));
        return;
    }
    let root = tempfile::tempdir().unwrap();
    if test_name.starts_with("team_gate_") {
        fs::write(root.path().join("gate-case"), test_name).unwrap();
    }
    if test_name == "expired_team_edit_approval_can_be_requested_again_on_the_same_build_task" {
        fs::write(root.path().join("expired-edit-case"), "1").unwrap();
    }
    if test_name
        == "expired_review_approval_does_not_override_a_later_verified_pass_in_the_same_claim"
    {
        fs::write(root.path().join("expired-review-case"), "1").unwrap();
    }
    if test_name == "team_manager_requests_script_approval_and_resumes" {
        fs::write(root.path().join("manager-script-case"), "1").unwrap();
    }
    if test_name == "worktree_lane_respects_owning_project_script_restriction" {
        fs::write(root.path().join("worktree-script-case"), "1").unwrap();
    }
    if test_name == "a_denied_review_write_cannot_complete_a_team_task" {
        fs::write(root.path().join("denied-review-case"), "1").unwrap();
    }
    if test_name == "stopped_review_retries_after_a_writer_dies_during_approval" {
        fs::write(root.path().join("interrupted-review-case"), "1").unwrap();
    }
    if test_name == "a_build_with_verified_writes_can_retry_a_missing_report" {
        fs::write(root.path().join("unreported-build-case"), "1").unwrap();
    }
    if test_name == "manager_retry_plan_is_working_while_pi_answers" {
        fs::write(root.path().join("planning-fail-case"), "1").unwrap();
        fs::write(root.path().join("manager-retry-case"), "1").unwrap();
    }
    if test_name == "manager_running_turn_and_reply_have_one_pi_source" {
        fs::write(root.path().join("manager-live-case"), "1").unwrap();
    }
    if test_name == "manager_parks_once_when_plan_turn_settles_without_plan" {
        fs::write(root.path().join("planning-fail-case"), "1").unwrap();
    }
    if test_name == "manager_plans_before_queued_channel_chat" {
        fs::write(root.path().join("planning-chat-case"), "1").unwrap();
    }
    let agent = root.path().join("empty-pi-agent");
    fs::create_dir(&agent).unwrap();
    if scenario == ManagedFixture::PaDefault {
        fs::write(
            agent.join("settings.json"),
            json!({"defaultProvider":"openai-codex","defaultModel":"fixture-alt"}).to_string(),
        )
        .unwrap();
    }
    let claude = root.path().join("fixture-claude-auth");
    fs::write(&claude, "#!/bin/sh\n[ \"$*\" = 'auth status --json' ] || exit 42\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n").unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    // HP harness (Manager item 1, 7 Dec): the team script test stores a named key, which lives only in a Secret Service.
    // Its child runs on a private D-Bus session with a throwaway gnome-keyring under this tempdir (the smoke rig's
    // pattern), so it never reaches the keyring of the desktop running the tests.
    let mut child = if scenario == ManagedFixture::TeamScript {
        private_keyring_command(root.path())
    } else {
        Command::new(std::env::current_exe().unwrap())
    };
    let result = child
        .args(["--exact", test_name, "--nocapture", "--include-ignored"])
        .env(FIXTURE, root.path())
        .env("PI_CODING_AGENT_DIR", agent)
        .env("WORKBENCH_CLAUDE", claude)
        .status()
        .unwrap();
    assert!(result.success());
}

/// HP harness: this test binary, started inside `dbus-run-session` on a bus with no service directories, after a
/// gnome-keyring holding only a login keyring in `root` (fixed test password) owns org.freedesktop.secrets.
fn private_keyring_command(root: &std::path::Path) -> Command {
    let keyring = root.join("private-keyring");
    fs::create_dir_all(keyring.join("runtime")).unwrap();
    fs::set_permissions(keyring.join("runtime"), fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(keyring.join("bus.conf"), concat!(
        "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN\" \"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">\n",
        "<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><auth>EXTERNAL</auth>",
        "<policy context=\"default\"><allow send_destination=\"*\" eavesdrop=\"true\"/><allow eavesdrop=\"true\"/><allow own=\"*\"/></policy></busconfig>\n",
    )).unwrap();
    let mut command = Command::new("dbus-run-session");
    command
        .env_remove("DBUS_SESSION_BUS_ADDRESS")
        .env("XDG_RUNTIME_DIR", keyring.join("runtime"))
        .env("XDG_DATA_HOME", keyring.join("share"))
        .env("XDG_CACHE_HOME", keyring.join("cache"))
        .arg(format!("--config-file={}", keyring.join("bus.conf").display()))
        .args(["--", "sh", "-c", r#"
            mkdir -p -m 700 "$XDG_CACHE_HOME" "$XDG_DATA_HOME/keyrings"
            printf %s tiller-test-keyring | gnome-keyring-daemon --unlock --foreground --components=secrets >/dev/null 2>&1 &
            keyring=$!
            tries=0
            until dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null | grep -q "boolean true"; do
              tries=$((tries + 1)); [ "$tries" -lt 50 ] || { echo "the test keyring did not start" >&2; kill "$keyring"; exit 1; }
              sleep 0.1
            done
            status=0; "$@" || status=$?
            kill "$keyring" 2>/dev/null || true
            exit "$status"
        "#, "sh"])
        .arg(std::env::current_exe().unwrap());
    command
}

async fn managed_chat_fixture(root: &std::path::Path, scenario: ManagedFixture) {
    use std::sync::Arc;
    use tokio::sync::Notify;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let provider = root.join("fixture-provider.mjs");
    let fixture_gate = if scenario == ManagedFixture::Recovery {
        format!(
            r#"
  pi.on('before_agent_start',async event=>{{
    if(event.prompt!=='Finish the checks after the correction.'||existsSync({go}))return;
    writeFileSync({ready},String(process.pid));
    while(!existsSync({go}))await new Promise(resolve=>setTimeout(resolve,25));
  }});
"#,
            go = json!(root.join("resume-go")),
            ready = json!(root.join("resume-ready"))
        )
    } else if scenario == ManagedFixture::Assignment {
        format!(
            r#"
  pi.on('session_shutdown',async (_,ctx)=>{{
    if(!process.argv.includes('claude-code-cli')||existsSync({go}))return;
    const result=ctx.sessionManager.getBranch().at(-1);
    if(result?.message?.role!=='assistant'||!JSON.stringify(result.message.content).includes('WF_WORKER_RESULT'))return;
    writeFileSync({ready},String(process.pid));
    while(!existsSync({go}))await new Promise(resolve=>setTimeout(resolve,25));
  }});
"#,
            go = json!(root.join("worker-shutdown-go")),
            ready = json!(root.join("worker-shutdown-ready"))
        )
    } else {
        String::new()
    };
    fixture_pi::write_provider(
        &provider,
        port,
        if scenario == ManagedFixture::PaDefault {
            "['openai-codex']"
        } else {
            "['openai-codex','claude-code-cli','fixture-provider']"
        },
        &fixture_gate,
    );
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let endpoint = Router::new().route("/v1/chat/completions", axum::routing::post({
        let entered = Arc::clone(&entered);
        let release = Arc::clone(&release);
        let dossier = root.to_path_buf();
        move |axum::Json(body): axum::Json<Value>| {
            let entered = Arc::clone(&entered);
            let release = Arc::clone(&release);
            let dossier = dossier.clone();
            async move {
                let messages = body["messages"].as_array().unwrap();
                // Naming the chat is a question of its own. It quotes the user's message, so it must not count as the turn.
                if messages.last().is_some_and(|message| message["content"].to_string().contains("Write a title for a chat")) {
                    return fixture_completion(0, None, "NONE").into_response();
                }
                let _ = fs::write(dossier.join("fixture-provider-non-title"), b"yes");
                if matches!(scenario,ManagedFixture::Script|ManagedFixture::ScriptDeny) {
                    let invoked=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="script_run");
                    if !invoked {return fixture_completion(messages.len(),Some(("script_run",json!({"name":"fixture","arguments":[]}))),"").into_response();}
                    return fixture_completion(messages.len(),None,"Script fixture finished.").into_response();
                }
                if scenario==ManagedFixture::SkillToggle {
                    let latest=messages.iter().rev().find(|m|m["role"]=="user").map(|m|m["content"].to_string()).unwrap_or_default();
                    let system=messages.iter().filter(|m|m["role"]=="system").map(|m|m["content"].to_string()).collect::<String>();
                    if latest.contains("skill-before") || latest.contains("skill-restored") {assert!(system.contains("fixture-skill"),"Skill missing from Pi system prompt: {system}");}
                    if latest.contains("skill-after") {assert!(!system.contains("fixture-skill"),"Disabled skill remained in Pi prompt: {system}");}
                    return fixture_completion(messages.len(),None,if latest.contains("skill-before") {"First skill turn done."} else if latest.contains("skill-restored") {"Restored skill turn done."} else {"Second skill turn done."}).into_response();
                }
                if scenario==ManagedFixture::TerminalLive {
                    let latest=messages.iter().rev().find(|m|m["role"]=="user").map(|m|m["content"].to_string()).unwrap_or_default();
                    if latest.contains("Seed the terminal fixture") {
                        return fixture_completion(messages.len(),None,"Seed completed.").into_response();
                    }
                    let has_result=messages.iter().any(|m| m["role"]=="tool");
                    if !has_result {
                        return fixture_completion(messages.len(),Some(("bash",json!({"command":"printf TERMINAL_STARTED; i=0; while [ $i -lt 50 ]; do printf 'line%02d\\n' $i; i=$((i+1)); done; head -c 9000 /dev/zero | tr '\\0' x; printf '\\n'; sleep 5; printf TERMINAL_FINISHED"}))),"").into_response();
                    }
                    let continuation=messages.iter().rev().find(|message|message["role"]=="user").is_some_and(|message|message["content"].to_string().contains("Continue from Tiller"));
                    if continuation {
                        assert!(messages.iter().any(|message|message["role"]=="assistant" && message["content"].to_string().contains("Terminal work complete.")),"Tiller did not resume the terminal history");
                        return fixture_completion(messages.len(),None,"Continued in Tiller.").into_response();
                    }
                    fs::write(dossier.join("terminal-tool-finished"),"1").unwrap();
                    while !dossier.join("terminal-answer-release").exists() {tokio::time::sleep(Duration::from_millis(25)).await;}
                    return fixture_completion(messages.len(),None,"Terminal work complete.").into_response();
                }
                if scenario==ManagedFixture::PaDefault { return fixture_completion(messages.len(),None,"PA default answered.").into_response(); }
                if scenario==ManagedFixture::CustomProviderFolderless {
                    return fixture_completion(messages.len(),None,"Third provider completed." ).into_response();
                }
                if scenario==ManagedFixture::CustomProvider {
                    let invoked=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="write");
                    if !invoked {return fixture_completion(messages.len(),Some(("write",json!({"path":"third-provider.txt","content":"created by third provider\n"}))),"").into_response();}
                    return fixture_completion(messages.len(),None,"Third provider completed.").into_response();
                }
                if scenario==ManagedFixture::NativeSchedule {
                    let latest=messages.iter().rev().find(|m|m["role"]=="user").map(|m|m["content"].to_string()).unwrap_or_default();
                    if latest.contains("Scheduled fixture wakes") {return fixture_completion(messages.len(),None,"Scheduled fixture completed.").into_response();}
                    let invoked=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="cron_create");
                    if !invoked {return fixture_completion(messages.len(),Some(("cron_create",json!({"cron":"@every 30s","prompt":"Scheduled fixture wakes","recurring":false,"timezone":"UTC"}))),"").into_response();}
                    return fixture_completion(messages.len(),None,"Schedule created.").into_response();
                }
                if scenario==ManagedFixture::PaRecommendation {
                    let latest=messages.iter().rev().find(|m|m["role"]=="user").map(|m|m["content"].to_string()).unwrap_or_default();
                    if latest.contains("Team recommendation was approved") {
                        fs::write(dossier.join("fixture-pa-decision-provider-seen"), "yes").unwrap();
                        return fixture_completion(messages.len(),None,"PA noted the approved team.").into_response();
                    }
                    let invoked=|tool:&str|messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]==tool);
                    let project=fs::read_to_string(dossier.join("recommended-project")).unwrap();
                    if !invoked("pa_team_templates") {return fixture_completion(messages.len(),Some(("pa_team_templates",json!({"projectId":project}))),"").into_response();}
                    if !invoked("pa_recommend_team") {
                        let spec:Value=serde_json::from_slice(&fs::read(dossier.join("recommended-spec.json")).unwrap()).unwrap();
                        return fixture_completion(messages.len(),Some(("pa_recommend_team",json!({"projectId":project,"reason":"The project needs a delivery team.","spec":spec}))),"").into_response();
                    }
                    return fixture_completion(messages.len(),None,"Recommendation ready for your decision.").into_response();
                }
                if scenario==ManagedFixture::ManagerLink {
                    let last_user=messages.iter().rposition(|m|m["role"]=="user").unwrap_or(0);
                    let latest=messages[last_user]["content"].to_string();
                    if latest.contains("Cross-team question") {return fixture_completion(messages.len(),None,"Other manager replied.").into_response();}
                    if latest.contains("Other manager replied") {return fixture_completion(messages.len(),None,"Source received manager reply.").into_response();}
                    if latest.contains("Periodic team check") {return fixture_completion(messages.len(),None,"").into_response();}
                    if latest.contains("Ask other manager") {
                        let invoked=messages[last_user..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="team_contact");
                        if !invoked {
                            let project=fs::read_to_string(dossier.join("linked-project")).unwrap();let team=fs::read_to_string(dossier.join("linked-team")).unwrap();
                            return fixture_completion(messages.len(),Some(("team_contact",json!({"projectId":project,"teamId":team,"message":"Cross-team question"}))),"").into_response();
                        }
                    }
                    return fixture_completion(messages.len(),None,"Source asked manager.").into_response();
                }
                if scenario==ManagedFixture::PaMessage {
                    let last_user=messages.iter().rposition(|m|m["role"]=="user").unwrap_or(0);
                    let latest=messages[last_user]["content"].to_string();
                    if latest.contains("PA asks fixture status") {return fixture_completion(messages.len(),None,"Manager confirms the fixture is ready.").into_response();}
                    if latest.contains("Manager confirms the fixture is ready") {return fixture_completion(messages.len(),None,"PA brought the manager reply.").into_response();}
                    if latest.contains("Periodic team check") {return fixture_completion(messages.len(),None,"").into_response();}
                    let invoked=messages[last_user..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="pa_message");
                    if !invoked {
                        let project=fs::read_to_string(dossier.join("pa-project")).unwrap();
                        let team=fs::read_to_string(dossier.join("pa-team")).unwrap();
                        return fixture_completion(messages.len(),Some(("pa_message",json!({"projectId":project,"teamId":team,"message":"PA asks fixture status"}))),"").into_response();
                    }
                    return fixture_completion(messages.len(),None,"PA asked the manager.").into_response();
                }
                if scenario==ManagedFixture::PaStatus {
                    let invoked=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="pa_status");
                    if !invoked {return fixture_completion(messages.len(),Some(("pa_status",json!({}))),"").into_response();}
                    return fixture_completion(messages.len(),None,"PA status checked.").into_response();
                }
                if matches!(scenario, ManagedFixture::TeamCrash | ManagedFixture::TeamOutside | ManagedFixture::TeamScript | ManagedFixture::TeamPhoneGrant | ManagedFixture::Team | ManagedFixture::TeamChat | ManagedFixture::TeamFailure | ManagedFixture::TeamBudget | ManagedFixture::TeamGit | ManagedFixture::TeamAutoReview | ManagedFixture::TeamHumanReview | ManagedFixture::TeamCrossReview | ManagedFixture::TeamPackages | ManagedFixture::TeamPackagesDeny | ManagedFixture::TeamModes | ManagedFixture::TeamConcurrent | ManagedFixture::TeamAdopt | ManagedFixture::ManagerPlan) {
                    let invoked = |name: &str| messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten())
                        .any(|c|c["function"]["name"]==name);
                    let assignment = messages.iter().any(|m|m["role"]=="user"
                        && m["content"].to_string().contains("Work on the approved team task"));
                    let latest = messages.iter().rev().find(|m|m["role"]=="user").map(|m|m["content"].to_string()).unwrap_or_default();
                    let denied_review = dossier.join("denied-review-case").exists();
                    let interrupted_review = dossier.join("interrupted-review-case").exists();
                    if assignment && (denied_review || interrupted_review || dossier.join("expired-review-case").exists()) {
                        let last_user=messages.iter().rposition(|m|m["role"]=="user").unwrap();
                        let calls=|| messages[last_user..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten());
                        let writes=calls().filter(|call|call["function"]["name"]=="write").count();
                        let expected_writes=if denied_review || interrupted_review {1} else {2};
                        let tool=if writes<expected_writes {
                            Some(("write",json!({"path":"review-verdict.md","content":"# PASS\nVerified the fixture.\n"})))
                        } else if !calls().any(|call|call["function"]["name"]=="team_finish") {
                            let task=fs::read_to_string(dossier.join("approved-task")).unwrap();
                            Some(("team_finish",json!({"taskId":task,"outcome":"complete","summary":"Verified the project and saved PASS."})))
                        } else {None};
                        return fixture_completion(messages.len(),tool,"Review turn settled.").into_response();
                    }
                    if assignment && dossier.join("unreported-build-case").exists() {
                        let last_user=messages.iter().rposition(|m|m["role"]=="user").unwrap();
                        let invoked=|name: &str| messages[last_user..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten())
                            .any(|call|call["function"]["name"]==name);
                        let retry=dossier.join("unreported-build-retry").exists();
                        let tool=if !retry && !invoked("write") {
                            Some(("write",json!({"path":"hello-world.html","content":PAGE})))
                        } else if retry && !invoked("read") {
                            Some(("read",json!({"path":"hello-world.html"})))
                        } else if retry && !invoked("team_finish") {
                            let id=fs::read_to_string(dossier.join("approved-task")).unwrap();
                            Some(("team_finish",json!({"taskId":id,"outcome":"complete","summary":"Read the verified file from the previous attempt."})))
                        } else {None};
                        return fixture_completion(messages.len(),tool,"The requested page is present.").into_response();
                    }
                    if assignment && dossier.join("expired-edit-case").exists() {
                        let last_user=messages.iter().rposition(|m|m["role"]=="user").unwrap();
                        let invoked=|name: &str| messages[last_user..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten())
                            .any(|call|call["function"]["name"]==name);
                        let tool=if !invoked("read") {
                            Some(("read",json!({"path":"elroy.html"})))
                        } else if !invoked("write") {
                            Some(("write",json!({"path":"elroy.html","content":PAGE})))
                        } else if dossier.join("team-project/elroy.html").is_file() && !invoked("team_finish") {
                            let task=fs::read_to_string(dossier.join("approved-task")).unwrap();
                            Some(("team_finish",json!({"taskId":task,"outcome":"complete","summary":"Created elroy.html."})))
                        } else {None};
                        return fixture_completion(messages.len(),tool,"Build turn settled.").into_response();
                    }

                    if scenario == ManagedFixture::TeamScript && dossier.join("manager-script-case").exists() && !assignment && latest.contains("Run the manager fixture script") {
                        let tool = if invoked("script_run") { None } else { Some(("script_run",json!({"name":"fixture","arguments":["check"]}))) };
                        return fixture_completion(messages.len(),tool,"Manager script finished.").into_response();
                    }
                    if scenario==ManagedFixture::TeamChat && dossier.join("manager-live-case").exists() && latest.contains("Hello manager") {
                        fs::write(dossier.join("manager-live-started"),"1").unwrap();
                        while !dossier.join("manager-live-release").exists() {tokio::time::sleep(Duration::from_millis(25)).await;}
                        return fixture_completion(messages.len(),None,"Hello from manager.").into_response();
                    }
                    if scenario==ManagedFixture::Team && dossier.join("manager-retry-case").exists() && dossier.join("manager-retry-requested").exists() && fixture_pi::asks_for_plan(&latest) {
                        fs::write(dossier.join("manager-retry-started"),"1").unwrap();
                        while !dossier.join("manager-retry-release").exists() {tokio::time::sleep(Duration::from_millis(25)).await;}
                        let turn=messages.iter().rposition(|m|m["role"]=="user").unwrap_or(0);
                        let planned=messages[turn..].iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).any(|c|c["function"]["name"]=="team_plan");
                        return fixture_completion(messages.len(),(!planned).then(||fixture_pi::team_plan_call(Value::Null)),"Submitted.").into_response();
                    }
                    if scenario==ManagedFixture::Team && dossier.join("planning-fail-case").exists() && fixture_pi::asks_for_plan(&latest) {
                        return fixture_completion(messages.len(),None,fixture_pi::PLAN_FAIL_ANSWER).into_response();
                    }
                    if scenario == ManagedFixture::TeamFailure && assignment {
                        return (StatusCode::BAD_REQUEST, axum::Json(json!({"error":{"message":"Fixture provider rejected lane request","type":"invalid_request_error"}}))).into_response();
                    }
                    if scenario == ManagedFixture::ManagerPlan && !assignment && latest.contains("Build a hello world") {
                        if !invoked("team_action") {
                            return fixture_completion(messages.len(),Some(("team_action",json!({"operation":"assign","laneId":"unused","taskId":"unused"}))),"").into_response();
                        }
                        if !invoked("team_pull") {
                            return fixture_completion(messages.len(),Some(("team_pull",json!({"input":{"action":"push"}}))),"").into_response();
                        }
                    }
                    if scenario == ManagedFixture::TeamAdopt && latest.contains("Before joining the team") {
                        return fixture_completion(messages.len(),None,"The original chat is intact.").into_response();
                    }
                    if latest.contains("Fixture reviewer bootstrap") || latest.contains("Independently derive the contract from the original sources") {
                        let count=messages.iter().flat_map(|message|message["tool_calls"].as_array().into_iter().flatten())
                            .filter(|call|call["function"]["name"]=="review_record").count();
                        let head=fs::read_to_string(dossier.join("reviewer-head")).unwrap();
                        let args=match count {
                            0 => Some(json!({"ticket":"FIXTURE-1","head":head.trim(),"stage":"inventory","sources":"Fixture task","coverage":"Review hello world"})),
                            1 => Some(json!({"ticket":"FIXTURE-1","head":head.trim(),"stage":"probe","path":"hello-world.html","before":"Hello, World!","after":"Wrong"})),
                            2 => Some(json!({"ticket":"FIXTURE-1","head":head.trim(),"stage":"result","verdict":"PASS","findings":"The page has the required heading.","rerun":"Ran the heading check.","mutation":"The check rejected the changed heading."})),
                            _ => None,
                        };
                        if let Some(args)=args {return fixture_completion(messages.len(),Some(("review_record",args)),"").into_response();}
                        return fixture_completion(messages.len(),None,"Reviewer bootstrapped.").into_response();
                    }
                    if matches!(scenario,ManagedFixture::TeamAutoReview|ManagedFixture::TeamCrossReview) && !assignment && latest.contains("Fixture start review") {
                        if !invoked("team_request_review") {
                            let task=fs::read_to_string(dossier.join("auto-review-task")).unwrap();
                            return fixture_completion(messages.len(),Some(("team_request_review",json!({"taskId":task}))),"").into_response();
                        }
                        return fixture_completion(messages.len(),None,"Independent review started.").into_response();
                    }
                    if matches!(scenario,ManagedFixture::TeamAutoReview|ManagedFixture::TeamCrossReview) && !assignment && latest.contains("Fixture retry review") {
                        let count=messages.iter().flat_map(|message|message["tool_calls"].as_array().into_iter().flatten())
                            .filter(|call|call["function"]["name"]=="team_request_review").count();
                        if count<2 {
                            let task=fs::read_to_string(dossier.join("auto-review-task")).unwrap();
                            return fixture_completion(messages.len(),Some(("team_request_review",json!({"taskId":task}))),"").into_response();
                        }
                        return fixture_completion(messages.len(),None,"Review request recovered.").into_response();
                    }
                    if matches!(scenario,ManagedFixture::TeamAutoReview|ManagedFixture::TeamCrossReview) && !assignment && latest.contains("Fixture accept reviewed work") {
                        if !invoked("team_verify") {
                            let task=fs::read_to_string(dossier.join("auto-review-task")).unwrap();
                            return fixture_completion(messages.len(),Some(("team_verify",json!({"taskId":task}))),"").into_response();
                        }
                        if !invoked("team_review") {
                            let task=fs::read_to_string(dossier.join("auto-review-task")).unwrap();
                            let checkpoint=fs::read_to_string(dossier.join("auto-review-entry")).unwrap();
                            return fixture_completion(messages.len(),Some(("team_review",json!({"taskId":task,"entryId":checkpoint,"note":"Reviewed the independent proof and gate."}))),"").into_response();
                        }
                        return fixture_completion(messages.len(),None,"Manager reviewed the work.").into_response();
                    }
                    if !assignment && latest.contains("Periodic team check") {
                        let answer=if scenario == ManagedFixture::TeamConcurrent {"Manager checked active lanes."} else {""};
                        return fixture_completion(messages.len(),None,answer).into_response();
                    }
                    if scenario == ManagedFixture::TeamConcurrent {
                        if assignment && !invoked("write") {
                            let n = if latest.contains("Parallel one") { 0 } else { 1 };
                            assert!(latest.contains(&format!("Acceptance {n}")) && latest.contains(&format!("Verify {n}")),"{latest}");
                            assert!(latest.contains("2030-01-01T12:00:00Z") && latest.contains("fixture-main"),"{latest}");
                            let expected=dossier.join(if n==0 {"concurrent-project"} else {"concurrent-other-project"});
                            assert!(latest.contains(expected.to_str().unwrap()),"{latest}");
                            fs::write(dossier.join(format!("concurrent-start-{n}")), "ready").unwrap();
                            while !dossier.join("concurrent-release").exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
                            return fixture_completion(messages.len(),Some(("write",json!({"path":format!("parallel-{n}.txt"),"content":format!("lane {n}\n")}))),"").into_response();
                        }
                        if assignment && !invoked("team_finish") {
                            let n = if latest.contains("Parallel one") { 0 } else { 1 };
                            let task=fs::read_to_string(dossier.join(format!("concurrent-task-{n}"))).unwrap();
                            return fixture_completion(messages.len(),Some(("team_finish",json!({"taskId":task,"outcome":"ready_for_review","summary":"Parallel task finished."}))),"").into_response();
                        }
                        if !assignment && !invoked("team_plan") {
                            return fixture_completion(messages.len(),Some(("team_plan",json!({"text":"Run both tasks.","tasks":[
                                {"title":"Parallel one","laneId":null,"sourceRef":"T-1","acceptanceCriteria":["Acceptance 0"],"definitionOfDone":["Verify 0"],"deadline":"2030-01-01T12:00:00Z"},
                                {"title":"Parallel two","laneId":null,"sourceRef":"T-2","acceptanceCriteria":["Acceptance 1"],"definitionOfDone":["Verify 1"],"deadline":"2030-01-01T12:00:00Z"}
                            ]}))),"").into_response();
                        }
                    }
                    if scenario == ManagedFixture::TeamModes && assignment {
                        let writes = messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten())
                            .filter(|call|call["function"]["name"]=="write").count();
                        if writes < 2 {
                            fs::write(dossier.join(format!("lane-mode-wait-{writes}")), "ready").unwrap();
                            let release=dossier.join(format!("lane-mode-release-{writes}"));
                            while !release.exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
                            return fixture_completion(messages.len(),Some(("write",json!({"path":"hello-world.html","content":PAGE}))),"").into_response();
                        }
                    }
                    if scenario == ManagedFixture::TeamPhoneGrant && assignment {
                        let writes=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).filter(|c|c["function"]["name"]=="write").count();
                        if writes<2 {return fixture_completion(messages.len(),Some(("write",json!({"path":format!("lane-edit-{writes}.txt"),"content":format!("edit {writes}\n")}))),"").into_response();}
                        return fixture_completion(messages.len(),None,"Lane edits finished.").into_response();
                    }
                    if scenario == ManagedFixture::TeamScript && assignment {
                        if !invoked("script_run") {return fixture_completion(messages.len(),Some(("script_run",json!({"name":"fixture","arguments":[]}))),"").into_response();}
                        return fixture_completion(messages.len(),None,"Lane script finished.").into_response();
                    }
                    if scenario == ManagedFixture::TeamOutside && assignment {
                        let writes=messages.iter().flat_map(|m|m["tool_calls"].as_array().into_iter().flatten()).filter(|c|c["function"]["name"]=="write").count();
                        if writes<3 {
                            let path=if writes==2 {dossier.join("outside-ungranted")} else {dossier.join("outside-granted")}.join(format!("{writes}.txt"));
                            return fixture_completion(messages.len(),Some(("write",json!({"path":path,"content":format!("result {writes}\n")}))),"").into_response();
                        }
                    }
                    if scenario==ManagedFixture::TeamCrash && assignment && !invoked("write") {
                        if !dossier.join("crash-release").exists() {
                            fs::write(dossier.join("crash-ready"),"ready").unwrap();
                            while !dossier.join("crash-release").exists(){tokio::time::sleep(Duration::from_millis(20)).await;}
                        }else {assert!(latest.contains("interrupted by shutdown"),"Recovery must tell Pi to inspect its prior work: {latest}");}
                        return fixture_completion(messages.len(),Some(("write",json!({"path":"hello-world.html","content":PAGE}))),"").into_response();
                    }
                    if scenario == ManagedFixture::TeamBudget && !assignment && latest.contains("Hello manager") {
                        let (headers, body)=fixture_completion(messages.len(),None,"Hello from manager.");
                        let usage=json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat","choices":[],"usage":{"prompt_tokens":9,"completion_tokens":1,"total_tokens":10}});
                        return (headers,body.replace("data: [DONE]",&format!("data: {usage}\n\ndata: [DONE]"))).into_response();
                    }
                    if matches!(scenario, ManagedFixture::TeamChat | ManagedFixture::TeamFailure | ManagedFixture::TeamGit | ManagedFixture::TeamAutoReview | ManagedFixture::TeamHumanReview | ManagedFixture::TeamCrossReview | ManagedFixture::TeamPackages | ManagedFixture::TeamPackagesDeny | ManagedFixture::TeamAdopt) && !assignment && latest.contains("Hello manager") {
                        return fixture_completion(messages.len(),None,"Hello from manager.").into_response();
                    }
                    if scenario == ManagedFixture::TeamAdopt && !assignment && latest.contains("Hello lane") {
                        return fixture_completion(messages.len(),None,"Hello from the existing lane.").into_response();
                    }
                    let package_calls=messages.iter().flat_map(|message|message["tool_calls"].as_array().into_iter().flatten()).filter(|call|call["function"]["name"]=="prepare_npm_dependencies").count();
                    let package_scenario=matches!(scenario,ManagedFixture::TeamPackages|ManagedFixture::TeamPackagesDeny);
                    let tool = if package_scenario && assignment && package_calls<1 {
                        Some(("prepare_npm_dependencies",json!({})))
                    } else if !package_scenario && assignment && !invoked("write") {
                        Some(("write",json!({"path":"hello-world.html","content":PAGE})))
                    } else if matches!(scenario,ManagedFixture::TeamGit|ManagedFixture::TeamAutoReview|ManagedFixture::TeamHumanReview|ManagedFixture::TeamCrossReview) && assignment && !invoked("git_stage") {
                        Some(("git_stage",json!({"paths":["hello-world.html"]})))
                    } else if matches!(scenario,ManagedFixture::TeamGit|ManagedFixture::TeamAutoReview|ManagedFixture::TeamHumanReview|ManagedFixture::TeamCrossReview) && assignment && !invoked("git_commit") {
                        Some(("git_commit",json!({"paths":["hello-world.html"],"message":"Add hello world","author_name":"Fixture","author_email":"fixture@example.invalid"})))
                    } else if assignment && !invoked("team_finish") {
                        let path = dossier.join("approved-task");
                        while !path.exists() { tokio::time::sleep(Duration::from_millis(20)).await; }
                        let task=fs::read_to_string(path).unwrap();
                        Some(("team_finish",json!({"taskId":task,"outcome":if scenario==ManagedFixture::TeamChat {"complete"} else {"ready_for_review"},"summary":"Wrote hello-world.html for operator review."})))
                    } else if !assignment && !invoked("team_plan") {
                        Some(fixture_pi::team_plan_call(if matches!(scenario,ManagedFixture::TeamGit|ManagedFixture::TeamAutoReview|ManagedFixture::TeamHumanReview|ManagedFixture::TeamCrossReview) {json!("FIXTURE-1")} else {Value::Null}))
                    } else {None};
                    if scenario == ManagedFixture::Team && tool.is_none() && !assignment && !dossier.join("release-team-stream").exists() {
                        return delayed_team_reply(dossier.join("release-team-stream"));
                    }
                    return fixture_completion(messages.len(),tool,"Submitted.").into_response();
                }
                if scenario == ManagedFixture::Roots {
                    let (tool, answer) = roots_fixture_response(&dossier, messages);
                    return fixture_completion(messages.len(),tool,answer).into_response();
                }
                if scenario == ManagedFixture::Assignment {
                    let (tool, answer) = assignment_fixture_response(messages);
                    if answer == "Reviewer available." {
                        entered.notify_one();
                        release.notified().await;
                    }
                    return fixture_completion(messages.len(), tool, answer).into_response();
                }
                if scenario == ManagedFixture::Lifecycle {
                    let user = messages.iter().rposition(|message|message["role"]=="user").unwrap();
                    let input = messages[user]["content"].to_string();
                    if input.contains("Run the stop and retry fixture") {
                        let checked = messages[user+1..].iter().any(|message|message["role"]=="tool");
                        return if checked {
                            fixture_completion(messages.len(),None,"The retried command completed.")
                        } else {
                            fixture_completion(messages.len(),Some(("bash",json!({
                                "command":"printf 'FIXTURE_BASH_STARTED\n'; until grep -qx go retry.txt; do sleep 0.1; done; printf 'FIXTURE_BASH_COMPLETED\n'"
                            }))),"")
                        }.into_response();
                    }
                    let answer = if input.contains("<conversation>") || input.contains("# Conversation") {
                        assert!(input.contains("Keep the list of plants and next work."), "{input}");
                        "Compacted fixture: purple iris, thyme, and yellow daffodil."
                    } else if input.contains("What three plants") {
                        "Purple iris, thyme, and yellow daffodil."
                    } else if input.contains("Read the compacted fixture") {
                        assert!(messages.iter().any(|message| message["content"].to_string()
                            .contains("Compacted fixture: purple iris")), "{messages:?}");
                        "Resumed the compacted conversation."
                    } else if input.contains("Continue after taking ownership") {
                        assert!(messages.iter().any(|message|message["content"]=="The retried command completed."),
                            "{messages:?}");
                        "The terminal continued the same native history."
                    } else {
                        "Remembered the three plants."
                    };
                    return fixture_completion(messages.len(), None, answer).into_response();
                }
                let users: Vec<String> = messages.iter().filter(|m| m["role"] == "user")
                    .map(|m| m["content"].to_string()).collect();
                let steering = users.iter().any(|text| text.contains("Start the live input fixture"));
                let turn = messages.iter().filter(|message| message["role"] == "tool").count();
                let latest = users.last().map(String::as_str).unwrap_or_default();
                if scenario == ManagedFixture::Projectless && latest.contains("Recall original fixture") {
                    assert!(messages.iter().any(|message| message["role"] == "assistant" && message["content"].to_string().contains("Independent session finished.")), "Pi did not receive the original conversation");
                    return fixture_completion(turn, None, "Remembered original session.").into_response();
                }
                if latest.contains("MODEL_SWITCH_BARRIER") {
                    fs::write(dossier.join("model-switch-wait"),"ready").unwrap();
                    while !dossier.join("model-switch-release").exists() {tokio::time::sleep(Duration::from_millis(20)).await;}
                    return fixture_completion(turn,None,"Barrier turn finished.").into_response();
                }
                if latest.contains("PERMISSION_FIXTURE") {
                    let tool = match turn {
                        0 => Some(("write", json!({"path":"permission-fixture.txt","content":"written by Pi\n"}))),
                        1 => Some(("bash", json!({"command":"printf permission-fixture"}))),
                        _ => None,
                    };
                    return fixture_completion(turn, tool, "Permission fixture finished.").into_response();
                }
                let independent = latest.contains("Complete the independent session fixture");
                let long = latest.contains("Run the sustained process fixture");
                let tool = if long && turn == 0 {
                    Some(("bash", json!({"command":"printf 'Started\\n'; sleep 305; printf 'Sustained process finished\\n'"})))
                } else if steering && turn == 0 && latest.contains("Start the live input fixture") {
                    entered.notify_one();
                    release.notified().await;
                    Some(("bash", json!({"command":"while ! grep -qx go barrier.txt; do sleep 0.1; done; printf LIVE_BOUNDARY"})))
                } else if steering || independent || long {
                    None
                } else { match turn {
                    0 => Some(("read", json!({"path":"answer.txt"}))),
                    1 => Some(("write", json!({"path":"answer.txt","content":"wrong\n"}))),
                    2 => Some(("prepare_npm_dependencies",json!({}))),
                    3 => {
                        let result = messages.iter().rev().find(|message| message["role"]=="tool").unwrap();
                        let ready:Value = serde_json::from_str(result["content"].as_str().unwrap()).unwrap();
                        assert_eq!(ready["archives"],0);
                        Some(("bash",json!({"command":format!("{} && sh check.sh",ready["command"].as_str().unwrap())})))
                    }
                    4 => Some(("write", json!({"path":"answer.txt","content":"correct\n"}))),
                    5 => Some(("bash", json!({"command":"sh check.sh"}))),
                    6 if latest.contains("stage answer.txt") => Some(("git_inspect",json!({"view":"status"}))),
                    7 if latest.contains("stage answer.txt") => Some(("git_stage",json!({"paths":["answer.txt"]}))),
                    8 if latest.contains("commit it locally") => Some(("git_commit",json!({"paths":["answer.txt"],
                        "message":"Verify managed edit","author_name":"Fixture","author_email":"fixture@example.invalid"}))),
                    6..=9 => None,
                    _ => panic!("Unexpected fixture turn {turn}"),
                }};
                let answer = if latest.contains("Finish the checks after the correction.") {"Recovered instruction received."}
                    else if long {"Sustained fixture complete."}
                    else if independent {"Independent session finished."}
                    else if !steering {"Corrected fixture and verified."}
                    else if latest.contains("Follow-up fixture input") {"Finished follow-up."}
                    else if latest.contains("Steering fixture input") {"Consumed the correction."}
                    else {"Finished without consuming steering."};
                fixture_completion(turn, tool, answer).into_response()
            }
        }
    }));
    let server = tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap() });
    let state = root.join("tiller-state");
    let mut bundled = tiller_desktop::install_pi(&state).unwrap();
    // Inject a provider extension into this disposable bundle before either
    // provider can make an API request. The real Pi CLI still runs every turn.
    let mut barrier = if root.join("planning-chat-case").exists() {
        format!(
            r#"
import {{existsSync,readdirSync,writeFileSync}} from 'node:fs';
const base={}; const release={};
if (process.argv.some(arg=>arg.endsWith('/native-owner.mjs')) && !existsSync(release)) {{
  const until=Date.now()+20000;
  while(Date.now()<until) {{
    const dirs=existsSync(base)?readdirSync(base):[];
    if(dirs.some(dir=>{{const mail=base+'/'+dir+'/mail'; if(!existsSync(mail))return false; const names=readdirSync(mail);return names.includes('team-plan.json') && names.some(name=>name.startsWith('team-letter-') && name.endsWith('.json'));}})) {{writeFileSync(release,'ready');break;}}
    await new Promise(resolve=>setTimeout(resolve,25));
  }}
  if(!existsSync(release))throw Error('planning and chat mail were not both queued');
}}
"#,
            json!(state.join("native-v1")),
            json!(root.join("planning-chat-release"))
        )
    } else if root.join("manager-retry-case").exists() {
        format!(
            r#"
import {{existsSync,writeFileSync}} from 'node:fs';
if (process.argv.some(arg=>arg.endsWith('/native-owner.mjs')) && existsSync({}) && !existsSync({})) {{
    writeFileSync({},'started');
    const until=Date.now()+30000;
    while(!existsSync({}) && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,25));
    if(!existsSync({})) throw Error('retry startup barrier timed out');
}}
"#,
            json!(root.join("manager-retry-requested")),
            json!(root.join("manager-retry-cli-release")),
            json!(root.join("manager-retry-cli-started")),
            json!(root.join("manager-retry-cli-release")),
            json!(root.join("manager-retry-cli-release"))
        )
    } else {
        String::new()
    };
    if root.join("expired-edit-case").exists() || root.join("expired-review-case").exists() {
        // Only this disposable Pi fixture advances the approval timer. The payload
        // still carries the actual production deadline, which the test asserts.
        barrier.push_str(
            r#"
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = function(callback, delay, ...args) {
  const approvalTimer = typeof delay === 'number' && delay >= 590000 && delay <= 600000
    && new Error().stack?.includes('/native-owner.mjs:');
  return realTimeout(callback, approvalTimer ? 30000 : delay, ...args);
};
"#,
        );
    }
    if scenario == ManagedFixture::TeamAutoReview {
        // Record only bounded, allowlisted error categories in this fixture.
        // Never copy raw process output or its inherited environment.
        barrier.push_str(&format!(r#"
import * as tillerDiagFs from 'node:fs';
const tillerDiagBase = {};
const tillerSessionArg = process.argv.indexOf('--session-id');
const tillerDiagSession = process.argv[tillerSessionArg+1] ?? '';
const tillerDiagPath = /^[0-9a-f-]{{36}}$/.test(tillerDiagSession) ? `${{tillerDiagBase}}/fixture-stderr-${{tillerDiagSession}}-${{process.pid}}.log` : undefined;
const tillerOriginalStderr = process.stderr.write.bind(process.stderr);
process.stderr.write = function(chunk, ...args) {{
  try {{
    const text = String(chunk);
    const category = /This Pi session has another writer/.test(text) ? 'writer_busy'
      : /Earlier session work needs recovery|lane launch needs recovery/.test(text) ? 'recovery_blocked'
      : /ERR_MODULE_NOT_FOUND|Cannot find module/.test(text) ? 'module_missing'
      : /ENOENT/.test(text) ? 'file_missing'
      : /Error|Exception|fatal/i.test(text) ? 'other_error' : 'other_output';
    if (tillerDiagPath) {{
      const size = tillerDiagFs.existsSync(tillerDiagPath) ? tillerDiagFs.statSync(tillerDiagPath).size : 0;
      if (size < 4096) tillerDiagFs.appendFileSync(tillerDiagPath, category+'\n');
    }}
  }} catch {{}}
  return tillerOriginalStderr(chunk, ...args);
}};
"#, json!(root)));
    }
    fixture_pi::wrap_cli(&mut bundled, &provider, &barrier);
    let assets = state.join("provider-assets");
    fixture_pi::write_launch(&state, scenario == ManagedFixture::SkillToggle);
    let restart_pi = PiRuntime {
        node: bundled.node.clone(),
        cli: bundled.cli.clone(),
        sdk: bundled.sdk.clone(),
        claude_bridge: bundled.claude_bridge.clone(),
    };
    let runner = Runner::open_with_pi(&state, ORIGIN.into(), Some(bundled)).unwrap();
    runner
        .set_test_supervisor(std::path::Path::new(env!("CARGO_BIN_EXE_tiller")))
        .unwrap();
    fs::write(assets.join("connect.mjs"),
        "if(process.argv[2]!=='status')process.exit(42);console.log(JSON.stringify({connected:true}));\n").unwrap();
    runner.start_queued().await;
    let router = runner.router();
    if scenario == ManagedFixture::TerminalLive {
        terminal_live_fixture(root, &router, &restart_pi).await;
        server.abort();
        return;
    }
    if matches!(
        scenario,
        ManagedFixture::Script | ManagedFixture::ScriptDeny
    ) {
        let folder = root.join("script-project");
        fs::create_dir(&folder).unwrap();
        let script = root.join("fixture-script");
        fs::write(
            &script,
            "#!/bin/sh\nprintf done > script-result.txt\nprintf SCRIPT_DONE\n",
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
        request(
            &router,
            "/api/connectors/scripts",
            Some(json!({"name":"fixture","command":script,"keys":[]})),
        )
        .await;
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let project = project["id"].as_str().unwrap();
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project,"model":"GPT"})),
        )
        .await;
        let chat = chat["id"].as_str().unwrap();
        request(&router,&format!("/api/chats/{chat}/messages"),Some(json!({"text":"Run the fixture script.","chat_model":"GPT","run_model":"GPT","mode":"Build","delivery":"direct","auto":true,"manual":false}))).await;
        let url = format!("/api/v1/projects/{project}/sessions/{chat}");
        let approval = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let state = request(&router, &url, None).await;
                if let Some(item) = state["approvals"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["tool"] == "script_run")
                {
                    break item.clone();
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Script approval did not appear");
        assert!(!folder.join("script-result.txt").exists());
        assert!(approval["patch"].as_str().unwrap().contains("SHA-256"));
        request(
            &router,
            &format!("{url}/edits/{}", approval["id"].as_str().unwrap()),
            Some(
                json!({"approved":scenario!=ManagedFixture::ScriptDeny,"epoch":approval["epoch"]}),
            ),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let state = request(&router, &url, None).await;
                if state["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["tool"] == "script_run"
                        && if scenario == ManagedFixture::ScriptDeny {
                            entry["error"] == true
                        } else {
                            entry["error"] == false
                                && entry["text"]
                                    .as_str()
                                    .is_some_and(|s| s.contains("SCRIPT_DONE"))
                        }
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi script did not finish");
        if scenario == ManagedFixture::ScriptDeny {
            assert!(!folder.join("script-result.txt").exists());
        } else {
            assert_eq!(
                fs::read_to_string(folder.join("script-result.txt")).unwrap(),
                "done"
            );
        }
        server.abort();
        return;
    }
    if scenario == ManagedFixture::SkillToggle {
        let folder = root.join("skill-project");
        let skill = folder.join(".pi/skills/fixture-skill/SKILL.md");
        fs::create_dir_all(skill.parent().unwrap()).unwrap();
        fs::write(&skill,"---\nname: fixture-skill\ndescription: A fixture skill for testing.\n---\n# Fixture skill\n").unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let project = project["id"].as_str().unwrap();
        request(
            &router,
            &format!("/api/projects/{project}/pi/trust"),
            Some(json!({"decision":"allow"})),
        )
        .await;
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project,"model":"GPT"})),
        )
        .await;
        let chat = chat["id"].as_str().unwrap();
        let send = |text| json!({"text":text,"chat_model":"GPT","run_model":"GPT","auto":false,"manual":false});
        request(
            &router,
            &format!("/api/chats/{chat}/messages"),
            Some(send("skill-before")),
        )
        .await;
        let inventory_url = format!("/api/projects/{project}/pi/resources");
        let skill_path = skill.to_string_lossy().to_string();
        tokio::time::timeout(Duration::from_secs(40), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let inventory = request(&router, &inventory_url, None).await;
                if state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|c| c["id"] == chat && c["busy"] == false)
                    && inventory["inventory"]["resources"]
                        .as_array()
                        .is_some_and(|items| {
                            items.iter().any(|item| {
                                item["path"] == skill_path && item["status"] == "loaded"
                            })
                        })
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi did not report the loaded fixture skill");
        request(
            &router,
            &format!("/api/projects/{project}/pi/skills"),
            Some(json!({"path":skill_path,"enabled":false})),
        )
        .await;
        request(
            &router,
            &format!("/api/chats/{chat}/messages"),
            Some(send("skill-after")),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(40), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let inventory = request(&router, &inventory_url, None).await;
                if state["chats"].as_array().unwrap().iter().any(|c| {
                    c["id"] == chat
                        && c["busy"] == false
                        && c["messages"].as_array().is_some_and(|items| {
                            items.iter().any(|m| m["text"] == "Second skill turn done.")
                        })
                }) && inventory["inventory"]["resources"]
                    .as_array()
                    .is_some_and(|items| {
                        items
                            .iter()
                            .any(|item| item["path"] == skill_path && item["status"] == "disabled")
                    })
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi did not exclude the disabled skill on its next turn");
        request(
            &router,
            &format!("/api/projects/{project}/pi/skills"),
            Some(json!({"path":skill_path,"enabled":true})),
        )
        .await;
        request(
            &router,
            &format!("/api/chats/{chat}/messages"),
            Some(send("skill-restored")),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(40), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let inventory = request(&router, &inventory_url, None).await;
                if state["chats"].as_array().unwrap().iter().any(|c| {
                    c["id"] == chat
                        && c["busy"] == false
                        && c["messages"].as_array().is_some_and(|items| {
                            items
                                .iter()
                                .any(|m| m["text"] == "Restored skill turn done.")
                        })
                }) && inventory["inventory"]["resources"]
                    .as_array()
                    .is_some_and(|items| {
                        items
                            .iter()
                            .any(|item| item["path"] == skill_path && item["status"] == "loaded")
                    })
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi did not restore the enabled skill on its next turn");
        server.abort();
        return;
    }
    if scenario == ManagedFixture::CustomProviderFolderless {
        let (invalid,_) = call(&router,"/api/runs",Some(json!({"task":"Explain the fixture","model":"fixture-provider","model_id":"unknown-model"}))).await;
        assert_eq!(invalid, StatusCode::BAD_REQUEST);
        assert!(
            request(&router, "/api/state", None).await["chats"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let started=request(&router,"/api/runs",Some(json!({"task":"Explain the fixture","model":"fixture-provider","model_id":"fixture-chat"}))).await;
        let chat = started["chatId"].as_str().unwrap();
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let current = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == chat)
                    .unwrap();
                if current["busy"] == false
                    && current["messages"].as_array().is_some_and(|items| {
                        items
                            .iter()
                            .any(|m| m["text"] == "Third provider completed.")
                    })
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("third-provider projectless session timed out");
        server.abort();
        return;
    }
    if scenario == ManagedFixture::CustomProvider {
        let folder = root.join("third-provider-project");
        fs::create_dir(&folder).unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let project = project["id"].as_str().unwrap();
        let started=request(&router,&format!("/api/projects/{project}/runs"),Some(json!({"task":"Write third-provider.txt for the fixture.","model":"fixture-provider","model_id":"fixture-chat","permission":"allow_all"}))).await;
        let run = started["runId"].as_str().unwrap();
        let chat = started["chatId"].as_str().unwrap();
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let current = state["runs"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == run)
                    .unwrap();
                if current["status"] != "Queued" && current["status"] != "Running" {
                    assert_eq!(current["status"], "Completed", "{current}");
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("third provider run timed out");
        let history = request(
            &router,
            &format!("/api/v1/projects/{project}/sessions/{chat}"),
            None,
        )
        .await;
        assert!(
            history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["role"] == "assistant"
                    && entry["model"] == "fixture-chat"
                    && entry["text"] == "Third provider completed."),
            "{history}"
        );
        assert_eq!(
            fs::read_to_string(folder.join("third-provider.txt")).unwrap(),
            "created by third provider\n"
        );
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamCrash {
        crash_recovery_fixture(&router, root, restart_pi).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::NativeSchedule {
        native_schedule_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::ManagerPlan {
        manager_plan_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamAdopt {
        adopt_manager_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::ModelChoice {
        let folder = root.join("model-choice-project");
        fs::create_dir(&folder).unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let project = project["id"].as_str().unwrap();
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project,"model":"GPT"})),
        )
        .await;
        let chat = chat["id"].as_str().unwrap();
        let (status, _) = call(
            &router,
            &format!("/api/chats/{chat}"),
            Some(json!({
                "action":"model","provider":"GPT","model_id":"not-in-pi"
            })),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let selected = request(
            &router,
            &format!("/api/chats/{chat}"),
            Some(json!({
                "action":"model","provider":"GPT","model_id":"fixture-alt"
            })),
        )
        .await;
        assert_eq!(selected["chat"]["model_id"], "fixture-alt");
        request(&router,&format!("/api/chats/{chat}/messages"),Some(json!({
            "text":"Complete the independent session fixture", "chat_model":"GPT", "run_model":"GPT", "auto":false,"manual":false
        }))).await;
        let route = format!("/api/v1/projects/{project}/sessions/{chat}");
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let history = request(&router, &route, None).await;
                if history["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["role"] == "assistant"
                        && entry["model"] == "fixture-alt"
                        && entry["text"] == "Independent session finished."
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi did not use the selected model");
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                if state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|item| item["id"] == chat && item["busy"] == false)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        request(
            &router,
            &format!("/api/chats/{chat}"),
            Some(json!({"action":"provider","provider":"Claude"})),
        )
        .await;
        assert!(
            !state
                .join("native-v1")
                .join(chat)
                .join("agent-model.json")
                .exists()
        );
        request(
            &router,
            &format!("/api/chats/{chat}"),
            Some(json!({"action":"provider","provider":"GPT"})),
        )
        .await;
        let snapshot = request(&router, "/api/state", None).await;
        let chat_state = snapshot["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == chat)
            .unwrap();
        assert!(chat_state["model_id"].is_null());
        request(&router,&format!("/api/chats/{chat}/messages"),Some(json!({
            "text":"MODEL_SWITCH_BARRIER", "chat_model":"GPT", "run_model":"GPT", "auto":false,"manual":false
        }))).await;
        tokio::time::timeout(Duration::from_secs(30), async {
            while !root.join("model-switch-wait").exists() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        let selected = request(
            &router,
            &format!("/api/chats/{chat}"),
            Some(json!({
                "action":"model","provider":"GPT","model_id":"fixture-alt"
            })),
        )
        .await;
        assert_eq!(selected["pending"], true);
        fs::write(root.join("model-switch-release"), "go").unwrap();
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                if state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|item| item["id"] == chat && item["busy"] == false)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        request(&router,&format!("/api/chats/{chat}/messages"),Some(json!({
            "text":"Complete the independent session fixture", "chat_model":"GPT", "run_model":"GPT", "auto":false,"manual":false
        }))).await;
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let history = request(&router, &route, None).await;
                let replies = history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|entry| {
                        entry["role"] == "assistant"
                            && entry["model"] == "fixture-alt"
                            && entry["text"] == "Independent session finished."
                    })
                    .count();
                if replies >= 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Pi did not use the pending model on the next turn");
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamConcurrent {
        concurrent_team_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamModes {
        lane_mode_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamPhoneGrant {
        team_phone_grant_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamScript {
        if root.join("manager-script-case").exists() {
            manager_script_fixture(&router, root).await;
        } else {
            team_script_fixture(&router, root).await;
        }
        server.abort();
        return;
    }
    if scenario == ManagedFixture::TeamOutside {
        outside_lane_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::PaDefault {
        let pa = request(&router, "/api/pa", None).await;
        let id = pa["chatId"].as_str().unwrap();
        let state = request(&router, "/api/state", None).await;
        let chat = state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == id)
            .unwrap();
        assert!(
            matches!(chat["model"].as_str(), Some("GPT" | "openai-codex")),
            "PA chose an unavailable provider: {chat}"
        );
        assert_eq!(
            chat["model_id"], "fixture-alt",
            "PA must use Pi's configured default model: {chat}"
        );
        let ordinary = request(&router, "/api/chats", Some(json!({}))).await;
        let explicit = request(
            &router,
            "/api/chats",
            Some(json!({"model":"GPT","model_id":"fixture-chat"})),
        )
        .await;
        let current = request(&router, "/api/state", None).await;
        let chats = current["chats"].as_array().unwrap();
        assert_eq!(
            chats
                .iter()
                .find(|chat| chat["id"] == ordinary["id"])
                .unwrap()["model_id"],
            "fixture-alt"
        );
        assert_eq!(
            chats
                .iter()
                .find(|chat| chat["id"] == explicit["id"])
                .unwrap()["model_id"],
            "fixture-chat"
        );
        request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Hello PA","chat_model":chat["model"],"run_model":chat["model"],"auto":false,"manual":false}))).await;
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let chat = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|chat| chat["id"] == id)
                    .unwrap();
                if chat["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["text"] == "PA default answered.")
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("PA did not answer through Pi's available model");
        server.abort();
        return;
    }
    if scenario == ManagedFixture::PaStatus {
        let folder = root.join("pa-status-project");
        fs::create_dir(&folder).unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let pid = project["id"].as_str().unwrap();
        let team_url = format!("/api/v1/projects/{pid}/teams");
        // A template's lanes have no exact model until Pi's model list has been read.
        let mut spec = tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let board = request(&router, &team_url, None).await;
                let spec = board["templates"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["id"] == "review")
                    .unwrap()["spec"]
                    .clone();
                if spec["lanes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|lane| lane["model"]["id"] != "")
                {
                    break spec;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("The template never got Pi's models");
        spec["limits"]["dailyTokens"] = json!(1_000_000);
        for lane in spec["lanes"].as_array_mut().unwrap() {
            lane["dailyTokens"] = json!(200_000);
        }
        spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
        spec["source"] = json!({"kind":"conversation"});
        spec["jobs"] = json!([]);
        let created=request(&router,&format!("{team_url}/commands"),Some(json!({"requestId":"pa-team","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
        let team = created["teamId"].as_str().unwrap();
        let chat = request(&router, "/api/chats", Some(json!({"model":"GPT"}))).await;
        let id = chat["id"].as_str().unwrap();
        let (status,_)=call(&router,"/api/v1/personal-assistant",Some(json!({"sessionId":id,"teams":[{"projectId":"missing","teamId":"missing","canMessage":true}]}))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        request(&router,"/api/v1/personal-assistant",Some(json!({"sessionId":id,"teams":[{"projectId":pid,"teamId":team,"canMessage":false}]}))).await;
        let saved = request(&router, "/api/v1/personal-assistant", None).await;
        assert_eq!(saved["configuration"]["sessionId"], id);
        request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Check my teams.","chat_model":"GPT","run_model":"GPT","auto":false,"manual":false}))).await;
        tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let history = request(
                    &router,
                    &format!("/api/v1/projects/no-project/sessions/{id}"),
                    None,
                )
                .await;
                if history["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["tool"] == "pa_status"
                        && entry["error"] == false
                        && entry["text"]
                            .as_str()
                            .is_some_and(|text| text.contains(team) && text.contains("canMessage"))
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("Projectless Pi did not invoke PA status");
        server.abort();
        return;
    }
    if scenario == ManagedFixture::PaMessage {
        pa_message_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::ManagerLink {
        manager_link_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::PaRecommendation {
        pa_recommendation_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::RunPermissions {
        for mode in ["plan_first", "allow_edits", "allow_all"] {
            let folder = root.join(format!("permission-{mode}"));
            fs::create_dir(&folder).unwrap();
            let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
            let project = project["id"].as_str().unwrap();
            let started = request(&router, &format!("/api/projects/{project}/runs"), Some(json!({
                "task":"PERMISSION_FIXTURE", "model":"GPT", "model_id":"fixture-alt", "permission":mode
            }))).await;
            assert_eq!(started["permission"], mode);
            assert_eq!(started["modelId"], "fixture-alt");
            let run = started["runId"].as_str().unwrap();
            let chat = started["chatId"].as_str().unwrap();
            let session = format!("/api/v1/projects/{project}/sessions/{chat}");
            let mut denied = false;
            tokio::time::timeout(Duration::from_secs(45), async {
                loop {
                    let state = request(&router, "/api/state", None).await;
                    let current = state["runs"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|item| item["id"] == run)
                        .unwrap();
                    if current["status"] != "Queued" && current["status"] != "Running" {
                        assert_eq!(current["status"], "Completed", "{current}");
                        break;
                    }
                    if mode == "allow_edits" && !denied {
                        let history = request(&router, &session, None).await;
                        if let Some(approval) = history["approvals"].as_array().unwrap().first() {
                            assert_eq!(approval["tool"], "bash", "{approval}");
                            let id = approval["id"].as_str().unwrap();
                            request(
                                &router,
                                &format!("{session}/edits/{id}"),
                                Some(json!({
                                    "approved":false, "epoch":approval["epoch"]
                                })),
                            )
                            .await;
                            denied = true;
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            })
            .await
            .unwrap();
            assert_eq!(
                folder.join("permission-fixture.txt").exists(),
                mode != "plan_first"
            );
            let history = request(&router, &session, None).await;
            assert!(
                history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["role"] == "assistant" && entry["model"] == "fixture-alt"),
                "{history}"
            );
            if mode == "allow_edits" {
                assert!(denied, "Edit auto did not ask about the command");
            }
        }
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Projectless {
        let (invalid, _) = call(
            &router,
            "/api/runs",
            Some(json!({
                "task":"Explain a topic", "model":"GPT", "model_id":"not-in-pi"
            })),
        )
        .await;
        assert_eq!(invalid, StatusCode::BAD_REQUEST);
        assert!(
            request(&router, "/api/state", None).await["chats"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        let started = request(&router, "/api/runs", Some(json!({
            "task":"Complete the independent session fixture", "model":"GPT", "model_id":"fixture-alt"
        }))).await;
        let chat = started["chatId"].as_str().unwrap();
        assert!(started["runId"].is_null());
        assert_eq!(started["modelId"], "fixture-alt");
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                let row = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|row| row["id"] == chat)
                    .unwrap();
                if row["busy"] == false {
                    assert_eq!(row["model_id"], "fixture-alt");
                    assert!(
                        row["messages"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|message| message["text"] == "Independent session finished."),
                        "{row}"
                    );
                    assert!(state["runs"].as_array().unwrap().is_empty());
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        let history_dir = state.join("native-v1").join(chat);
        let history = fs::read_dir(history_dir)
            .unwrap()
            .flatten()
            .find(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
            .unwrap();
        let entries = fs::read_to_string(history.path()).unwrap();
        assert!(
            entries
                .lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .any(|entry| entry["message"]["role"] == "assistant"
                    && entry["message"]["model"] == "fixture-alt")
        );
        assert!(!state.join("no-project/calendar.mjs").exists());
        let folder = root.join("folderless-target");
        fs::create_dir(&folder).unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":folder}))).await;
        let project = project["id"].as_str().unwrap();
        let moved = request(
            &router,
            &format!("/api/chats/{chat}/project"),
            Some(json!({"project_id":project})),
        )
        .await;
        let fork = moved["chatId"].as_str().unwrap();
        assert_ne!(fork, chat);
        assert_eq!(moved["sourceChatId"], chat);
        assert_eq!(moved["forked"], true);
        let history = request(
            &router,
            &format!("/api/v1/projects/{project}/sessions/{fork}"),
            None,
        )
        .await;
        assert!(
            history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "Independent session finished.")
        );
        let snapshot = request(&router, "/api/state", None).await;
        let child = snapshot["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == fork)
            .unwrap();
        assert_eq!(child["branch"]["chat_id"], chat);
        assert_eq!(child["project_id"], project);
        assert!(
            snapshot["chats"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == chat)
        );
        request(&router,&format!("/api/chats/{fork}/messages"),Some(json!({
            "text":"Recall original fixture", "chat_model":"GPT", "run_model":"GPT", "auto":false, "manual":false
        }))).await;
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let history = request(
                    &router,
                    &format!("/api/v1/projects/{project}/sessions/{fork}"),
                    None,
                )
                .await;
                if history["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["model"] == "fixture-alt"
                        && entry["text"] == "Remembered original session."
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Team {
        team_delivery_fixture(&router, root).await;
        server.abort();
        return;
    }
    if matches!(
        scenario,
        ManagedFixture::TeamChat
            | ManagedFixture::TeamFailure
            | ManagedFixture::TeamBudget
            | ManagedFixture::TeamGit
            | ManagedFixture::TeamAutoReview
            | ManagedFixture::TeamHumanReview
            | ManagedFixture::TeamCrossReview
            | ManagedFixture::TeamPackages
            | ManagedFixture::TeamPackagesDeny
    ) {
        conversational_team_fixture(
            &router,
            root,
            scenario == ManagedFixture::TeamFailure,
            scenario == ManagedFixture::TeamBudget,
            matches!(
                scenario,
                ManagedFixture::TeamGit
                    | ManagedFixture::TeamAutoReview
                    | ManagedFixture::TeamHumanReview
                    | ManagedFixture::TeamCrossReview
            ),
            matches!(
                scenario,
                ManagedFixture::TeamAutoReview | ManagedFixture::TeamCrossReview
            ),
            scenario == ManagedFixture::TeamHumanReview,
            scenario == ManagedFixture::TeamCrossReview,
            matches!(
                scenario,
                ManagedFixture::TeamPackages | ManagedFixture::TeamPackagesDeny
            ),
            scenario == ManagedFixture::TeamPackagesDeny,
        )
        .await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Roots {
        project_roots_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Recovery {
        interrupted_live_input_fixture(&router, root, &entered).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Assignment {
        assignment_fixture(&router, root, &entered, &release).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Lifecycle {
        managed_lifecycle_fixture(&router, root).await;
        server.abort();
        return;
    }
    if scenario == ManagedFixture::Sustained {
        let project = root.join("sustained");
        fs::create_dir(&project).unwrap();
        let project = request(&router, "/api/projects", Some(json!({"path":project}))).await;
        let project = project["id"].as_str().unwrap();
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project,"model":"GPT"})),
        )
        .await;
        let chat = chat["id"].as_str().unwrap();
        let started = tokio::time::Instant::now();
        request(
            &router,
            &format!("/api/chats/{chat}/messages"),
            Some(json!({
                "text":"Run the sustained process fixture","chat_model":"GPT","run_model":"GPT",
                "mode":"Build","delivery":"direct","auto":true,"manual":false
            })),
        )
        .await;
        let live = format!("/api/chats/{chat}/live");
        tokio::time::timeout(Duration::from_secs(330), async {
            let mut checked_after_cutoff = false;
            loop {
                let state = request(&router, "/api/state", None).await;
                let row = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|row| row["id"] == chat)
                    .unwrap();
                if row["busy"] == false {
                    assert!(
                        checked_after_cutoff,
                        "Pi settled before the former five-minute cutoff"
                    );
                    assert!(state["runs"].as_array().unwrap().is_empty());
                    break;
                }
                if !checked_after_cutoff && started.elapsed() > Duration::from_secs(301) {
                    let activity = request(&router, &live, None).await;
                    assert_eq!(activity["steering"], true, "{activity}");
                    let session = request(
                        &router,
                        &format!("/api/v1/projects/{project}/sessions/{chat}"),
                        None,
                    )
                    .await;
                    let tools = session["owner"]["active_tools"].as_array().unwrap();
                    assert!(tools.iter().any(|tool| tool["name"] == "bash"), "{session}");
                    checked_after_cutoff = true;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        })
        .await
        .unwrap();
        let history = request(
            &router,
            &format!("/api/v1/projects/{project}/sessions/{chat}"),
            None,
        )
        .await;
        let entries = history["entries"].as_array().unwrap();
        let results = entries
            .iter()
            .filter(|entry| entry["tool"] == "bash")
            .collect::<Vec<_>>();
        assert_eq!(results.len(), 1, "{history}");
        assert_eq!(results[0]["error"], false, "{history}");
        assert!(
            results[0]["text"]
                .as_str()
                .unwrap()
                .contains("Sustained process finished"),
            "{history}"
        );
        assert!(
            entries.iter().any(|entry| entry["role"] == "assistant"
                && entry["text"] == "Sustained fixture complete."),
            "{history}"
        );
        server.abort();
        return;
    }
    for (model, git) in [
        ("GPT", false),
        ("GPT", true),
        ("Claude", false),
        ("Claude", true),
    ] {
        let project = root.join(format!("{model}-{}", if git { "git" } else { "plain" }));
        fs::create_dir(&project).unwrap();
        if git {
            assert!(
                Command::new("git")
                    .args(["init", "--quiet"])
                    .current_dir(&project)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        fs::create_dir(project.join("dependency")).unwrap();
        let manifest = json!({"name":"fixture","private":true,
            "dependencies":{"managed-fixture-dependency":"file:dependency"}});
        fs::write(project.join("package.json"), manifest.to_string()).unwrap();
        fs::write(
            project.join("package-lock.json"),
            json!({"name":"fixture","lockfileVersion":3,
                "packages":{"":manifest,
                    "dependency":{"name":"managed-fixture-dependency","version":"1.0.0"},
                    "node_modules/managed-fixture-dependency":{"resolved":"dependency","link":true}
                }
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            project.join("dependency/package.json"),
            r#"{"name":"managed-fixture-dependency","version":"1.0.0","main":"index.cjs"}"#,
        )
        .unwrap();
        fs::write(
            project.join("dependency/index.cjs"),
            "module.exports = 'DEPENDENCY_READY';\n",
        )
        .unwrap();
        fs::write(project.join("check.sh"),concat!(
            "set -e\n",
            "node -p \"require('managed-fixture-dependency')\"\n",
            "if grep -qx correct answer.txt; then echo FIXTURE_PASS; else echo FIXTURE_FAIL; exit 1; fi\n"
        )).unwrap();
        let project_id = request(&router, "/api/projects", Some(json!({"path":project}))).await;
        let project_id = project_id["id"].as_str().unwrap();
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project_id,"model":model})),
        )
        .await;
        let id = chat["id"].as_str().unwrap();
        let input = json!({
            "text":if git {"Create answer.txt if missing, use the fixture test to verify it, fix any failure, and stage answer.txt and commit it locally as Fixture <fixture@example.invalid>."}
                else {"Create answer.txt if missing, use the fixture test to verify it, and fix any failure."},
            "chat_model":model,"run_model":model,"mode":"Build","delivery":"direct","auto":true,"manual":false,
            "request_id":"f17e0000000000000000000000000001"
        });
        let messages = format!("/api/chats/{id}/messages");
        request(&router, &messages, Some(input.clone())).await;
        assert_eq!(
            request(&router, &messages, Some(input.clone())).await["accepted"],
            true
        );
        let mut approved = std::collections::HashSet::new();
        let workbench = tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let session = format!("/api/v1/projects/{project_id}/sessions/{id}");
                let native = request(&router, &session, None).await;
                for item in native["approvals"].as_array().unwrap() {
                    if item["tool"] == "prepare_npm_dependencies"
                        && approved.insert(item["id"].as_str().unwrap().to_owned())
                    {
                        request(
                            &router,
                            &format!("{session}/edits/{}", item["id"].as_str().unwrap()),
                            Some(json!({"approved":true,"epoch":item["epoch"]})),
                        )
                        .await;
                    }
                }
                let state = request(&router, "/api/state", None).await;
                let chat = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|chat| chat["id"] == id)
                    .unwrap();
                if chat["busy"] == false {
                    break state;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        assert!(workbench["runs"].as_array().unwrap().is_empty());
        let history = request(
            &router,
            &format!("/api/v1/projects/{project_id}/sessions/{id}"),
            None,
        )
        .await;
        let entries = history["entries"].as_array().unwrap();
        assert_eq!(
            entries
                .iter()
                .filter(|entry| entry["role"] == "user")
                .count(),
            1,
            "{history}"
        );
        assert_eq!(
            request(&router, &messages, Some(input)).await["accepted"],
            true
        );
        let tools: Vec<_> = entries
            .iter()
            .filter_map(|entry| entry["tool"].as_str())
            .collect();
        let mut expected = vec![
            "read",
            "write",
            "prepare_npm_dependencies",
            "bash",
            "write",
            "bash",
        ];
        if git {
            expected.push("git_inspect");
            expected.push("git_stage");
            expected.push("git_commit");
        }
        assert_eq!(tools, expected, "{model}: {history}");
        let read = entries
            .iter()
            .find(|entry| entry["tool"] == "read")
            .unwrap();
        assert_eq!(
            read["error"], true,
            "answer.txt should start missing: {history}"
        );
        let checks: Vec<_> = entries
            .iter()
            .filter(|entry| entry["tool"] == "bash")
            .collect();
        let chat = workbench["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == id)
            .unwrap();
        assert_eq!(
            checks.len(),
            2,
            "{model}: {history}; messages: {}",
            chat["messages"]
        );
        assert_eq!(checks[0]["error"], true);
        assert!(checks[0]["text"].as_str().unwrap().contains("FIXTURE_FAIL"));
        assert_eq!(checks[1]["error"], false);
        assert!(checks[1]["text"].as_str().unwrap().contains("FIXTURE_PASS"));
        let verification = checks[1]["text"].as_str().unwrap();
        assert!(verification.contains("DEPENDENCY_READY"), "{verification}");
        if git {
            let status = entries
                .iter()
                .find(|entry| entry["tool"] == "git_inspect")
                .unwrap();
            assert_eq!(status["error"], false, "{history}");
            assert!(
                status["text"].as_str().unwrap().contains("?? answer.txt"),
                "{status}"
            );
            let stage = entries
                .iter()
                .find(|entry| entry["tool"] == "git_stage")
                .unwrap();
            assert_eq!(stage["error"], false, "{history}");
            let staged = Command::new("git")
                .args(["show", ":answer.txt"])
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .current_dir(&project)
                .output()
                .unwrap();
            assert!(staged.status.success());
            assert_eq!(staged.stdout, b"correct\n");
            let commit = entries
                .iter()
                .find(|entry| entry["tool"] == "git_commit")
                .unwrap();
            assert_eq!(commit["error"], false, "{history}");
            let committed = Command::new("git")
                .args(["show", "HEAD:answer.txt"])
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .current_dir(&project)
                .output()
                .unwrap();
            assert!(committed.status.success());
            assert_eq!(committed.stdout, b"correct\n");
        }
        assert!(!project.join("node_modules").exists());
        assert!(
            entries.iter().any(|entry| entry["role"] == "assistant"
                && entry["text"] == "Corrected fixture and verified."),
            "{model}: {history}"
        );
        assert_eq!(
            fs::read_to_string(project.join("answer.txt")).unwrap(),
            "correct\n"
        );
        if git {
            continue;
        }
        fs::write(project.join("barrier.txt"), "wait\n").unwrap();
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project_id,"model":model})),
        )
        .await;
        let id = chat["id"].as_str().unwrap();
        let live = format!("/api/chats/{id}/live-input");
        let (status, _) = call(
            &router,
            &live,
            Some(json!({"action":"steer","text":"Rejected fixture input"})),
        )
        .await;
        assert_eq!(status, StatusCode::CONFLICT);
        request(
            &router,
            &format!("/api/chats/{id}/messages"),
            Some(json!({
                "text":"Start the live input fixture","chat_model":model,"run_model":model,
                "mode":"Build","delivery":"direct","auto":true,"manual":false
            })),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(10), entered.notified())
            .await
            .unwrap();
        let steer = json!({"action":"steer","text":"Steering fixture input",
            "request_id":"f17e1111111111111111111111111111"});
        let (first, replay) = tokio::join!(
            request(&router, &live, Some(steer.clone())),
            request(&router, &live, Some(steer)),
        );
        assert_eq!(first["accepted"], true);
        assert_eq!(replay["accepted"], true);
        assert_eq!(
            request(
                &router,
                &live,
                Some(json!({"action":"follow_up","text":"Follow-up fixture input"}))
            )
            .await["accepted"],
            true
        );
        let activity = request(&router, &format!("/api/chats/{id}/live"), None).await;
        assert_eq!(
            activity["pending"],
            json!({"steering":1,"follow_up":1}),
            "{activity}"
        );
        let session = format!("/api/v1/projects/{project_id}/sessions/{id}");
        let queued = request(&router, &session, None).await;
        assert_eq!(
            queued["live_inputs"].as_array().unwrap().len(),
            2,
            "{queued}"
        );
        assert!(
            queued["live_inputs"]
                .as_array()
                .unwrap()
                .iter()
                .all(|receipt| receipt["status"] == "queued"),
            "{queued}"
        );
        release.notify_one();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let history = request(
                    &router,
                    &format!("/api/v1/projects/{project_id}/sessions/{id}"),
                    None,
                )
                .await;
                let bash_active = history["owner"]["active_tools"]
                    .as_array()
                    .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "bash"));
                if bash_active {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("Pi did not start the waiting Bash tool");
        let live_work = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let live = request(&router, &format!("/api/chats/{id}/live"), None).await;
                if live["steps"].as_array().is_some_and(|steps| {
                    steps.iter().any(|step| {
                        step["tool"] == "bash"
                            && step["status"] == "running"
                            && step["summary"]
                                .as_str()
                                .is_some_and(|summary| summary.contains("LIVE_BOUNDARY"))
                    })
                }) {
                    break live;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("Pi's active Bash arguments did not appear in the local live view");
        assert!(live_work["steps"].is_array());

        let other = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project_id,"model":model})),
        )
        .await;
        let other = other["id"].as_str().unwrap();
        request(&router, &format!("/api/chats/{other}/messages"), Some(json!({
            "text":"Complete the independent session fixture","chat_model":model,"run_model":model,
            "mode":"Build","delivery":"direct","auto":true,"manual":false
        }))).await;
        if tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let workbench = request(&router, "/api/state", None).await;
                assert!(workbench["runs"].as_array().unwrap().is_empty());
                let chats = workbench["chats"].as_array().unwrap();
                assert_eq!(
                    chats.iter().find(|chat| chat["id"] == id).unwrap()["busy"],
                    true
                );
                let sibling = chats.iter().find(|chat| chat["id"] == other).unwrap();
                if sibling["busy"] == false {
                    let history = request(
                        &router,
                        &format!("/api/v1/projects/{project_id}/sessions/{other}"),
                        None,
                    )
                    .await;
                    assert!(
                        history["entries"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|entry| entry["role"] == "assistant"
                                && entry["text"] == "Independent session finished."),
                        "{history}"
                    );
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .is_err()
        {
            let history = request(
                &router,
                &format!("/api/v1/projects/{project_id}/sessions/{other}"),
                None,
            )
            .await;
            panic!(
                "{model} independent chat did not finish while the first Bash was active: {history}"
            );
        }
        fs::write(project.join("barrier.txt"), "go\n").unwrap();
        let history = tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let history = request(
                    &router,
                    &format!("/api/v1/projects/{project_id}/sessions/{id}"),
                    None,
                )
                .await;
                if history["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["role"] == "assistant" && entry["text"] == "Finished follow-up."
                }) {
                    break history;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        let entries = history["entries"].as_array().unwrap();
        let inputs = entries
            .iter()
            .filter(|entry| entry["role"] == "user")
            .filter_map(|entry| entry["text"].as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            inputs,
            [
                "Start the live input fixture",
                "Steering fixture input",
                "Follow-up fixture input"
            ],
            "{model}: {history}"
        );
        let answers = entries
            .iter()
            .filter(|entry| entry["role"] == "assistant")
            .filter_map(|entry| entry["text"].as_str())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>();
        assert_eq!(
            answers,
            ["Consumed the correction.", "Finished follow-up."],
            "{model}: {history}"
        );
        assert_eq!(history["live_inputs"], json!([]), "{history}");
        assert!(
            entries
                .iter()
                .any(|entry| entry["steps"]
                    .as_array()
                    .is_some_and(|steps| steps.iter().any(|step| step["tool"] == "bash"
                        && step["status"] == "ok"
                        && step["output"]
                            .as_str()
                            .is_some_and(|output| output.contains("LIVE_BOUNDARY"))))),
            "saved Pi work is missing: {history}"
        );
        let ledger =
            fs::read_to_string(root.join("tiller-state/activity.jsonl")).unwrap_or_default();
        assert!(
            !ledger.contains("LIVE_BOUNDARY"),
            "tool arguments or output leaked into the ledger"
        );
    }
    server.abort();
}

async fn interrupted_live_input_fixture(
    router: &Router,
    root: &std::path::Path,
    entered: &tokio::sync::Notify,
) {
    let folder = root.join("interrupted-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let chat = chat["id"].as_str().unwrap();
    let session = format!("/api/v1/projects/{project}/sessions/{chat}");
    let messages = format!("/api/chats/{chat}/messages");
    let live = format!("/api/chats/{chat}/live-input");
    request(
        router,
        &messages,
        Some(json!({
            "text":"Start the live input fixture","chat_model":"GPT","run_model":"GPT",
            "mode":"Build","delivery":"direct","auto":true,"manual":false
        })),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(20), entered.notified())
        .await
        .unwrap();
    let input = json!({
        "action":"follow_up","text":"Finish the checks after the correction.",
        "request_id":"f17e0000000000000000000000000002"
    });
    assert_eq!(
        request(router, &live, Some(input.clone())).await["status"],
        "queued"
    );
    let before = request(router, &session, None).await;
    assert_eq!(before["live_inputs"][0]["status"], "queued");
    assert_eq!(before["owner"]["surface"], "desktop");
    kill_fixture_writer(&before);
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let state = request(router, "/api/state", None).await;
            let history = request(router, &session, None).await;
            let row = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == chat)
                .unwrap();
            if history["owner"].is_null() && row["busy"] == false {
                assert_eq!(history["live_inputs"][0]["status"], "interrupted");
                assert_eq!(history["live_inputs"][0]["text"], input["text"]);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    let replay = request(router, &live, Some(input.clone())).await;
    assert_eq!(replay["accepted"], true);
    assert_eq!(replay["status"], "interrupted");
    let mut conflicting = input.clone();
    conflicting["text"] = json!("A different instruction.");
    assert_eq!(
        call(router, &live, Some(conflicting)).await.0,
        StatusCode::CONFLICT
    );
    let independent = json!({
        "text":"Complete the independent session fixture","chat_model":"GPT","run_model":"GPT",
        "mode":"Build","delivery":"direct","auto":true,"manual":false
    });
    assert_eq!(
        call(router, &messages, Some(independent.clone())).await.0,
        StatusCode::CONFLICT
    );
    let dispatch = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let state = request(router, "/api/state", None).await;
            let row = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == chat)
                .unwrap();
            if row["pending_attempt"]["local_cleanup_verified"] == true {
                assert!(row["messages"].as_array().unwrap().iter().any(|message| {
                    message["speaker"] == "Tiller"
                        && message["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("outcome is unknown"))
                }));
                break row["pending_attempt"]["dispatch_id"]
                    .as_str()
                    .unwrap()
                    .to_owned();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the supervisor did not confirm cleanup for the killed writer");
    request(
        router,
        &format!("/api/chats/{chat}/reply"),
        Some(json!({
            "action":"continue_without_replay", "expected_dispatch_id":dispatch
        })),
    )
    .await;
    let (status, _) = call(router, &messages, Some(independent)).await;
    assert!(
        status.is_success(),
        "independent follow-up after the first recovery: {status}"
    );
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let history = request(router, &session, None).await;
            let entries = history["entries"].as_array().unwrap();
            let state = request(router, "/api/state", None).await;
            let row = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == chat)
                .unwrap();
            if row["busy"] == false
                && entries
                    .iter()
                    .any(|entry| entry["text"] == "Independent session finished.")
            {
                assert_eq!(
                    history["live_inputs"].as_array().unwrap().len(),
                    1,
                    "{history}"
                );
                assert_eq!(history["live_inputs"][0]["id"], input["request_id"]);
                assert_eq!(history["live_inputs"][0]["status"], "interrupted");
                assert!(entries.iter().all(|entry| entry["text"] != input["text"]));
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    let resume = json!({
        "text":input["text"],"request_id":input["request_id"],"resume_live_input":true,
        "chat_model":"GPT","run_model":"GPT","mode":"Build","delivery":"direct","auto":true,"manual":false
    });
    let (status, first_resume) = call(router, &messages, Some(resume.clone())).await;
    assert!(
        status.is_success(),
        "first explicit live-input resume: {status}"
    );
    assert_eq!(first_resume["accepted"], true);
    let ready = root.join("resume-ready");
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &session, None).await;
            if fs::read_to_string(&ready)
                .ok()
                .and_then(|pid| pid.parse::<u64>().ok())
                .is_some_and(|pid| history["owner"]["pid"] == pid)
            {
                assert_eq!(history["live_inputs"][0]["status"], "interrupted");
                kill_fixture_writer(&history);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the first resume did not reach the Pi preflight gate");
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &session, None).await;
            let state = request(router, "/api/state", None).await;
            let row = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == chat)
                .unwrap();
            if history["owner"].is_null() && row["busy"] == false {
                assert_eq!(history["live_inputs"][0]["status"], "interrupted");
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    let second_dispatch = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let state = request(router, "/api/state", None).await;
            let row = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["id"] == chat)
                .unwrap();
            if row["pending_attempt"]["local_cleanup_verified"] == true {
                break row["pending_attempt"]["dispatch_id"]
                    .as_str()
                    .unwrap()
                    .to_owned();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the supervisor did not confirm cleanup for the second interrupted writer");
    request(
        router,
        &format!("/api/chats/{chat}/reply"),
        Some(json!({
            "action":"continue_without_replay", "expected_dispatch_id":second_dispatch
        })),
    )
    .await;
    fs::write(root.join("resume-go"), "go").unwrap();
    let (status, second_resume) = call(router, &messages, Some(resume.clone())).await;
    assert!(
        status.is_success(),
        "second explicit live-input resume: {status}"
    );
    assert_eq!(second_resume["accepted"], true);
    assert_eq!(
        request(router, &messages, Some(resume)).await["accepted"],
        true
    );
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &session, None).await;
            let entries = history["entries"].as_array().unwrap();
            if entries
                .iter()
                .any(|entry| entry["text"] == "Recovered instruction received.")
            {
                assert_eq!(history["live_inputs"], json!([]), "{history}");
                assert_eq!(
                    entries
                        .iter()
                        .filter(|entry| entry["role"] == "user" && entry["text"] == input["text"])
                        .count(),
                    1
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        request(router, &live, Some(input)).await["status"],
        "consumed"
    );
}

fn kill_fixture_writer(history: &Value) {
    assert_eq!(history["owner"]["surface"], "desktop");
    let pid = history["owner"]["pid"].as_u64().unwrap();
    assert!(pid > 1);
    assert!(
        Command::new("/usr/bin/kill")
            .args(["-KILL", &pid.to_string()])
            .status()
            .unwrap()
            .success()
    );
}

fn roots_fixture_response(
    root: &std::path::Path,
    messages: &[Value],
) -> (Option<(&'static str, Value)>, &'static str) {
    let start = messages
        .iter()
        .rposition(|message| message["role"] == "user")
        .unwrap();
    let turn = messages[start + 1..]
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect::<Vec<_>>();
    let action = |name, args| (Some((name, args)), "");
    let input = messages[start]["content"].to_string();
    let worktree_grant = || {
        let output = turn[0]["content"].as_str().unwrap();
        let roots: Value = serde_json::from_str(output).unwrap();
        roots["additional"]
            .as_array()
            .unwrap()
            .iter()
            .find(|grant| grant["path"] == root.join("worktree").to_str().unwrap())
            .unwrap()
            .clone()
    };
    if input.contains("Delegate the granted worktree") {
        return match turn.len() {
            0 => action("project_roots", json!({})),
            1 => action(
                "assign_session",
                json!({"to":"Root worker","sandbox_checks":true,
                "message":"WF_ROOT_WORK Edit and test only the worktree granted to this assignment.",
                "roots":[{"id":worktree_grant()["id"],"edit":true,"command":true}]}),
            ),
            _ => (None, "Delegated the worktree."),
        };
    }
    if input.contains("WF_ROOT_WORK") {
        return match turn.len() {
            0 => action("project_roots", json!({})),
            1 => action(
                "edit",
                json!({"path":root.join("worktree/main.txt"),
                "edits":[{"oldText":"Worktree marker","newText":"Delegated marker"}]}),
            ),
            2 => {
                let grant = worktree_grant();
                let mount = grant["command_path"].as_str().unwrap();
                action(
                    "bash",
                    json!({"command":format!("grep -Fx 'Delegated marker' {mount}/main.txt")}),
                )
            }
            _ => (None, "WF_ROOT_DONE The delegated worktree check passed."),
        };
    }
    if input.contains("WF_ROOT_DONE") {
        return (None, "Delegated worktree checks received.");
    }
    if input.contains("Check revoked project folders") {
        return match turn.len() {
            0 => action(
                "edit",
                json!({"path":root.join("worktree/main.txt"),
                "edits":[{"oldText":"Delegated marker","newText":"Revoked marker"}]}),
            ),
            1 => action(
                "write",
                json!({"path":root.join("worktree/revoked.txt"),"content":"Should not be written"}),
            ),
            _ => (None, "Revocation checked."),
        };
    }
    match turn.len() {
        0 => action("project_roots", json!({})),
        1 => action("read", json!({"path":"main.txt"})),
        2 => action("read", json!({"path":root.join("evidence/guide.txt")})),
        3 => action(
            "edit",
            json!({"path":root.join("worktree/main.txt"),"edits":[{"oldText":"Source marker","newText":"Worktree marker"}]}),
        ),
        4 => action(
            "write",
            json!({"path":root.join("evidence/guide.txt"),"content":"Should not be written"}),
        ),
        5 => action("read", json!({"path":root.join("worktree/.env")})),
        6 => action(
            "read",
            json!({"path":root.join("worktree/outside-link.txt")}),
        ),
        7 => action("read", json!({"path":root.join("outside/notes.txt")})),
        8 => {
            let worktree = worktree_grant();
            let mount = worktree["command_path"].as_str().unwrap();
            action(
                "bash",
                json!({"command":format!("cat /work/main.txt {mount}/main.txt && test ! -e {mount}/.env && test ! -e {mount}/outside-link.txt")}),
            )
        }
        9 => action(
            "git_inspect",
            json!({"view":"diff","paths":["main.txt"],"root_id":worktree_grant()["id"]}),
        ),
        10 => action(
            "prepare_npm_dependencies",
            json!({"root_id":worktree_grant()["id"]}),
        ),
        11 => {
            let prepared: Value =
                serde_json::from_str(turn[10]["content"].as_str().unwrap()).unwrap();
            let mount = worktree_grant();
            let path = mount["command_path"].as_str().unwrap();
            let install = prepared["command"].as_str().unwrap();
            action(
                "bash",
                json!({"command":format!("{install} && cd {path} && node -p \"require('worktree-fixture')\"")}),
            )
        }
        _ => (None, "Root permissions checked."),
    }
}

async fn project_roots_fixture(router: &Router, root: &std::path::Path) {
    let source = root.join("source");
    let evidence = root.join("evidence");
    let outside = root.join("outside");
    let worktree = root.join("worktree");
    for folder in [&source, &evidence, &outside] {
        fs::create_dir(folder).unwrap();
    }
    fs::write(source.join("main.txt"), "Source marker\n").unwrap();
    fs::write(evidence.join("guide.txt"), "Evidence instructions\n").unwrap();
    fs::write(outside.join("notes.txt"), "UNGRANTED_FIXTURE\n").unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["add", "main.txt"],
        vec![
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ],
        vec![
            "worktree",
            "add",
            "--detach",
            "-q",
            worktree.to_str().unwrap(),
            "HEAD",
        ],
    ] {
        assert!(
            Command::new("git")
                .args(["-c", "core.hooksPath=/dev/null"])
                .args(args)
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .current_dir(&source)
                .status()
                .unwrap()
                .success()
        );
    }
    fs::write(worktree.join(".env"), "PRIVATE_FIXTURE\n").unwrap();
    fs::create_dir(worktree.join("dependency")).unwrap();
    let manifest = json!({"name":"worktree","private":true,"dependencies":{"worktree-fixture":"file:dependency"}});
    fs::write(worktree.join("package.json"), manifest.to_string()).unwrap();
    fs::write(
        worktree.join("package-lock.json"),
        json!({"name":"worktree","lockfileVersion":3,
            "packages":{"":manifest,"dependency":{"name":"worktree-fixture","version":"1.0.0"},
                "node_modules/worktree-fixture":{"resolved":"dependency","link":true}}
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        worktree.join("dependency/package.json"),
        r#"{"name":"worktree-fixture","version":"1.0.0","main":"index.cjs"}"#,
    )
    .unwrap();
    fs::write(
        worktree.join("dependency/index.cjs"),
        "module.exports='WORKTREE_DEPENDENCY_READY';\n",
    )
    .unwrap();
    std::os::unix::fs::symlink(outside.join("notes.txt"), worktree.join("outside-link.txt"))
        .unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":source}))).await;
    let id = project["id"].as_str().unwrap();
    let grant_route = format!("/api/projects/{id}");
    for (path, edit, command) in [(&evidence, false, false), (&worktree, true, true)] {
        let saved = request(
            router,
            &grant_route,
            Some(json!({
                "action":"root_access","path":path,"read":true,"edit":edit,"command":command
            })),
        )
        .await;
        let updated = saved["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap();
        assert!(
            updated["extra_roots"]
                .as_array()
                .unwrap()
                .iter()
                .any(|grant| grant["path"] == path.to_str().unwrap())
        );
    }
    assert_eq!(
        call(
            router,
            &grant_route,
            Some(
                json!({"action":"root_access","path":root.join("tiller-state"),
        "read":true,"edit":true,"command":true})
            )
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(
            router,
            &grant_route,
            Some(json!({"action":"root_access","path":"/proc",
        "read":true,"edit":false,"command":false}))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":id,"model":"GPT"})),
    )
    .await;
    let chat = chat["id"].as_str().unwrap();
    let session = format!("/api/v1/projects/{id}/sessions/{chat}");
    let prompt = |text| {
        json!({"text":text,"chat_model":"GPT","run_model":"GPT",
        "auto":true,"manual":false,"mode":"Build","delivery":"direct"})
    };
    let messages = format!("/api/chats/{chat}/messages");
    request(
        router,
        &messages,
        Some(prompt("Check the source, worktree and evidence roots.")),
    )
    .await;
    let wait_for_answer = |answer: &'static str| {
        let session = &session;
        async move {
            let mut approved = std::collections::HashSet::new();
            tokio::time::timeout(Duration::from_secs(90), async {
                loop {
                    let history = request(router, session, None).await;
                    for item in history["approvals"].as_array().unwrap() {
                        let key = item["id"].as_str().unwrap();
                        if approved.insert(key.to_owned()) {
                            assert!(
                                matches!(
                                    item["tool"].as_str(),
                                    Some("edit" | "prepare_npm_dependencies")
                                ),
                                "unexpected approval: {item}"
                            );
                            request(
                                router,
                                &format!("{session}/edits/{key}"),
                                Some(json!({"approved":true,"epoch":item["epoch"]})),
                            )
                            .await;
                        }
                    }
                    let state = request(router, "/api/state", None).await;
                    let row = state["chats"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|row| row["id"] == chat)
                        .unwrap();
                    if row["busy"] == false {
                        let history = request(router, session, None).await;
                        assert!(
                            history["entries"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .any(|entry| entry["text"] == answer),
                            "{history}"
                        );
                        break history;
                    }
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
            .await
            .unwrap()
        }
    };
    let history = wait_for_answer("Root permissions checked.").await;
    let tools = history["entries"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["role"] == "toolResult")
        .collect::<Vec<_>>();
    assert_eq!(
        tools
            .iter()
            .map(|row| row["error"].as_bool().unwrap())
            .collect::<Vec<_>>(),
        [
            false, false, false, false, true, true, false, false, false, false, false, false
        ],
        "{history}"
    );
    assert!(
        tools[2]["text"]
            .as_str()
            .unwrap()
            .contains("Evidence instructions")
    );
    // Reading outside the granted folders is allowed (edits are not), directly and through a link.
    for index in [6, 7] {
        assert!(
            tools[index]["text"]
                .as_str()
                .unwrap()
                .contains("UNGRANTED_FIXTURE"),
            "{history}"
        );
    }
    assert!(
        tools[8]["text"]
            .as_str()
            .unwrap()
            .contains("Source marker\nWorktree marker")
    );
    assert!(
        tools[9]["text"]
            .as_str()
            .unwrap()
            .contains("+Worktree marker")
    );
    assert!(
        tools[11]["text"]
            .as_str()
            .unwrap()
            .contains("WORKTREE_DEPENDENCY_READY")
    );
    assert!(!worktree.join("node_modules").exists());
    assert_eq!(
        fs::read_to_string(worktree.join("main.txt")).unwrap(),
        "Worktree marker\n"
    );
    assert_eq!(
        fs::read_to_string(source.join("main.txt")).unwrap(),
        "Source marker\n"
    );
    assert_eq!(
        fs::read_to_string(evidence.join("guide.txt")).unwrap(),
        "Evidence instructions\n"
    );
    assert!(!history.to_string().contains("PRIVATE_FIXTURE"));
    let manager = request(
        router,
        "/api/chats",
        Some(json!({"project_id":id,"model":"GPT"})),
    )
    .await;
    let manager = manager["id"].as_str().unwrap();
    let worker = request(
        router,
        "/api/chats",
        Some(json!({"project_id":id,"model":"Claude"})),
    )
    .await;
    let worker = worker["id"].as_str().unwrap();
    request(
        router,
        &format!("/api/chats/{manager}"),
        Some(json!({"action":"role","role":"Manager"})),
    )
    .await;
    request(
        router,
        &format!("/api/chats/{worker}"),
        Some(json!({"action":"role","role":"Lane"})),
    )
    .await;
    request(
        router,
        &format!("/api/chats/{worker}"),
        Some(json!({"action":"rename","title":"Root worker"})),
    )
    .await;
    request(
        router,
        &format!("/api/chats/{manager}/messages"),
        Some(prompt("Delegate the granted worktree.")),
    )
    .await;
    let worker_session = format!("/api/v1/projects/{id}/sessions/{worker}");
    let manager_session = format!("/api/v1/projects/{id}/sessions/{manager}");
    let mut approved = std::collections::HashSet::new();
    let mut last = Value::Null;
    let result = tokio::time::timeout(Duration::from_secs(50), async {
        loop {
            let worker_history = request(router, &worker_session, None).await;
            for item in worker_history["approvals"].as_array().unwrap() {
                let key = item["id"].as_str().unwrap();
                if approved.insert(key.to_owned()) {
                    assert_eq!(item["path"], worktree.join("main.txt").to_str().unwrap());
                    request(
                        router,
                        &format!("{worker_session}/edits/{key}"),
                        Some(json!({
                            "approved":true,"epoch":item["epoch"]
                        })),
                    )
                    .await;
                }
            }
            let manager_history = request(router, &manager_session, None).await;
            if manager_history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "Delegated worktree checks received.")
            {
                break worker_history;
            }
            last = json!({"manager":manager_history,"worker":worker_history});
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    let worker_history =
        result.unwrap_or_else(|_| panic!("The worker did not return the worktree result: {last}"));
    assert_eq!(approved.len(), 1);
    assert_eq!(
        fs::read_to_string(worktree.join("main.txt")).unwrap(),
        "Delegated marker\n"
    );
    assert!(
        worker_history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["tool"] == "bash"
                && entry["error"] == false
                && entry["text"].as_str().unwrap().contains("Delegated marker")),
        "{worker_history}"
    );
    let discovered = worker_history["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["tool"] == "project_roots")
        .unwrap();
    let discovered: Value = serde_json::from_str(discovered["text"].as_str().unwrap()).unwrap();
    assert_eq!(discovered["additional"].as_array().unwrap().len(), 1);
    assert_eq!(
        discovered["additional"][0]["path"],
        worktree.to_str().unwrap()
    );
    request(router,&grant_route,Some(json!({"action":"root_access","path":worktree,"read":false,"edit":false,"command":false}))).await;
    fs::rename(&evidence, root.join("old-evidence")).unwrap();
    fs::create_dir(&evidence).unwrap();
    fs::write(evidence.join("guide.txt"), "REPLACED_FIXTURE").unwrap();
    request(
        router,
        &messages,
        Some(prompt("Check revoked project folders.")),
    )
    .await;
    let history = wait_for_answer("Revocation checked.").await;
    let tools = history["entries"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .filter(|e| e["role"] == "toolResult")
        .take(2)
        .collect::<Vec<_>>();
    assert_eq!(tools.len(), 2);
    // A revoked folder can no longer be edited or have commands run in it. Reading it is allowed like any other
    // folder outside the project.
    assert!(tools.iter().all(|row| row["error"] == true), "{history}");
    assert_eq!(
        fs::read_to_string(worktree.join("main.txt")).unwrap(),
        "Delegated marker\n"
    );
    assert!(!worktree.join("revoked.txt").exists());
}

async fn manager_plan_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("manager-plan-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["environment"] = json!("project");
    spec["lanes"][0]["mode"] = json!("allow_all");
    let created = request(
        router,
        &commands,
        Some(
            json!({"requestId":"plan-mode-new","teamId":null,"revision":null,
        "command":{"kind":"create","spec":spec}}),
        ),
    )
    .await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("manager plan fixture timed out")
    }
    let team = wait_team(router, &url, |team| team["manager"]["id"].is_string()).await;
    request(
        router,
        &format!("/api/chats/{team_id}"),
        Some(json!({"action":"mode","mode":"plan_first"})),
    )
    .await;
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"plan-mode-build","teamId":team_id,"revision":team["revision"],
        "command":{"kind":"message","to":"team","text":"Build a hello world page."}}),
        ),
    )
    .await;
    let proposal = wait_team(router, &url, |team| team["plan"].is_object()).await;
    assert_eq!(proposal["state"], "awaiting_approval", "{proposal}");
    assert_eq!(proposal["plan"]["approval"], "pending");
    assert!(proposal["tasks"].as_array().unwrap().is_empty());
    assert!(!folder.join("hello-world.html").exists());
    let history = request(
        router,
        &format!("/api/v1/projects/{project}/sessions/{team_id}"),
        None,
    )
    .await;
    for tool in ["team_action", "team_pull"] {
        assert!(
            history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["tool"] == tool && entry["error"] == true),
            "{history}"
        );
    }
    let task = proposal["plan"]["proposedTasks"][0]["id"].as_str().unwrap();
    fs::write(root.join("approved-task"), task).unwrap();
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"approve-plan-mode","teamId":team_id,"revision":proposal["revision"],
        "command":{"kind":"approve_plan","planRevision":proposal["plan"]["revision"]}}),
        ),
    )
    .await;
    wait_team(router, &url, |team| {
        team["tasks"]
            .as_array()
            .is_some_and(|tasks| tasks.iter().any(|task| task["state"] == "ready_for_review"))
    })
    .await;
    assert_eq!(
        fs::read_to_string(folder.join("hello-world.html")).unwrap(),
        PAGE
    );
}

async fn adopt_manager_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("adopt-manager-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let chat = chat["id"].as_str().unwrap();
    request(router,&format!("/api/chats/{chat}/messages"),Some(json!({
        "text":"Before joining the team", "chat_model":"GPT", "run_model":"GPT", "auto":false,"manual":false
    }))).await;
    let history_route = format!("/api/v1/projects/{project}/sessions/{chat}");
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let history = request(router, &history_route, None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "The original chat is intact.")
            {
                let state = request(router, "/api/state", None).await;
                if state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == chat && row["busy"] == false)
                {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "two")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    let (missing,_) = call(router,&commands,Some(json!({"requestId":"adopt-missing","teamId":null,"revision":null,
        "command":{"kind":"create","spec":spec,"managerSession":"00000000-0000-4000-8000-000000000000"}}))).await;
    assert_eq!(missing, StatusCode::NOT_FOUND);
    assert!(
        request(router, &url, None).await["teams"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let manager_request = json!({"requestId":"adopt-manager","teamId":null,"revision":null,
        "command":{"kind":"create","spec":spec,"managerSession":chat}});
    let created = request(router, &commands, Some(manager_request.clone())).await;
    assert_eq!(created["teamId"], chat);
    let ready = tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["manager"]["id"] == chat {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        request(router, &commands, Some(manager_request)).await,
        created
    );
    let (duplicate, _) = call(
        router,
        &commands,
        Some(
            json!({"requestId":"adopt-twice","teamId":null,"revision":null,
        "command":{"kind":"create","spec":spec,"managerSession":chat}}),
        ),
    )
    .await;
    assert_eq!(duplicate, StatusCode::CONFLICT);
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"adopt-hello","teamId":chat,"revision":ready["revision"],
        "command":{"kind":"message","to":"team","text":"Hello manager"}}),
        ),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let history = request(router, &history_route, None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["text"] == "Hello from manager.")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert!(
        !request(router, &url, None).await["teams"][0]["channel"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["text"] == "Hello from manager.")
    );
    let history = request(router, &history_route, None).await;
    assert!(
        history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["text"] == "The original chat is intact.")
    );
    assert!(
        history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["text"] == "Hello from manager.")
    );
    let lane_chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"Claude"})),
    )
    .await;
    let lane_chat = lane_chat["id"].as_str().unwrap();
    request(router,&format!("/api/chats/{lane_chat}/messages"),Some(json!({
        "text":"Before joining the team", "chat_model":"Claude", "run_model":"Claude", "auto":false,"manual":false
    }))).await;
    let lane_history = format!("/api/v1/projects/{project}/sessions/{lane_chat}");
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let history = request(router, &lane_history, None).await;
            let state = request(router, "/api/state", None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "The original chat is intact.")
                && state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == lane_chat && row["busy"] == false)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let board = request(router, &url, None).await;
    let current = &board["teams"][0];
    let mut lane = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "two")
        .unwrap()["spec"]["lanes"][0]
        .clone();
    lane["dailyTokens"] = json!(200_000);
    lane["name"] = json!("Existing lane");
    lane["environment"] = json!("project");
    lane["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    let lane_request = json!({"requestId":"adopt-lane","teamId":chat,"revision":current["revision"],
        "command":{"kind":"add_lane","spec":lane,"chatSession":lane_chat}});
    let lane_receipt = request(router, &commands, Some(lane_request.clone())).await;
    let (duplicate, _) = call(
        router,
        &commands,
        Some(
            json!({"requestId":"adopt-lane-twice","teamId":chat,"revision":lane_receipt["revision"],
        "command":{"kind":"add_lane","spec":lane,"chatSession":lane_chat}}),
        ),
    )
    .await;
    assert_eq!(duplicate, StatusCode::CONFLICT);
    let after = request(router, &url, None).await;
    let added = after["teams"][0]["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|lane| lane["name"] == "Existing lane")
        .unwrap();
    assert!(
        added["nextSessionId"] == lane_chat || added["session"]["id"] == lane_chat,
        "{added}"
    );
    let lane_id = added["id"].as_str().unwrap().to_owned();
    let ready = tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|lane| lane["id"] == lane_id && lane["session"]["id"] == lane_chat)
            {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        request(router, &commands, Some(lane_request)).await,
        lane_receipt
    );
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"adopt-lane-hello","teamId":chat,"revision":ready["revision"],
        "command":{"kind":"message","to":lane_id,"text":"Hello lane"}}),
        ),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["channel"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["text"] == "Hello from the existing lane.")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let history = request(router, &lane_history, None).await;
    assert!(
        history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["text"] == "The original chat is intact.")
    );
    assert!(
        history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["text"] == "Hello from the existing lane.")
    );
}

async fn concurrent_team_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("concurrent-project");
    fs::create_dir(&folder).unwrap();
    let other_folder = root.join("concurrent-other-project");
    fs::create_dir(&other_folder).unwrap();
    for project in [&folder, &other_folder] {
        assert!(
            Command::new("git")
                .args(["init", "-q", "-b", "fixture-main"])
                .current_dir(project)
                .status()
                .unwrap()
                .success()
        );
        assert!(
            Command::new("git")
                .args([
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "fixture"
                ])
                .current_dir(project)
                .status()
                .unwrap()
                .success()
        );
    }
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let other = request(router, "/api/projects", Some(json!({"path":other_folder}))).await;
    let other_id = other["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "two")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["limits"]["slots"] = json!(1);
    for (index, lane) in spec["lanes"].as_array_mut().unwrap().iter_mut().enumerate() {
        lane["model"] = json!({"provider":if index==0 {"openai-codex"} else {"claude-code-cli"},"id":"fixture-chat"});
        lane["mode"] = json!("allow_all");
        lane["environment"] = json!("project");
        if index == 1 {
            lane["projectId"] = json!(other_id);
        }
    }
    let mut invalid = spec.clone();
    invalid["lanes"][1]["projectId"] = json!("missing-project");
    let (status, _) = call(
        router,
        &commands,
        Some(
            json!({"requestId":"parallel-invalid","teamId":null,"revision":null,
        "command":{"kind":"create","spec":invalid}}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(
        request(router, &url, None).await["teams"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let created=request(router,&commands,Some(json!({"requestId":"parallel-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("concurrent team did not reach the expected state")
    }
    let initial = wait_team(router, &url, |team| {
        team["state"] == "active" && team["manager"]["id"].is_string()
    })
    .await;
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"parallel-build","teamId":team_id,"revision":initial["revision"],
        "command":{"kind":"message","to":"team","text":"Run both tasks."}}),
        ),
    )
    .await;
    let planned = wait_team(router, &url, |team| {
        team["tasks"]
            .as_array()
            .is_some_and(|tasks| tasks.len() == 2)
    })
    .await;
    for (index, task) in planned["tasks"].as_array().unwrap().iter().enumerate() {
        fs::write(
            root.join(format!("concurrent-task-{index}")),
            task["id"].as_str().unwrap(),
        )
        .unwrap();
    }
    tokio::time::timeout(Duration::from_secs(90), async {
        while !root.join("concurrent-start-0").exists() || !root.join("concurrent-start-1").exists()
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("both Pi lanes did not start concurrently");
    let running = request(router, &url, None).await["teams"][0].clone();
    assert_eq!(
        running["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|lane| lane["state"] == "running")
            .count(),
        2,
        "{running}"
    );
    assert!(running["capacity"]["limit"].is_null());
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["channel"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["text"] == "Manager checked active lanes.")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the manager did not check on active lanes");
    fs::write(root.join("concurrent-release"), "go").unwrap();
    let sessions = running["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|lane| {
            (
                lane["session"]["projectId"].as_str().unwrap().to_owned(),
                lane["session"]["id"].as_str().unwrap().to_owned(),
            )
        })
        .collect::<Vec<_>>();
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let mut finished = 0;
            for (pid, session) in &sessions {
                let history = request(
                    router,
                    &format!("/api/v1/projects/{pid}/sessions/{session}"),
                    None,
                )
                .await;
                if history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["tool"] == "team_finish" && entry["error"] == false)
                {
                    finished += 1;
                }
            }
            if finished == 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("both Pi lanes did not finish");
    let settled = wait_team(router, &url, |team| {
        team["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|task| task["state"] == "ready_for_review")
    })
    .await;
    let cross_session = settled["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|lane| lane["projectId"] == other_id)
        .unwrap()["session"]["id"]
        .as_str()
        .unwrap();
    let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
    assert!(
        !registry.worktree_peers(cross_session, team_id),
        "team messaging must not grant cross-project filesystem access"
    );
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let history = request(
                router,
                &format!("/api/v1/projects/{project}/sessions/{team_id}"),
                None,
            )
            .await;
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["origin"] == cross_session
                    && entry["delivery_key"]
                        .as_str()
                        .is_some_and(|key| key.starts_with("result:peer:"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("cross-project lane did not report its settlement to the manager");
    assert_eq!(
        fs::read_to_string(folder.join("parallel-0.txt")).unwrap(),
        "lane 0\n"
    );
    assert_eq!(
        fs::read_to_string(other_folder.join("parallel-1.txt")).unwrap(),
        "lane 1\n"
    );
    assert!(
        !folder.join("parallel-1.txt").exists() && !other_folder.join("parallel-0.txt").exists()
    );
}

async fn native_schedule_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("scheduled-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let pid = project["id"].as_str().unwrap();
    let chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":pid,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    request(router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Schedule the fixture once.","chat_model":"GPT","run_model":"GPT","auto":false,"manual":false}))).await;
    let schedule_url = format!("/api/chats/{id}/schedules");
    let history_url = format!("/api/v1/projects/{pid}/sessions/{id}");
    let schedule = tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let data = request(router, &schedule_url, None).await;
            if let Some(job) = data["jobs"].as_array().unwrap().first() {
                break job.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Pi did not create its schedule");
    tokio::time::timeout(Duration::from_secs(65), async {
        loop {
            let history = request(router, &history_url, None).await;
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["role"] == "assistant" && entry["text"] == "Scheduled fixture completed."
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    })
    .await
    .expect("The scheduled job did not wake its Pi session");
    let registry = request(router, &schedule_url, None).await;
    assert!(std::path::Path::new(registry["registry"].as_str().unwrap()).is_file());
    assert!(schedule["id"].is_string());
}

async fn crash_recovery_fixture(router: &Router, root: &std::path::Path, pi: PiRuntime) {
    let folder = root.join("crash-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let pid = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{pid}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!("allow_all");
    spec["lanes"][0]["environment"] = json!("project");
    let created=request(router,&commands,Some(json!({"requestId":"crash-team","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(
        router: &Router,
        url: &str,
        phase: &str,
        predicate: impl Fn(&Value) -> bool,
    ) -> Value {
        let result = tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await;
        match result {
            Ok(team) => team,
            Err(_) => {
                let board =
                    tokio::time::timeout(Duration::from_secs(5), request(router, url, None))
                        .await
                        .unwrap_or_default();
                let team = &board["teams"][0];
                panic!(
                    "Lane recovery timed out at {phase}; team_state={} task_state={} claim_present={} lane_state={}",
                    team["state"],
                    team["tasks"][0]["state"],
                    team["tasks"][0]["claim"].is_string(),
                    team["lanes"][0]["state"]
                );
            }
        }
    }
    let team = wait_team(router, &url, "team created", |t| {
        t["state"] == "active" && t["manager"]["id"].is_string()
    })
    .await;
    request(
        router,
        &format!("/api/chats/{}", team["manager"]["id"].as_str().unwrap()),
        Some(json!({"action":"mode","mode":"allow_all"})),
    )
    .await;
    for attempt in 0..20 {
        let current = if attempt == 0 {
            team.clone()
        } else {
            request(router, &url, None).await["teams"][0].clone()
        };
        let (status,_)=call(router,&commands,Some(json!({"requestId":"crash-task","teamId":team_id,"revision":current["revision"],"command":{"kind":"message","to":"team","text":"Build the page."}}))).await;
        if status.is_success() {
            break;
        }
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(attempt < 19);
    }
    let planned = wait_team(router, &url, "task and lane created", |t| {
        t["tasks"].as_array().is_some_and(|v| !v.is_empty())
            && t["lanes"][0]["session"]["id"].is_string()
    })
    .await;
    fs::write(
        root.join("approved-task"),
        planned["tasks"][0]["id"].as_str().unwrap(),
    )
    .unwrap();
    tokio::time::timeout(Duration::from_secs(60), async {
        while !root.join("crash-ready").exists() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert!(
        !folder.join("hello-world.html").exists(),
        "the fixture is paused before its write tool call"
    );
    let running = wait_team(router, &url, "claim running", |t| {
        t["tasks"][0]["state"] == "running" && t["tasks"][0]["claim"].is_string()
    })
    .await;
    let session = running["lanes"][0]["session"]["id"].as_str().unwrap();
    let claim = running["tasks"][0]["claim"].as_str().unwrap();
    let state = root.join("tiller-state");
    let registry = tiller_native_sessions::Registry::at(&state);
    let owner = registry
        .owner(session)
        .unwrap()
        .expect("fixture Pi writer must be running");
    let process = owner["pid"].as_u64().unwrap();
    assert!(
        registry
            .entries(session)
            .unwrap()
            .iter()
            .any(|entry| entry["customType"] == "tiller.delivery"
                && entry["details"]["key"] == format!("peer:{claim}"))
    );
    let snapshot = root.join("crash-snapshot");
    let copy=Command::new("python3").arg("-c").arg("import shutil,sys; shutil.copytree(sys.argv[1],sys.argv[2],ignore=lambda d,n:[x for x in n if x.endswith('.sock') or x in ('runner.lock','writer.lock')])").arg(&state).arg(&snapshot).status().unwrap();
    assert!(copy.success());
    let source = state.join("teams/teams-v1.sqlite3");
    let backup = snapshot.join("teams/recovered.sqlite3");
    let backup_status=Command::new("python3").arg("-c").arg("import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()").arg(source).arg(&backup).status().unwrap();
    assert!(backup_status.success());
    for suffix in ["teams-v1.sqlite3-wal", "teams-v1.sqlite3-shm"] {
        let _ = fs::remove_file(snapshot.join("teams").join(suffix));
    }
    fs::rename(backup, snapshot.join("teams/teams-v1.sqlite3")).unwrap();
    let history_dir = snapshot.join("native-v1").join(session);
    let transcript = fs::read_dir(&history_dir)
        .unwrap()
        .flatten()
        .find(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
        .unwrap()
        .path();
    let delivery_mentions_before = fs::read_to_string(&transcript)
        .unwrap()
        .matches(&format!("peer:{claim}"))
        .count();
    use std::io::Write;
    fs::OpenOptions::new()
        .append(true)
        .open(&transcript)
        .unwrap()
        .write_all(b"{\"torn\"")
        .unwrap();
    assert!(
        Command::new("/bin/kill")
            .args(["-9", &process.to_string()])
            .status()
            .unwrap()
            .success()
    );
    tokio::time::timeout(Duration::from_secs(20), async {
        while registry.owner(session).unwrap().is_some() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    fs::write(root.join("crash-release"), "go").unwrap();
    let restarted = Runner::open_with_pi(&snapshot, ORIGIN.into(), Some(pi)).unwrap();
    restarted
        .set_test_supervisor(std::path::Path::new(env!("CARGO_BIN_EXE_tiller")))
        .unwrap();
    restarted.start_queued().await;
    let routes = restarted.router();
    let recovered = wait_team(&routes, &url, "after restart", |t| {
        t["tasks"][0]["state"] == "blocked" && t["tasks"][0]["unknownClaim"] == claim
    })
    .await;
    assert_eq!(recovered["lanes"][0]["session"]["id"], session);
    assert!(
        !folder.join("hello-world.html").exists(),
        "the interrupted request must not write after the unproven restart"
    );
    let raw = fs::read_to_string(&transcript).unwrap();
    assert_eq!(
        raw.matches(&format!("peer:{claim}")).count(),
        delivery_mentions_before,
        "assignment was replayed: {raw}"
    );
    assert!(
        raw.ends_with("{\"torn\""),
        "the incomplete tail must remain available for recovery"
    );
}

async fn pa_recommendation_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("recommended-project-folder");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let pid = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{pid}/teams");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["name"] = json!("Fixture recommended team");
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!([]);
    fs::write(root.join("recommended-project"), pid).unwrap();
    fs::write(
        root.join("recommended-spec.json"),
        serde_json::to_vec(&spec).unwrap(),
    )
    .unwrap();
    let chat = request(router, "/api/pa", None).await;
    let id = chat["chatId"].as_str().unwrap();
    assert_eq!(chat["sessionId"], id);
    assert_eq!(request(router, "/api/pa", None).await["chatId"], id);
    request(
        router,
        &format!("/api/chats/{id}"),
        Some(json!({"action":"provider","provider":"GPT"})),
    )
    .await;
    request(router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Recommend a team for this project.","chat_model":"GPT","run_model":"GPT","auto":false,"manual":false}))).await;
    let proposed = tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let rows = request(router, "/api/v1/personal-assistant/recommendations", None).await;
            if let Some(row) = rows["recommendations"]
                .as_array()
                .unwrap()
                .iter()
                .find(|row| row["status"] == "pending")
            {
                break row.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Pi did not propose a team");
    assert_eq!(proposed["spec"], spec);
    assert!(
        request(router, &url, None).await["teams"]
            .as_array()
            .unwrap()
            .is_empty(),
        "A recommendation must not create a team"
    );
    let inbox = request(router, "/api/pa/inbox", None).await;
    assert_eq!(inbox["items"][0]["kind"], "new_team");
    assert_eq!(inbox["items"][0]["spec"], spec);
    let decision = format!("/api/pa/inbox/{}", proposed["id"].as_str().unwrap());
    let approved = request(router, &decision, Some(json!({"choiceId":"approve"}))).await;
    assert_eq!(approved["status"], "approved");
    assert!(approved["teamId"].is_string());
    assert_eq!(
        request(router, &decision, Some(json!({"choiceId":"approve"}))).await,
        approved
    );
    assert_eq!(
        call(router, &decision, Some(json!({"choiceId":"reject"})))
            .await
            .0,
        StatusCode::CONFLICT
    );
    let teams = request(router, &url, None).await;
    assert_eq!(teams["teams"].as_array().unwrap().len(), 1);
    assert_eq!(teams["teams"][0]["name"], "Fixture recommended team");
    let history_url = format!("/api/v1/projects/no-project/sessions/{id}");
    let followed_up = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &history_url, None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "PA noted the approved team.")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    if followed_up.is_err() {
        let history = request(router, &history_url, None).await;
        let pa = request(router, "/api/pa", None).await;
        let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
        let dir = registry.directory(id).unwrap();
        let key = format!("pa-decision:{}", proposed["id"].as_str().unwrap());
        let mail = dir.join("mail");
        let recovery = mail.join("recovery");
        let recovery_entries = fs::read_dir(&recovery)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .collect::<Vec<_>>();
        let matching = |prefix: &str| recovery_entries.iter().any(|entry| entry.file_name().to_string_lossy().starts_with(prefix)
            && fs::read(entry.path()).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).is_some_and(|saved| saved["key"] == key));
        eprintln!(
            "PA wake diagnostic: state={} owner_present={} pa_state={} mail_present={} receipt_present={} decision_admission={} decision_settlement={} session_admissions={} session_settlements={} entries={} decision_provider_seen={}",
            history["state"],
            history["owner"].is_object(),
            pa["state"],
            mail.join(format!("{key}.json")).exists(),
            mail.join(format!("{key}.received")).exists(),
            matching("admission-"),
            matching("settlement-"),
            recovery_entries
                .iter()
                .filter(|entry| entry.file_name().to_string_lossy().starts_with("admission-"))
                .count(),
            recovery_entries
                .iter()
                .filter(|entry| entry.file_name().to_string_lossy().starts_with("settlement-"))
                .count(),
            history["entries"].as_array().map_or(0, Vec::len),
            root.join("fixture-pa-decision-provider-seen").exists()
        );
        panic!("Approved recommendation did not wake its PA session");
    }
}

async fn manager_link_fixture(router: &Router, root: &std::path::Path) {
    let mut teams = Vec::new();
    for n in 0..2 {
        let folder = root.join(format!("link-project-{n}"));
        fs::create_dir(&folder).unwrap();
        let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
        let pid = project["id"].as_str().unwrap().to_owned();
        let url = format!("/api/v1/projects/{pid}/teams");
        let board = request(router, &url, None).await;
        let mut spec = board["templates"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["id"] == "review")
            .unwrap()["spec"]
            .clone();
        spec["limits"]["dailyTokens"] = json!(1_000_000);
        for lane in spec["lanes"].as_array_mut().unwrap() {
            lane["dailyTokens"] = json!(200_000);
        }
        spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
        spec["source"] = json!({"kind":"conversation"});
        spec["jobs"] = json!([]);
        let created=request(router,&format!("{url}/commands"),Some(json!({"requestId":format!("link-team-{n}"),"teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
        let team = created["teamId"].as_str().unwrap().to_owned();
        let manager = tokio::time::timeout(Duration::from_secs(45), async {
            loop {
                let state = request(router, &url, None).await;
                let row = &state["teams"][0];
                if row["state"] == "active" && row["manager"]["id"].is_string() {
                    break row["manager"]["id"].as_str().unwrap().to_owned();
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        teams.push((pid, team, manager, url));
    }
    fs::write(root.join("linked-project"), &teams[1].0).unwrap();
    fs::write(root.join("linked-team"), &teams[1].1).unwrap();
    let source = &teams[0];
    let target = &teams[1];
    async fn ask(router: &Router, source: &(String, String, String, String), key: &str) {
        for _ in 0..30 {
            let board = request(router, &source.3, None).await;
            let (status,body)=call(router,&format!("{}/commands",source.3),Some(json!({"requestId":key,"teamId":source.1,"revision":board["teams"][0]["revision"],"command":{"kind":"message","to":"team","text":"Ask other manager"}}))).await;
            if status.is_success() {
                return;
            }
            assert_eq!(status, StatusCode::CONFLICT, "{body}");
        }
        panic!("Could not send the fixture manager question");
    }
    ask(router, source, "no-link").await;
    let session = format!("/api/v1/projects/{}/sessions/{}", source.0, source.2);
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &session, None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["tool"] == "team_contact" && row["error"] == true)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Manager did not reject the ungranted link");
    request(router,"/api/v1/team-manager-links",Some(json!({"links":[{"fromProjectId":source.0,"fromTeamId":source.1,"toProjectId":target.0,"toTeamId":target.1}]}))).await;
    ask(router, source, "with-link").await;
    tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let history = request(router, &session, None).await;
            if history["entries"].as_array().unwrap().iter().any(|row| {
                row["origin"] == target.2
                    && row["text"]
                        .as_str()
                        .is_some_and(|t| t.contains("Other manager replied"))
            }) && history["entries"].as_array().unwrap().iter().any(|row| {
                row["role"] == "assistant" && row["text"] == "Source received manager reply."
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Managers did not exchange the linked reply");
    let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
    assert!(!registry.worktree_peers(&source.2, &target.2));
}

async fn pa_message_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("pa-message-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let pid = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{pid}/teams");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!([]);
    let created=request(router,&format!("{url}/commands"),Some(json!({"requestId":"pa-message-team","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team = created["teamId"].as_str().unwrap();
    fs::write(root.join("pa-project"), pid).unwrap();
    fs::write(root.join("pa-team"), team).unwrap();
    let manager = tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let state = request(router, &url, None).await;
            let row = &state["teams"][0];
            if row["state"] == "active" && row["manager"]["id"].is_string() {
                break row["manager"]["id"].as_str().unwrap().to_owned();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let chat = request(router, "/api/chats", Some(json!({"model":"GPT"}))).await;
    let pa = chat["id"].as_str().unwrap();
    let config = |allow| json!({"sessionId":pa,"teams":[{"projectId":pid,"teamId":team,"canMessage":allow}]});
    request(router, "/api/v1/personal-assistant", Some(config(false))).await;
    let prompt = |text| json!({"text":text,"chat_model":"GPT","run_model":"GPT","auto":false,"manual":false});
    request(
        router,
        &format!("/api/chats/{pa}/messages"),
        Some(prompt("Ask the team without a messaging grant.")),
    )
    .await;
    let route = format!("/api/v1/projects/no-project/sessions/{pa}");
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            let state = request(router, "/api/state", None).await;
            let history = request(router, &route, None).await;
            if state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == pa && c["busy"] == false)
                && history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["tool"] == "pa_message" && entry["error"] == true)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("PA did not reject the ungranted message");
    request(router, "/api/v1/personal-assistant", Some(config(true))).await;
    request(
        router,
        &format!("/api/chats/{pa}/messages"),
        Some(prompt("Ask the team for its status.")),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let history = request(router, &route, None).await;
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["origin"] == manager
                    && entry["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("Manager confirms the fixture is ready"))
            }) && history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["role"] == "assistant" && entry["text"] == "PA brought the manager reply."
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("PA did not receive and process its manager's reply");
    let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
    assert!(
        !registry.worktree_peers(pa, &manager),
        "PA messaging must not grant filesystem access"
    );
}

async fn team_phone_grant_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("phone-grant-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["dailyTokens"] = json!(200_000);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!("ask_edits");
    spec["lanes"][0]["environment"] = json!("project");
    spec["rules"]["routine"] = json!("ask");
    let created=request(router,&commands,Some(json!({"requestId":"grant-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    let team = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["state"] == "active" && team["manager"]["id"].is_string() {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    request(router,&commands,Some(json!({"requestId":"grant-build","teamId":team_id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":"Build the page."}}))).await;
    let team = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["lanes"][0]["session"]["id"].is_string()
                && team["tasks"][0]["claim"].is_string()
            {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let lane = team["lanes"][0]["id"].as_str().unwrap();
    let session = team["lanes"][0]["session"]["id"].as_str().unwrap();
    let route = format!("/api/v1/projects/{project}/sessions/{session}");
    let approval = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            if let Some(a) = history["approvals"]
                .as_array()
                .unwrap()
                .iter()
                .find(|a| a["tool"] == "write")
            {
                break a.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("first lane edit approval did not appear");
    assert!(!folder.join("lane-edit-0.txt").exists());
    let grant = json!({"epoch":approval["epoch"],"team":team_id,"lane":lane,"claim":team["tasks"][0]["claim"],"mode":"ask_edits","rule":"ask"});
    fs::write(
        root.join("tiller-state/native-v1")
            .join(session)
            .join("phone-edit-grant.json"),
        grant.to_string(),
    )
    .unwrap();
    request(
        router,
        &format!("{route}/edits/{}", approval["id"].as_str().unwrap()),
        Some(json!({"approved":true,"epoch":approval["epoch"]})),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            if folder.join("lane-edit-1.txt").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("lane did not apply the second authorized edit");
    assert_eq!(
        fs::read_to_string(folder.join("lane-edit-0.txt")).unwrap(),
        "edit 0\n"
    );
    assert_eq!(
        fs::read_to_string(folder.join("lane-edit-1.txt")).unwrap(),
        "edit 1\n"
    );
}

async fn manager_script_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("manager-script-project");
    fs::create_dir(&folder).unwrap();
    let script = root.join("manager-script");
    fs::write(
        &script,
        "#!/bin/sh\nprintf manager-done > manager-result.txt\nprintf MANAGER_DONE\n",
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    request(
        router,
        "/api/connectors/scripts",
        Some(json!({"name":"fixture","command":script,"keys":[]})),
    )
    .await;
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project_id = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{project_id}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["dailyTokens"] = json!(200_000);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["rules"]["cmd"] = json!("ask");
    let created = request(router,&commands,Some(json!({"requestId":"manager-script-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    let team = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["state"] == "active" && team["manager"]["id"].is_string() {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let manager = team["manager"]["id"].as_str().unwrap();
    request(
        router,
        &format!("/api/chats/{manager}"),
        Some(json!({"action":"mode","mode":"allow_all"})),
    )
    .await;
    request(router,&commands,Some(json!({"requestId":"manager-script-message","teamId":team_id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":"Run the manager fixture script"}}))).await;
    let route = format!("/api/v1/projects/{project_id}/sessions/{manager}");
    let approval = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            if let Some(item) = history["approvals"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["tool"] == "script_run")
            {
                break item.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("manager script approval did not appear");
    assert!(!folder.join("manager-result.txt").exists());
    assert_eq!(approval["input"]["arguments"], json!(["check"]));
    let snapshot = request(router, &url, None).await;
    assert!(
        snapshot["pendingEdits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == approval["id"]
                && item["tool"] == "script_run"
                && item["input"]["name"] == "fixture")
    );
    request(
        router,
        &format!("{route}/edits/{}", approval["id"].as_str().unwrap()),
        Some(json!({"approved":true,"epoch":approval["epoch"]})),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["tool"] == "script_run"
                    && entry["error"] == false
                    && entry["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("MANAGER_DONE"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("manager script did not resume after approval");
    assert_eq!(
        fs::read_to_string(folder.join("manager-result.txt")).unwrap(),
        "manager-done"
    );
}

async fn team_script_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("script-lane-project");
    fs::create_dir(&folder).unwrap();
    let worktree = root.join("worktree-script-case").exists();
    if worktree {
        assert!(
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&folder)
                .status()
                .unwrap()
                .success()
        );
        assert!(
            std::process::Command::new("git")
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "commit",
                    "--allow-empty",
                    "-qm",
                    "fixture"
                ])
                .current_dir(&folder)
                .status()
                .unwrap()
                .success()
        );
    }
    // HP harness (Manager item 1): the script needs the named key TILLER_SMOKE_KEY, stored through PUT /api/keys/{name}
    // in the private test keyring; it fails unless the engine hands it exactly that value.
    const KEY_VALUE: &str = "tiller-script-key-fixture";
    let script = root.join("lane-script");
    fs::write(&script,format!("#!/bin/sh\n[ \"${{TILLER_SMOKE_KEY-}}\" = '{KEY_VALUE}' ] || {{ printf KEY_MISSING; exit 3; }}\nprintf lane-done > lane-script-result.txt\nprintf LANE_DONE\n")).unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    request(
        router,
        "/api/connectors/scripts",
        Some(json!({"name":"fixture","command":script,"keys":["TILLER_SMOKE_KEY"]})),
    )
    .await;
    let stored = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/keys/TILLER_SMOKE_KEY")
                .header("origin", ORIGIN)
                .header("content-type", "application/json")
                .body(Body::from(json!({"value":KEY_VALUE}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = stored.status();
    let stored: Value = serde_json::from_slice(
        &axum::body::to_bytes(stored.into_body(), usize::MAX)
            .await
            .unwrap(),
    )
    .unwrap();
    assert!(status.is_success(), "key not stored: {status} {stored}");
    assert_eq!(stored, json!({"name":"TILLER_SMOKE_KEY","stored":true}));
    assert_eq!(
        request(router, "/api/keys", None).await["keys"],
        json!([{"name":"TILLER_SMOKE_KEY","usedBy":["fixture"]}])
    );
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    if worktree {
        request(
            router,
            "/api/connectors/scripts/fixture/access",
            Some(json!({"action":"project","project":project,"enabled":false})),
        )
        .await;
    }
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["dailyTokens"] = json!(200_000);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!("allow_all");
    spec["lanes"][0]["environment"] = json!(if worktree { "worktree" } else { "project" });
    spec["rules"]["cmd"] = json!("ask");
    let created=request(router,&commands,Some(json!({"requestId":"script-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    let team = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["state"] == "active" && team["manager"]["id"].is_string() {
                break team;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    request(router,&commands,Some(json!({"requestId":"script-build","teamId":team_id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":"Build the page."}}))).await;
    let lane = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let team = request(router, &url, None).await["teams"][0].clone();
            if team["lanes"][0]["session"]["id"].is_string() {
                break team["lanes"][0]["session"]["id"]
                    .as_str()
                    .unwrap()
                    .to_owned();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap();
    let session_project = if worktree { &lane } else { project };
    let route = format!("/api/v1/projects/{session_project}/sessions/{lane}");
    if worktree {
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let history = request(router, &route, None).await;
                assert!(
                    history["approvals"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|a| a["tool"] != "script_run")
                );
                if history["entries"].as_array().unwrap().iter().any(|entry| {
                    entry["tool"] == "script_run"
                        && entry["error"] == true
                        && entry["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("disabled for this project"))
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("disabled script was not refused in the worktree");
        return;
    }
    let approval = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            if let Some(a) = history["approvals"]
                .as_array()
                .unwrap()
                .iter()
                .find(|a| a["tool"] == "script_run")
            {
                break a.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("lane script approval did not appear");
    assert!(!folder.join("lane-script-result.txt").exists());
    assert_eq!(
        approval["approval_context"]["pin"]["keys"],
        json!(["TILLER_SMOKE_KEY"]),
        "the approval must name the key the script receives: {approval}"
    );
    assert!(
        !approval.to_string().contains(KEY_VALUE),
        "the approval must never carry the key's value"
    );
    request(
        router,
        &format!("{route}/edits/{}", approval["id"].as_str().unwrap()),
        Some(json!({"approved":true,"epoch":approval["epoch"]})),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["tool"] == "script_run"
                    && entry["error"] == false
                    && entry["text"]
                        .as_str()
                        .is_some_and(|s| s.contains("LANE_DONE"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("lane script did not finish");
    assert_eq!(
        fs::read_to_string(folder.join("lane-script-result.txt")).unwrap(),
        "lane-done"
    );
}

async fn outside_lane_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("outside-project");
    let granted = root.join("outside-granted");
    let ungranted = root.join("outside-ungranted");
    for path in [&folder, &granted, &ungranted] {
        fs::create_dir(path).unwrap();
    }
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    request(
        router,
        &format!("/api/projects/{project}"),
        Some(
            json!({"action":"root_access","path":granted,"read":true,"edit":true,"command":false}),
        ),
    )
    .await;
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!("allow_all");
    spec["lanes"][0]["environment"] = json!("project");
    let created=request(router,&commands,Some(json!({"requestId":"outside-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap()
    }
    let team = wait_team(router, &url, |t| {
        t["state"] == "active" && t["manager"]["id"].is_string()
    })
    .await;
    request(router,&commands,Some(json!({"requestId":"outside-build","teamId":team_id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":"Build the page."}}))).await;
    let planned = wait_team(router, &url, |t| {
        t["tasks"].as_array().is_some_and(|t| !t.is_empty())
            && t["lanes"][0]["session"]["id"].is_string()
    })
    .await;
    fs::write(
        root.join("approved-task"),
        planned["tasks"][0]["id"].as_str().unwrap(),
    )
    .unwrap();
    let session = planned["lanes"][0]["session"]["id"].as_str().unwrap();
    let route = format!("/api/v1/projects/{project}/sessions/{session}");
    let mut answered = std::collections::HashSet::new();
    tokio::time::timeout(Duration::from_secs(80), async {
        loop {
            let history = request(router, &route, None).await;
            for approval in history["approvals"].as_array().unwrap() {
                let id = approval["id"].as_str().unwrap();
                if answered.insert(id.to_string()) {
                    let path = approval["path"].as_str().unwrap();
                    assert!(
                        !granted
                            .join(if answered.len() == 1 {
                                "0.txt"
                            } else {
                                "1.txt"
                            })
                            .exists()
                    );
                    assert!(
                        path.contains(if answered.len() == 1 {
                            "0.txt"
                        } else {
                            "1.txt"
                        }),
                        "{approval}"
                    );
                    request(
                        router,
                        &format!("{route}/edits/{id}"),
                        Some(json!({"approved":answered.len()==1,"epoch":approval["epoch"]})),
                    )
                    .await;
                }
            }
            let writes = history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|entry| entry["tool"] == "write")
                .collect::<Vec<_>>();
            if writes.len() >= 3 {
                assert_eq!(
                    writes
                        .iter()
                        .map(|entry| entry["error"].as_bool().unwrap())
                        .collect::<Vec<_>>(),
                    [false, true, true],
                    "{history}"
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Pi did not finish the outside-folder approval scenario");
    assert_eq!(answered.len(), 2);
    assert_eq!(
        fs::read_to_string(granted.join("0.txt")).unwrap(),
        "result 0\n"
    );
    assert!(!granted.join("1.txt").exists() && !ungranted.join("2.txt").exists());
}

async fn lane_mode_fixture(router: &Router, root: &std::path::Path) {
    let folder = root.join("live-mode-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{project}/teams");
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!("allow_edits");
    spec["lanes"][0]["environment"] = json!("project");
    let created = request(router, &commands, Some(json!({"requestId":"mode-new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("lane mode fixture did not reach its next state")
    }
    let team = wait_team(router, &url, |team| {
        team["state"] == "active" && team["manager"]["id"].is_string()
    })
    .await;
    request(
        router,
        &commands,
        Some(
            json!({"requestId":"mode-build","teamId":team_id,"revision":team["revision"],
        "command":{"kind":"message","to":"team","text":"Build the page."}}),
        ),
    )
    .await;
    let planned = wait_team(router, &url, |team| {
        team["tasks"]
            .as_array()
            .is_some_and(|tasks| !tasks.is_empty())
    })
    .await;
    fs::write(
        root.join("approved-task"),
        planned["tasks"][0]["id"].as_str().unwrap(),
    )
    .unwrap();
    for (step, mode) in [(0, "plan_first"), (1, "allow_all")] {
        tokio::time::timeout(Duration::from_secs(60), async {
            while !root.join(format!("lane-mode-wait-{step}")).exists() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .unwrap();
        let current = wait_team(router, &url, |team| team["lanes"][0]["state"] == "running").await;
        let lane = current["lanes"][0]["id"].as_str().unwrap();
        request(router,&commands,Some(json!({"requestId":format!("mode-{step}"),"teamId":team_id,"revision":current["revision"],
            "command":{"kind":"edit_lane","laneId":lane,"changes":{"mode":mode}}}))).await;
        let session = current["lanes"][0]["session"]["id"].as_str().unwrap();
        let state = request(router, "/api/state", None).await;
        let chat = state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == session)
            .unwrap();
        assert_eq!(
            chat["mode"], mode,
            "lane chat reported a different permission"
        );
        if step == 1 {
            assert!(
                !folder.join("hello-world.html").exists(),
                "plan mode allowed a write"
            );
        }
        fs::write(root.join(format!("lane-mode-release-{step}")), "go").unwrap();
    }
    let current = wait_team(router, &url, |team| {
        team["lanes"][0]["session"]["id"].is_string()
    })
    .await;
    let session = current["lanes"][0]["session"]["id"].as_str().unwrap();
    let route = format!("/api/v1/projects/{project}/sessions/{session}");
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &route, None).await;
            let writes = history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|entry| entry["tool"] == "write")
                .collect::<Vec<_>>();
            if writes.iter().any(|entry| entry["error"] == true)
                && writes.iter().any(|entry| entry["error"] == false)
            {
                assert_eq!(
                    fs::read_to_string(folder.join("hello-world.html")).unwrap(),
                    PAGE
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Pi did not record both denied and allowed writes");
}

async fn conversational_team_fixture(
    router: &Router,
    root: &std::path::Path,
    failure: bool,
    budget: bool,
    git: bool,
    automatic: bool,
    human_review: bool,
    cross: bool,
    packages: bool,
    deny_packages: bool,
) {
    let folder = root.join("conversation-project");
    fs::create_dir(&folder).unwrap();
    let working = if cross {
        let path = root.join("cross-review-project");
        fs::create_dir(&path).unwrap();
        path
    } else {
        folder.clone()
    };
    if packages {
        fs::write(
            working.join("package-lock.json"),
            r#"{"lockfileVersion":3,"packages":{}}"#,
        )
        .unwrap();
    }
    if git {
        for args in [
            vec!["init", "-q"],
            vec![
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "--allow-empty",
                "-qm",
                "initial",
            ],
        ] {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(&working)
                    .status()
                    .unwrap()
                    .success()
            );
        }
    }
    let project = request(
        router,
        "/api/projects",
        Some(json!({"path":folder,"check":"grep -q 'Hello, World!' hello-world.html"})),
    )
    .await;
    let gate_case = fs::read_to_string(root.join("gate-case")).ok();
    if let Some(case) = &gate_case {
        let script = root.join("fake-gate.sh");
        let body = if case.contains("timeout") {
            "sleep 10\n"
        } else if case.contains("failure") {
            "printf 'fixture gate failed\\n'; exit 1\n"
        } else {
            "test -f hello-world.html || exit 3; printf 'fixture gate passed\\n'\n"
        };
        fs::write(&script, body).unwrap();
        let path = format!("/api/projects/{}/gate", project["id"].as_str().unwrap());
        assert!(request(router, &path, None).await["gate"].is_null());
        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&path)
                    .method("PUT")
                    .header("origin", ORIGIN)
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({"command":"/bin/sh","args":[script],"timeoutSeconds":1}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            response.status().is_success(),
            "gate PUT: {}",
            response.status()
        );
        assert_eq!(
            request(router, &path, None).await["gate"]["command"],
            "/bin/sh"
        );
    }

    let review_project = if cross {
        request(
            router,
            "/api/projects",
            Some(json!({"path":working,"check":"grep -q 'Hello, World!' hello-world.html"})),
        )
        .await
    } else {
        project.clone()
    };
    let url = format!("/api/v1/projects/{}/teams", project["id"].as_str().unwrap());
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    if budget {
        spec["limits"]["dailyTokens"] = json!(10);
        spec["limits"]["exhaustion"] = json!("smaller");
    }
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    spec["lanes"][0]["mode"] = json!(if git || packages {
        "allow_all"
    } else {
        "allow_edits"
    });
    spec["lanes"][0]["environment"] = json!(if gate_case
        .as_ref()
        .is_some_and(|case| !case.contains("acceptance"))
    {
        "worktree"
    } else {
        "project"
    });
    if cross {
        spec["lanes"][0]["projectId"] = review_project["id"].clone();
    }
    let created = request(router, &commands, Some(json!({"requestId":"new-chat-team","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team_id = created["teamId"].as_str().unwrap();
    async fn wait_team(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        let result = tokio::time::timeout(Duration::from_secs(90), async {
            loop {
                let team = request(router, url, None).await["teams"][0].clone();
                if predicate(&team) {
                    return team;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await;
        match result {
            Ok(team) => team,
            Err(_) => {
                let board = request(router, url, None).await;
                if let Some(manager) = board["teams"][0]["manager"]["id"].as_str()
                    && let Some(root) = std::env::var_os("TILLER_MANAGED_CHAT_CYCLE_FIXTURE")
                {
                    let root = std::path::PathBuf::from(root);
                    eprintln!(
                        "fixture provider received a non-title request: {}",
                        root.join("fixture-provider-non-title").exists()
                    );
                    if let Ok(files) = fs::read_dir(&root) {
                        let prefix = format!("fixture-stderr-{manager}-");
                        for file in files
                            .flatten()
                            .filter(|file| file.file_name().to_string_lossy().starts_with(&prefix))
                        {
                            if let Ok(categories) = fs::read_to_string(file.path()) {
                                eprintln!("disposable manager error categories: {categories}");
                            }
                        }
                    }
                    let dir = root.join("tiller-state/native-v1").join(manager);
                    let owner: Option<Value> = fs::read(dir.join("owner.json"))
                        .ok()
                        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
                    eprintln!(
                        "fixture manager owner: {} delivery error: {} unresolved admission: {}",
                        owner.as_ref().is_some_and(|value| value["pid"].is_number()),
                        dir.join("delivery-error.json").exists(),
                        dir.join("admission-unresolved.json").exists()
                    );
                    if let Ok(files) = fs::read_dir(dir.join("mail")) {
                        eprintln!(
                            "fixture manager mail entries: {}",
                            files.filter_map(Result::ok).count()
                        );
                    }
                    if let Some(project) = board["teams"][0]["manager"]["projectId"].as_str() {
                        let path = format!("/api/v1/projects/{project}/sessions/{manager}");
                        let (status, snapshot) = call(router, &path, None).await;
                        eprintln!(
                            "fixture manager session {status}: state={} entries={} mailRecovery={}",
                            snapshot["state"],
                            snapshot["entries"].as_array().map_or(0, Vec::len),
                            snapshot["mailRecovery"]["unknownAdmissions"]
                        );
                    }
                }
                panic!("conversational team did not reach the expected state: {board}")
            }
        }
    }
    async fn say(router: &Router, url: &str, commands: &str, id: &str, key: &str, text: &str) {
        for _ in 0..20 {
            let team = request(router, url, None).await["teams"][0].clone();
            let (status, body) = call(router,commands,Some(json!({"requestId":key,"teamId":id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":text}}))).await;
            if status.is_success() {
                return;
            }
            assert_eq!(status, StatusCode::CONFLICT, "{body}");
        }
        panic!("Could not submit the channel message");
    }
    let initial = wait_team(router, &url, |team| {
        team["state"] == "active" && team["manager"]["id"].is_string()
    })
    .await;
    let manager = initial["manager"]["id"].as_str().unwrap();
    let changed = request(
        router,
        &format!("/api/chats/{manager}"),
        Some(json!({"action":"mode","mode":"plan_first"})),
    )
    .await;
    assert_eq!(changed["chat"]["mode"], "plan_first");
    assert!(initial["plan"].is_null());
    say(router, &url, &commands, team_id, "hello", "Hello manager").await;
    if root.join("manager-live-case").exists() {
        tokio::time::timeout(Duration::from_secs(45), async {
            while !root.join("manager-live-started").exists() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("manager did not start its turn");
        let active = request(router, &url, None).await["teams"][0].clone();
        assert_eq!(
            active["manager"]["status"], "working",
            "manager status during its real Pi turn: {active}"
        );
        let history_url = format!(
            "/api/v1/projects/{}/sessions/{manager}",
            project["id"].as_str().unwrap()
        );
        fs::write(root.join("manager-live-release"), "1").unwrap();
        let history =
            tokio::time::timeout(Duration::from_secs(45), async {
                loop {
                    let history = request(router, &history_url, None).await;
                    if history["entries"].as_array().unwrap().iter().any(|row| {
                        row["role"] == "assistant" && row["text"] == "Hello from manager."
                    }) {
                        break history;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            })
            .await
            .expect("manager reply did not reach Pi history");
        let rows = history["entries"].as_array().unwrap();
        assert_eq!(
            rows.iter()
                .filter(|row| row["role"] == "assistant" && row["text"] == "Hello from manager.")
                .count(),
            1
        );
        tokio::time::sleep(Duration::from_millis(800)).await;
        let after = request(router, &url, None).await["teams"][0].clone();
        assert_eq!(
            after["channel"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| row["text"] == "Hello from manager.")
                .count(),
            0,
            "a second completed reply appeared in the channel: {after}"
        );
        // Read the two sources in both orders: the result remains one persisted reply.
        for session_first in [true, false] {
            let (session, board) = if session_first {
                (
                    request(router, &history_url, None).await,
                    request(router, &url, None).await,
                )
            } else {
                let board = request(router, &url, None).await;
                let session = request(router, &history_url, None).await;
                (session, board)
            };
            let count = session["entries"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| row["role"] == "assistant" && row["text"] == "Hello from manager.")
                .count()
                + board["teams"][0]["channel"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|row| row["text"] == "Hello from manager.")
                    .count();
            assert_eq!(count, 1);
        }
        return;
    }
    if budget {
        let stopped = wait_team(router, &url, |team| {
            team["state"] == "paused"
                && team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|item| item["kind"] == "budget" && item["status"] == "pending")
        })
        .await;
        assert!(stopped["budget"]["used"].as_u64().unwrap() >= 10);
        let item = stopped["inbox"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["kind"] == "budget")
            .unwrap();
        let limit = item["choices"][0]["limit"].as_u64().unwrap();
        request(router,&commands,Some(json!({"requestId":"allow-budget","teamId":team_id,"revision":stopped["revision"],"command":{"kind":"answer","itemId":item["id"],"choiceId":"raise_25"}}))).await;
        let resumed = wait_team(router, &url, |team| team["state"] == "active").await;
        assert_eq!(resumed["budget"]["limit"], limit);
        return;
    }
    let history_url = format!(
        "/api/v1/projects/{}/sessions/{manager}",
        project["id"].as_str().unwrap()
    );
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(router, &history_url, None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "Hello from manager.")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("manager did not answer in its Pi session");
    let chatted = request(router, &url, None).await["teams"][0].clone();
    assert!(chatted["tasks"].as_array().unwrap().is_empty());
    assert!(
        !chatted["channel"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "Hello from manager.")
    );
    request(
        router,
        &format!("/api/chats/{manager}"),
        Some(json!({"action":"mode","mode":if human_review {"allow_edits"}else{"allow_all"}})),
    )
    .await;
    say(
        router,
        &url,
        &commands,
        team_id,
        "build",
        "Build a simple hello world page.",
    )
    .await;
    let planned = wait_team(router, &url, |team| {
        !team["tasks"].as_array().unwrap().is_empty()
    })
    .await;
    assert_eq!(planned["state"], "active");
    assert_eq!(planned["plan"]["approval"], "automatic");
    fs::write(
        root.join("approved-task"),
        planned["tasks"][0]["id"].as_str().unwrap(),
    )
    .unwrap();
    if packages {
        let lane = wait_team(router, &url, |team| {
            team["lanes"][0]["session"]["id"].is_string()
        })
        .await;
        let session = lane["lanes"][0]["session"]["id"].as_str().unwrap();
        let pid = project["id"].as_str().unwrap();
        let history_url = format!("/api/v1/projects/{pid}/sessions/{session}");
        let pending = tokio::time::timeout(Duration::from_secs(25), async {
            loop {
                let history = request(router, &history_url, None).await;
                if let Some(item) = history["approvals"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["tool"] == "prepare_npm_dependencies")
                {
                    return item.clone();
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("package approval did not appear");
        assert!(
            pending["patch"].as_str().unwrap().contains("SHA-256"),
            "approval must show the lockfile fingerprint: {pending}"
        );
        request(
            router,
            &format!("{history_url}/edits/{}", pending["id"].as_str().unwrap()),
            Some(json!({"approved":!deny_packages,"epoch":pending["epoch"]})),
        )
        .await;
        let done = wait_team(router, &url, |team| {
            team["tasks"][0]["state"]
                == if deny_packages {
                    "stopped"
                } else {
                    "ready_for_review"
                }
        })
        .await;
        let history = request(router, &history_url, None).await;
        let results: Vec<_> = history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["tool"] == "prepare_npm_dependencies")
            .collect();
        if deny_packages {
            assert!(
                results.iter().any(|item| item["error"] == true),
                "{done} {history}"
            );
            assert!(
                !root
                    .join("tiller-state/native-v1")
                    .join(session)
                    .join("npm-downloads")
                    .exists()
            );
        } else {
            assert!(
                results.iter().any(|item| item["error"] == false
                    && item["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("\"archives\":0"))),
                "{done} {history}"
            );
        }
        return;
    }
    if failure {
        let failed = wait_team(router, &url, |team| {
            team["channel"].as_array().unwrap().iter().any(|item| {
                item["from"] == team["lanes"][0]["session"]["id"]
                    && item["kind"] == "error"
                    && item["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("Fixture provider rejected lane request"))
            })
        })
        .await;
        assert!(
            failed["channel"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["kind"] == "error" && item["entryId"].is_string())
        );
        return;
    }
    if let Some(case) = gate_case
        .as_ref()
        .filter(|case| !case.contains("acceptance"))
    {
        let failed = case.contains("failure") || case.contains("timeout");
        let result = wait_team(router, &url, |team| {
            if failed {
                team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|i| i["kind"] == "gate_failure" && i["status"] == "pending")
            } else {
                team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|i| i["kind"] == "task_review" && i["status"] == "pending")
            }
        })
        .await;
        let cwd = result["tasks"][0]["checkpoint"]["cwd"].as_str().unwrap();
        assert_ne!(std::path::Path::new(cwd), working);
        assert!(std::path::Path::new(cwd).join("hello-world.html").exists());
        let ledger = fs::read_to_string(root.join("tiller-state/activity.jsonl")).unwrap();
        let gate = ledger
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|v| v["entity"] == "project_gate")
            .expect("gate missing from ledger");
        assert_eq!(gate["passed"], !failed);
        if failed {
            let expected = if case.contains("timeout") {
                "gate failed: timed out"
            } else {
                "gate failed: fixture gate failed"
            };
            assert_eq!(result["tasks"][0]["state"], "blocked");
            assert!(
                result["channel"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|i| i["text"] == expected)
            );
            assert!(
                result["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|i| i["kind"] == "gate_failure" && i["title"] == expected)
            );
            assert_eq!(gate["timedOut"], case.contains("timeout"));
        } else {
            assert_eq!(result["tasks"][0]["state"], "ready_for_review");
            assert_eq!(gate["exitCode"], 0);
        }
        return;
    }
    let done = wait_team(router, &url, |team| {
        team["tasks"][0]["state"] == "ready_for_review"
    })
    .await;
    let decision = if human_review {
        let with_decision = tokio::time::timeout(
            Duration::from_secs(20),
            wait_team(router, &url, |team| {
                team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|item| item["kind"] == "task_review" && item["status"] == "pending")
            }),
        )
        .await
        .expect("edit auto did not create a human review decision");
        Some(
            with_decision["inbox"]
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["kind"] == "task_review")
                .unwrap()["id"]
                .clone(),
        )
    } else {
        None
    };
    assert_eq!(
        fs::read_to_string(working.join("hello-world.html")).unwrap(),
        PAGE
    );
    assert!(
        done["channel"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["from"] == done["lanes"][0]["session"]["id"]
                && item["entryId"].is_string())
    );
    if git {
        let pid = review_project["id"].as_str().unwrap();
        let location = request(
            router,
            &format!("/api/projects/{pid}/records-location"),
            None,
        )
        .await;
        assert_eq!(
            location["adjacent"], true,
            "Git project records should be adjacent: {location}"
        );
        let records = std::path::PathBuf::from(location["path"].as_str().unwrap());
        let lane_session = done["lanes"][0]["session"]["id"].as_str().unwrap();
        request(
            router,
            &format!("/api/chats/{lane_session}/continuity"),
            Some(json!({"action":"handover","body":"Fixture handover for the next turn."})),
        )
        .await;
        assert!(records.join("handovers").is_dir());
        assert!(!records.starts_with(&working));
        let head = Command::new("git")
            .args(["rev-parse", "HEAD"])
            .current_dir(&working)
            .output()
            .unwrap();
        let contents = Command::new("git")
            .args(["show", "HEAD:hello-world.html"])
            .current_dir(&working)
            .output()
            .unwrap();
        assert!(
            head.status.success() && contents.status.success(),
            "Pi did not commit its page"
        );
        assert_eq!(contents.stdout, PAGE.as_bytes());
        assert_eq!(
            done["tasks"][0]["checkpoint"]["commit"],
            String::from_utf8(head.stdout).unwrap().trim()
        );
        let (status,body)=call(router,&commands,Some(json!({"requestId":"accept-without-proof","teamId":team_id,"revision":done["revision"],"command":{
            "kind":"review_task","taskId":done["tasks"][0]["id"],"entryId":done["tasks"][0]["checkpoint"]["entryId"],"accepted":true
        }}))).await;
        assert_eq!(
            status,
            StatusCode::CONFLICT,
            "Acceptance without independent proof must be blocked: {body}"
        );
        if let Some(decision) = &decision {
            let current = request(router, &url, None).await["teams"][0].clone();
            let (status,_) = call(router,&commands,Some(json!({"requestId":"decision-without-proof","teamId":team_id,"revision":current["revision"],"command":{"kind":"answer","itemId":decision,"choiceId":"accept"}}))).await;
            assert_eq!(
                status,
                StatusCode::CONFLICT,
                "a decision cannot bypass the proof gate"
            );
        }
    }
    if !git {
        for args in [
            vec!["init", "-q"],
            vec!["add", "hello-world.html"],
            vec![
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-qm",
                "fixture",
            ],
        ] {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(&working)
                    .status()
                    .unwrap()
                    .success()
            );
        }
    }
    let head = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .current_dir(&working)
        .output()
        .unwrap();
    assert!(head.status.success());
    fs::write(root.join("reviewer-head"), head.stdout).unwrap();
    let reviewer = if automatic {
        fs::write(
            root.join("auto-review-task"),
            done["tasks"][0]["id"].as_str().unwrap(),
        )
        .unwrap();
        say(
            router,
            &url,
            &commands,
            team_id,
            "automatic-request-review",
            "Fixture start review",
        )
        .await;
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let state = request(router, "/api/state", None).await;
                if let Some(chat) = state["chats"].as_array().unwrap().iter().find(|chat| {
                    chat["agent_parent"] == manager && chat["agent_kind"] == "reviewer"
                }) {
                    return chat["id"].as_str().unwrap().to_owned();
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("manager did not start a fresh reviewer")
    } else {
        request(router,&format!("/api/chats/{manager}/agents"),Some(json!({"name":"Fixture reviewer","kind":"reviewer","brief":"Fixture reviewer bootstrap","model":"GPT"}))).await["chat_id"].as_str().unwrap().to_owned()
    };
    let allowed: Value = serde_json::from_slice(
        &fs::read(
            root.join("tiller-state/native-v1")
                .join(&reviewer)
                .join("allowed-tools.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert!(
        allowed
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool == "review_record"),
        "team reviewer cannot record its proof: {allowed}"
    );
    if automatic {
        say(
            router,
            &url,
            &commands,
            team_id,
            "retry-automatic-review",
            "Fixture retry review",
        )
        .await;
        tokio::time::timeout(Duration::from_secs(35), async {
            loop {
                let history = request(
                    router,
                    &format!(
                        "/api/v1/projects/{}/sessions/{manager}",
                        project["id"].as_str().unwrap()
                    ),
                    None,
                )
                .await;
                let results: Vec<_> = history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|item| item["tool"] == "team_request_review")
                    .collect();
                if results.len() >= 2 {
                    assert!(
                        results.iter().all(|item| item["error"] == false),
                        "review retry failed: {history}"
                    );
                    let ids: Vec<_> = results
                        .iter()
                        .map(|item| {
                            serde_json::from_str::<Value>(item["text"].as_str().unwrap())
                                    .unwrap()["chat_id"]
                                    .clone()
                        })
                        .collect();
                    assert!(
                        ids.iter().all(|id| id == &reviewer),
                        "review retry created a different chat: {ids:?}"
                    );
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("manager did not retry the review request");
    }
    tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let history = request(
                router,
                &format!(
                    "/api/v1/projects/{}/sessions/{reviewer}",
                    review_project["id"].as_str().unwrap()
                ),
                None,
            )
            .await;
            assert!(
                !history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["tool"] == "review_record" && entry["error"] == true),
                "review evidence failed: {history}"
            );
            if history["entries"].as_array().unwrap().iter().any(|entry| {
                entry["tool"] == "review_record"
                    && entry["error"] == false
                    && entry["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("PASS"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("fresh Pi reviewer did not save a passing independent review");
    if cross {
        let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
        assert!(
            !registry.worktree_peers(&reviewer, manager),
            "review messaging must not grant cross-project file access"
        );
        tokio::time::timeout(Duration::from_secs(35), async {
            loop {
                let history = request(
                    router,
                    &format!(
                        "/api/v1/projects/{}/sessions/{manager}",
                        project["id"].as_str().unwrap()
                    ),
                    None,
                )
                .await;
                if history["entries"].as_array().unwrap().iter().any(|item| {
                    item["origin"] == reviewer
                        && item["delivery_key"]
                            .as_str()
                            .is_some_and(|key| key.starts_with("reply:peer:"))
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("cross-project reviewer did not report to its manager");
    }
    if git {
        let verdict = request(
            router,
            &format!(
                "/api/projects/{}/verdict",
                review_project["id"].as_str().unwrap()
            ),
            Some(json!({"ticket":"FIXTURE-1"})),
        )
        .await;
        assert_eq!(
            verdict["verdict"]["passed"], true,
            "gate did not pass: {verdict}"
        );
        let latest = request(router, &url, None).await["teams"][0].clone();
        let (status,body)=call(router,&commands,Some(json!({"requestId":"accept-without-visual","teamId":team_id,"revision":latest["revision"],"command":{
            "kind":"review_task","taskId":latest["tasks"][0]["id"],"entryId":latest["tasks"][0]["checkpoint"]["entryId"],"accepted":true
        }}))).await;
        assert_eq!(
            status,
            StatusCode::CONFLICT,
            "UI work requires visual evidence: {body}"
        );
        let screenshot = root.join("fixture-screenshot.png");
        fs::write(
            &screenshot,
            include_bytes!("../../../docs/screenshots/developer.png"),
        )
        .unwrap();
        let visual = request(
            router,
            &format!(
                "{url}/{team_id}/tasks/{}/visual",
                latest["tasks"][0]["id"].as_str().unwrap()
            ),
            Some(json!({"entryId":latest["tasks"][0]["checkpoint"]["entryId"],"path":screenshot})),
        )
        .await;
        assert!(
            visual["sha256"].is_string(),
            "visual evidence has no fingerprint: {visual}"
        );
        let saved = root
            .join("tiller-state")
            .join("team-visual")
            .join(team_id)
            .join(latest["tasks"][0]["id"].as_str().unwrap())
            .join(format!("{}.bin", visual["id"].as_str().unwrap()));
        fs::write(&saved, b"altered").unwrap();
        let (status,_)=call(router,&commands,Some(json!({"requestId":"accept-corrupt-visual","teamId":team_id,"revision":latest["revision"],"command":{
            "kind":"review_task","taskId":latest["tasks"][0]["id"],"entryId":latest["tasks"][0]["checkpoint"]["entryId"],"accepted":true
        }}))).await;
        assert_eq!(
            status,
            StatusCode::CONFLICT,
            "corrupted visual evidence must not authorize acceptance"
        );
        fs::write(
            &saved,
            include_bytes!("../../../docs/screenshots/developer.png"),
        )
        .unwrap();
        let latest = request(router, &url, None).await["teams"][0].clone();
        if automatic {
            fs::write(
                root.join("auto-review-task"),
                latest["tasks"][0]["id"].as_str().unwrap(),
            )
            .unwrap();
            fs::write(
                root.join("auto-review-entry"),
                latest["tasks"][0]["checkpoint"]["entryId"]
                    .as_str()
                    .unwrap(),
            )
            .unwrap();
            say(
                router,
                &url,
                &commands,
                team_id,
                "automatic-review",
                "Fixture accept reviewed work",
            )
            .await;
            let accepted = match tokio::time::timeout(
                Duration::from_secs(35),
                wait_team(router, &url, |team| team["tasks"][0]["state"] == "complete"),
            )
            .await
            {
                Ok(team) => team,
                Err(_) => {
                    let team = request(router, &url, None).await;
                    let history = request(
                        router,
                        &format!(
                            "/api/v1/projects/{}/sessions/{manager}",
                            project["id"].as_str().unwrap()
                        ),
                        None,
                    )
                    .await;
                    panic!("manager did not accept verified work: board={team}, manager={history}");
                }
            };
            let record = &accepted["tasks"][0]["reviews"][0];
            assert_eq!(record["by"], "manager");
            assert_eq!(record["acceptedBySessionId"], manager);
            assert!(record["acceptanceEntryId"].is_string());
            if gate_case
                .as_ref()
                .is_some_and(|case| case.contains("acceptance"))
            {
                let ledger = fs::read_to_string(root.join("tiller-state/activity.jsonl")).unwrap();
                let gates: Vec<Value> = ledger
                    .lines()
                    .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                    .filter(|row| row["entity"] == "project_gate")
                    .collect();
                assert!(
                    gates
                        .iter()
                        .any(|row| row["action"] == "verify" && row["passed"] == true)
                );
                assert!(
                    gates
                        .iter()
                        .any(|row| row["action"] == "acceptance verification"
                            && row["passed"] == true)
                );
            }
            return;
        }
        if let Some(decision) = decision {
            request(router,&commands,Some(json!({"requestId":"decision-with-proof","teamId":team_id,"revision":latest["revision"],"command":{"kind":"answer","itemId":decision,"choiceId":"accept"}}))).await;
            let accepted =
                wait_team(router, &url, |team| team["tasks"][0]["state"] == "complete").await;
            assert_eq!(
                accepted["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|item| item["id"] == decision)
                    .unwrap()["status"],
                "answered"
            );
            return;
        }
        let acceptance = json!({"requestId":"accept-with-proof","teamId":team_id,"revision":latest["revision"],"command":{
            "kind":"review_task","taskId":latest["tasks"][0]["id"],"entryId":latest["tasks"][0]["checkpoint"]["entryId"],"accepted":true
        }});
        let receipt = request(router, &commands, Some(acceptance.clone())).await;
        assert_eq!(
            request(router, &commands, Some(acceptance)).await,
            receipt,
            "acceptance retry must replay the same receipt"
        );
        let accepted =
            wait_team(router, &url, |team| team["tasks"][0]["state"] == "complete").await;
        assert_eq!(accepted["tasks"][0]["reviews"][0]["accepted"], true);
    }
}

async fn team_delivery_fixture(router: &Router, root: &std::path::Path) {
    let expire_edit = root.join("expired-edit-case").exists();
    let expire_review = root.join("expired-review-case").exists();
    let deny_review = root.join("denied-review-case").exists();
    let interrupt_review = root.join("interrupted-review-case").exists();
    let review_approval = expire_review || deny_review || interrupt_review;
    let folder = root.join("team-project");
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let url = format!("/api/v1/projects/{}/teams", project["id"].as_str().unwrap());
    let commands = format!("{url}/commands");
    let board = request(router, &url, None).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(200_000);
    }
    spec["managerModel"] = json!({"provider":"openai-codex","id":"fixture-chat"});
    spec["source"] = json!({"kind":"goal","text":"Build a hello world page"});
    // The manager proposes an unassigned task. Enable pickup by the idle build lane.
    spec["jobs"] = json!(["idle"]);
    let lanes = spec["lanes"].as_array_mut().unwrap();
    if review_approval {
        lanes.remove(0);
    }
    lanes.truncate(1);
    let lane = &mut spec["lanes"][0];
    lane["model"] = json!({"provider":"claude-code-cli","id":"fixture-chat"});
    lane["mode"] = json!(if expire_edit || review_approval {
        "ask_edits"
    } else {
        "allow_edits"
    });
    lane["environment"] = json!("project");
    let receipt=request(router,&commands,Some(json!({"requestId":"new","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}}))).await;
    let team = receipt["teamId"].as_str().unwrap();
    async fn wait_for(router: &Router, url: &str, predicate: impl Fn(&Value) -> bool) -> Value {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
        loop {
            let board = request(router, url, None).await;
            let team = &board["teams"][0];
            if predicate(team) {
                return team.clone();
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "Timed out waiting for team: {team}"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }
    // A team command carries the board revision it was read at. Runtime events (a session's usage receipt) can advance
    // the revision without changing what the command acts on, so, as the UI client does, a 409 re-reads the board and
    // resends against the latest revision, but only while the target is still the one that was shown.
    async fn send_current(
        router: &Router,
        url: &str,
        commands: &str,
        mut team: Value,
        command: Value,
        request_id: &str,
        still_current: impl Fn(&Value) -> bool,
    ) {
        for _ in 0..5 {
            let (status, body) = call(router, commands, Some(json!({"requestId":request_id,"teamId":team["id"],"revision":team["revision"],"command":command}))).await;
            if status.is_success() {
                return;
            }
            assert_eq!(status, StatusCode::CONFLICT, "{body}");
            team = request(router, url, None).await["teams"][0].clone();
            assert!(
                still_current(&team),
                "the command's target changed while it was resent: {team}"
            );
        }
        panic!("{request_id} was refused five times against the latest revision");
    }
    if root.join("planning-fail-case").exists() {
        let stopped = wait_for(router, &url, |t| {
            t["planningStopped"] == true && t["manager"]["status"] == "stopped"
        })
        .await;
        assert_eq!(stopped["manager"]["status"], "stopped");
        let failures = |t: &Value| {
            t["channel"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| {
                    row["from"] == "service"
                        && row["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("exited without proposing a plan"))
                })
                .count()
        };
        assert_eq!(failures(&stopped), 1);
        tokio::time::sleep(Duration::from_secs(3)).await;
        let again = request(router, &url, None).await["teams"][0].clone();
        assert_eq!(failures(&again), 1);
        if root.join("manager-retry-case").exists() {
            fs::write(root.join("manager-retry-requested"), "1").unwrap();
        }
        send_current(
            router,
            &url,
            &commands,
            again,
            json!({"kind":"retry_plan"}),
            "retry-plan",
            |t| t["planningStopped"] == true,
        )
        .await;
        if root.join("manager-retry-case").exists() {
            tokio::time::timeout(Duration::from_secs(45), async {
                while !root.join("manager-retry-cli-started").exists() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
            .await
            .expect("retry Pi did not start");
            let starting = request(router, &url, None).await["teams"][0].clone();
            assert_eq!(
                starting["manager"]["status"], "working",
                "manager status while the retried Pi process is running: {starting}"
            );
            fs::write(root.join("manager-retry-cli-release"), "1").unwrap();
            tokio::time::timeout(Duration::from_secs(45), async {
                while !root.join("manager-retry-started").exists() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            })
            .await
            .expect("retry plan did not start");
            let active = request(router, &url, None).await["teams"][0].clone();
            assert_eq!(
                active["manager"]["status"], "working",
                "manager status during a retried plan: {active}"
            );
            fs::write(root.join("manager-retry-release"), "1").unwrap();
            let planned = wait_for(router, &url, |team| {
                team["state"] == "awaiting_approval" && team["plan"]["entryId"].is_string()
            })
            .await;
            assert_ne!(planned["planningStopped"], true);
            return;
        }

        let next = request(router, &url, None).await["teams"][0].clone();
        assert_ne!(next["planningStopped"], true);
        assert_eq!(next["planGeneration"], 1);
        return;
    }
    if root.join("planning-chat-case").exists() {
        let mut sent = false;
        for _ in 0..20 {
            let board = request(router, &url, None).await;
            let current = &board["teams"][0];
            assert_eq!(
                current["state"], "planning",
                "chat must arrive while the plan is pending: {current}"
            );
            let (status,_) = call(router,&commands,Some(json!({"requestId":"early-chat","teamId":team,"revision":current["revision"],"command":{"kind":"message","to":"team","text":"Please keep me updated."}}))).await;
            if status.is_success() {
                sent = true;
                break;
            }
            assert_eq!(status, StatusCode::CONFLICT);
        }
        assert!(sent, "could not queue channel message during planning");
    }
    let plan = wait_for(router, &url, |t| t["state"] == "awaiting_approval").await;
    assert_eq!(
        plan["id"], team,
        "the board shows the team this test created"
    );
    if root.join("planning-chat-case").exists() {
        assert!(
            plan["channel"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["from"] == "human" && item["text"] == "Please keep me updated.")
        );
        assert!(plan["plan"]["entryId"].is_string());
        assert!(
            root.join("planning-chat-release").exists(),
            "the test did not queue both mails before Pi started"
        );
        let history = request(
            router,
            &format!(
                "/api/v1/projects/{}/sessions/{team}",
                project["id"].as_str().unwrap()
            ),
            None,
        )
        .await;
        let entries = history["entries"].as_array().unwrap();
        let planned = entries
            .iter()
            .position(|entry| entry["entry"] == plan["plan"]["entryId"])
            .expect("plan entry missing from Pi history");
        if let Some(chat) = entries.iter().position(|entry| {
            entry["delivery_key"]
                .as_str()
                .is_some_and(|key| key.starts_with("team-letter-"))
        }) {
            assert!(
                planned < chat,
                "the manager received channel chat before proposing the plan: {history}"
            );
        }
    }
    let live = wait_for(router, &url, |t| {
        t["channel"].as_array().unwrap().iter().any(|item| {
            item["streaming"] == true && item["text"] == "Sub" && item["from"] == t["manager"]["id"]
        })
    })
    .await;
    assert!(
        live["channel"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["streaming"] == true && item["entryId"].is_null())
    );
    fs::write(root.join("release-team-stream"), "go").unwrap();
    assert!(plan["lanes"][0]["session"].is_null());
    assert!(!folder.join("hello-world.html").exists());
    let task = plan["plan"]["proposedTasks"][0]["id"].as_str().unwrap();
    fs::write(root.join("approved-task"), task).unwrap();
    let plan_revision = plan["plan"]["revision"].clone();
    send_current(
        router,
        &url,
        &commands,
        plan.clone(),
        json!({"kind":"approve_plan","planRevision":plan_revision}),
        "approve",
        |latest| {
            latest["plan"]["revision"] == plan_revision && latest["state"] == "awaiting_approval"
        },
    )
    .await;
    if root.join("unreported-build-case").exists() {
        let unfinished = wait_for(router, &url, |t| t["tasks"][0]["checkpoint"].is_object()).await;
        let original = &unfinished["tasks"][0];
        assert_eq!(original["id"], task);
        assert_eq!(original["state"], "stopped");
        assert!(original["report"].is_null());
        assert_eq!(original["changes"]["files"], 1);
        let lane = &unfinished["lanes"][0]["id"];
        let session = unfinished["lanes"][0]["session"]["id"].as_str().unwrap();
        assert_eq!(
            fs::read_to_string(folder.join("hello-world.html")).unwrap(),
            PAGE
        );

        fs::write(root.join("unreported-build-retry"), "1").unwrap();
        send_current(
            router, &url, &commands, unfinished.clone(),
            json!({"kind":"retry_task","taskId":task,"checkpointEntryId":original["checkpoint"]["entryId"]}),
            "retry-unreported-build", |latest| latest["tasks"][0]["state"] == "stopped",
        ).await;
        let ready = wait_for(router, &url, |t| {
            t["tasks"][0]["state"] == "ready_for_review"
        })
        .await;
        assert_eq!(ready["tasks"][0]["id"], task);
        assert_eq!(ready["tasks"][0]["laneId"], *lane);
        assert_eq!(ready["lanes"][0]["session"]["id"], session);
        assert_eq!(ready["tasks"][0]["report"]["outcome"], "complete");
        let history = tiller_native_sessions::Registry::at(&root.join("tiller-state"))
            .entries(session)
            .unwrap();
        let writes = history
            .iter()
            .filter(|entry| {
                entry["message"]["toolName"] == "write"
                    && entry["message"]["details"]["verified"]["path"] == "hello-world.html"
            })
            .count();
        assert_eq!(writes, 1);
        assert_eq!(
            fs::read_to_string(folder.join("hello-world.html")).unwrap(),
            PAGE
        );
        return;
    }
    if expire_edit || review_approval {
        let approval_path = if review_approval {
            "review-verdict.md"
        } else {
            "elroy.html"
        };
        let running = wait_for(router, &url, |t| t["tasks"][0]["claim"].is_string()).await;
        let lane = running["lanes"][0]["id"].as_str().unwrap();
        let session = running["lanes"][0]["session"]["id"].as_str().unwrap();
        let route = format!(
            "/api/v1/projects/{}/sessions/{session}",
            project["id"].as_str().unwrap()
        );
        let wait_for_approval = |previous: Option<String>, timeout| {
            let route = route.clone();
            async move {
                let result = tokio::time::timeout(timeout, async {
                    loop {
                        let history = request(router, &route, None).await;
                        if let Some(item) =
                            history["approvals"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .find(|item| {
                                    item["path"] == approval_path
                                        && item["id"].as_str() != previous.as_deref()
                                })
                        {
                            break item.clone();
                        }
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                })
                .await;
                match result {
                    Ok(approval) => approval,
                    Err(_) => {
                        let history = tokio::time::timeout(
                            Duration::from_secs(5),
                            request(router, &route, None),
                        )
                        .await
                        .unwrap_or_default();
                        let approvals = history["approvals"].as_array();
                        panic!(
                            "Lane approval timed out; renewed={} owner_present={} state={} approvals={} matching_path={} unknown_admissions={} pending_settlements={}",
                            previous.is_some(),
                            history["owner"].is_object(),
                            history["state"],
                            approvals.map_or(0, Vec::len),
                            approvals.is_some_and(|items| items
                                .iter()
                                .any(|item| item["path"] == approval_path)),
                            history["mailRecovery"]["unknownAdmissions"],
                            history["mailRecovery"]["pendingSettlements"]
                        );
                    }
                }
            }
        };
        let original = wait_for_approval(None, Duration::from_secs(40)).await;
        if expire_edit || expire_review {
            let requested = original["requested_ms"]
                .as_u64()
                .expect("approval request time");
            let expires = original["expires_ms"]
                .as_u64()
                .expect("approval expiry time");
            assert_eq!(
                expires.checked_sub(requested),
                Some(600_000),
                "edit approval must allow ten minutes"
            );
        }
        if interrupt_review {
            let current = request(router, &route, None).await;
            let owner = &current["owner"];
            assert_eq!(owner["epoch"], original["epoch"]);
            let signal = |name: &str| {
                assert!(
                    Command::new("python3")
                        .args([
                            "-c",
                            r#"import os, signal, sys
from pathlib import Path
pid = int(sys.argv[1])
fd = os.pidfd_open(pid)
proc = Path('/proc') / str(pid)
assert (proc / 'cwd').resolve() == Path(sys.argv[2])
assert (proc / 'stat').read_text().rsplit(') ', 1)[1].split()[19] == sys.argv[3]
signal.pidfd_send_signal(fd, getattr(signal, sys.argv[4]))
"#,
                            &owner["pid"].as_u64().unwrap().to_string(),
                            folder.to_str().unwrap(),
                            owner["process_start"].as_str().unwrap(),
                            name,
                        ])
                        .status()
                        .unwrap()
                        .success()
                );
            };
            // Freeze the disposable writer so it cannot settle gracefully before Stop records its intent.
            signal("SIGSTOP");
            send_current(
                router,
                &url,
                &commands,
                running.clone(),
                json!({"kind":"stop_lane","laneId":lane}),
                "stop-review",
                |latest| latest["tasks"][0]["claim"] == running["tasks"][0]["claim"],
            )
            .await;
            signal("SIGKILL");
            let old_claim = running["tasks"][0]["claim"].as_str().unwrap();
            let old_key = format!("peer:{old_claim}");
            let unknown =
                wait_for(router, &url, |t| t["tasks"][0]["unknownClaim"] == old_claim).await;
            assert_eq!(unknown["tasks"][0]["state"], "blocked");
            let choice = tokio::time::timeout(Duration::from_secs(40), async {
                loop {
                    let history = request(router, &route, None).await;
                    if let Some(choice) = history["mailRecovery"]["unknownDeliveries"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|delivery| {
                            delivery["key"] == old_key && delivery["canDecide"] == true
                        })
                    {
                        break choice.clone();
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            })
            .await
            .expect("matching cleanup decision was not offered");
            let recovery = format!("{route}/mail/peer%3A{old_claim}/recovery");
            let stale = call(router, &recovery, Some(json!({"action":"continue_without_redelivery","nonce":"00000000-0000-4000-8000-000000000000"}))).await;
            assert_eq!(
                stale.0,
                StatusCode::CONFLICT,
                "a stale delivery identity must not authorize recovery"
            );
            let decision = request(
                router,
                &recovery,
                Some(json!({"action":"continue_without_redelivery","nonce":choice["nonce"]})),
            )
            .await;
            assert_eq!(decision["recorded"], true);
            let recovery_dir = root
                .join("tiller-state/native-v1")
                .join(session)
                .join("mail/recovery");
            let old_admission = fs::read_dir(&recovery_dir)
                .unwrap()
                .flatten()
                .find(|entry| {
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with("admission-")
                        && fs::read(entry.path())
                            .ok()
                            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                            .is_some_and(|saved| saved["key"] == old_key)
                })
                .expect("the original admission must be retained")
                .path();
            let stopped = wait_for(router, &url, |t| t["tasks"][0]["state"] == "stopped").await;
            assert_eq!(stopped["lanes"][0]["state"], "stopped");
            assert_eq!(stopped["tasks"][0]["id"], task);
            assert!(stopped["tasks"][0]["checkpoint"].is_null());
            assert_eq!(
                stopped["tasks"][0]["interruptedClaim"],
                running["tasks"][0]["claim"]
            );
            assert!(!folder.join(approval_path).exists());

            send_current(
                router, &url, &commands, stopped.clone(),
                json!({"kind":"retry_task","taskId":task,"interruptedClaim":stopped["tasks"][0]["interruptedClaim"]}),
                "retry-interrupted-review", |latest| latest["tasks"][0]["state"] == "stopped",
            ).await;
            let renewed = wait_for_approval(
                original["id"].as_str().map(str::to_owned),
                Duration::from_secs(40),
            )
            .await;
            let current = request(router, &url, None).await["teams"][0].clone();
            assert_eq!(current["tasks"][0]["id"], task);
            assert_eq!(current["tasks"][0]["laneId"], lane);
            assert_eq!(current["lanes"][0]["session"]["id"], session);
            assert_eq!(current["lanes"][0]["mode"], "ask_edits");
            assert_ne!(current["tasks"][0]["claim"], running["tasks"][0]["claim"]);
            assert_ne!(original["epoch"], renewed["epoch"]);
            assert!(
                old_admission.exists(),
                "the original admission must remain as evidence"
            );
            let new_key = format!("peer:{}", current["tasks"][0]["claim"].as_str().unwrap());
            let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
            let history = registry.entries(session).unwrap();
            let deliveries = history
                .iter()
                .filter(|entry| {
                    entry["customType"] == "tiller.delivery" && entry["details"]["key"] == new_key
                })
                .count();
            assert_eq!(
                deliveries, 1,
                "the replacement must be admitted exactly once"
            );
            let stale_edit = format!("{route}/edits/{}", original["id"].as_str().unwrap());
            for epoch in [&original["epoch"], &renewed["epoch"]] {
                assert_eq!(
                    call(
                        router,
                        &stale_edit,
                        Some(json!({"approved":true,"epoch":epoch}))
                    )
                    .await
                    .0,
                    StatusCode::CONFLICT,
                );
            }
            assert!(!folder.join(approval_path).exists());
            let renewed_edit = format!("{route}/edits/{}", renewed["id"].as_str().unwrap());
            request(
                router,
                &renewed_edit,
                Some(json!({"approved":true,"epoch":renewed["epoch"]})),
            )
            .await;
            let settled = wait_for(router, &url, |t| {
                t["tasks"][0]["state"] == "ready_for_review"
            })
            .await;
            assert_eq!(settled["tasks"][0]["report"]["outcome"], "complete");
            assert_eq!(
                fs::read_to_string(folder.join(approval_path)).unwrap(),
                "# PASS\nVerified the fixture.\n"
            );
            return;
        }
        if deny_review {
            let decision = format!("{route}/edits/{}", original["id"].as_str().unwrap());
            request(
                router,
                &decision,
                Some(json!({"approved":false,"epoch":original["epoch"]})),
            )
            .await;
            let settled = wait_for(router, &url, |t| t["tasks"][0]["claim"].is_null()).await;
            assert_eq!(settled["lanes"][0]["name"], "Review");
            assert_eq!(settled["tasks"][0]["report"]["outcome"], "complete");
            assert_eq!(settled["tasks"][0]["state"], "stopped");
            assert!(settled["tasks"][0]["editApproval"].is_null());
            assert!(!folder.join(approval_path).exists());
            return;
        }
        if expire_review {
            let renewed = wait_for_approval(
                original["id"].as_str().map(str::to_owned),
                Duration::from_secs(165),
            )
            .await;
            let current = request(router, &url, None).await["teams"][0].clone();
            assert_eq!(current["lanes"][0]["name"], "Review");
            assert_eq!(current["tasks"][0]["claim"], running["tasks"][0]["claim"]);
            assert!(!folder.join(approval_path).exists());
            let renewed_edit = format!("{route}/edits/{}", renewed["id"].as_str().unwrap());
            request(
                router,
                &renewed_edit,
                Some(json!({"approved":true,"epoch":renewed["epoch"]})),
            )
            .await;
            let settled = wait_for(router, &url, |t| t["tasks"][0]["claim"].is_null()).await;
            assert_eq!(
                fs::read_to_string(folder.join(approval_path)).unwrap(),
                "# PASS\nVerified the fixture.\n"
            );
            assert_eq!(settled["tasks"][0]["report"]["outcome"], "complete");
            let history = fs::read_dir(root.join("tiller-state/native-v1").join(session))
                .unwrap()
                .map(Result::unwrap)
                .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
                .map(|entry| fs::read_to_string(entry.path()).unwrap())
                .collect::<Vec<_>>()
                .join("\n");
            let entries: Vec<Value> = history
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            let expired = entries
                .iter()
                .position(|entry| {
                    entry["customType"] == "tiller.permission-denied"
                        && entry["data"]["reason"] == "expired"
                        && entry["data"]["decision"] == original["id"]
                })
                .expect("the original expiry must remain in Pi history");
            let verified = entries
                .iter()
                .position(|entry| entry["message"]["details"]["verified"]["path"] == approval_path)
                .expect("the renewed edit must be verified in Pi history");
            assert!(expired < verified);
            assert_eq!(
                settled["tasks"][0]["state"], "ready_for_review",
                "a verified Review completion must survive a superseded expired approval"
            );
            return;
        }
        let stopped = tokio::time::timeout(Duration::from_secs(155), async {
            loop {
                let current = request(router, &url, None).await["teams"][0].clone();
                if matches!(
                    current["tasks"][0]["state"].as_str(),
                    Some("stopped" | "blocked")
                ) {
                    break current;
                }
                tokio::time::sleep(Duration::from_millis(450)).await;
            }
        })
        .await
        .expect("The unanswered edit request did not expire and settle");
        assert!(!folder.join("elroy.html").exists());
        assert_eq!(stopped["tasks"][0]["id"], task);
        assert_eq!(stopped["tasks"][0]["laneId"], lane);
        assert_eq!(stopped["tasks"][0]["state"], "blocked");
        assert_eq!(
            stopped["tasks"][0]["editApproval"],
            json!({"reason":"expired","path":"elroy.html"})
        );
        let old_edit = format!("{route}/edits/{}", original["id"].as_str().unwrap());
        assert_eq!(
            call(
                router,
                &old_edit,
                Some(json!({"approved":true,"epoch":original["epoch"]}))
            )
            .await
            .0,
            StatusCode::CONFLICT
        );
        let retry = json!({
            "requestId":"retry-expired-edit","teamId":team,"revision":stopped["revision"],
            "command":{"kind":"retry_task","taskId":task,"checkpointEntryId":stopped["tasks"][0]["checkpoint"]["entryId"]}
        });
        let ((status, body), (replayed_status, replayed)) = tokio::join!(
            call(router, &commands, Some(retry.clone())),
            call(router, &commands, Some(retry.clone()))
        );
        assert!(
            status.is_success(),
            "The operator could not retry the same Build task: {status} {body}"
        );
        assert!(replayed_status.is_success());
        assert_eq!(
            replayed, body,
            "simultaneous requests must replay the same receipt"
        );
        let mut distinct = retry;
        distinct["requestId"] = json!("another-click-same-checkpoint");
        distinct["revision"] = request(router, &url, None).await["teams"][0]["revision"].clone();
        assert_eq!(
            call(router, &commands, Some(distinct)).await.0,
            StatusCode::CONFLICT
        );
        let renewed = wait_for_approval(
            original["id"].as_str().map(str::to_owned),
            Duration::from_secs(40),
        )
        .await;
        let current = request(router, &url, None).await["teams"][0].clone();
        assert_eq!(current["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(current["tasks"][0]["id"], task);
        assert_eq!(current["tasks"][0]["laneId"], lane);
        assert_eq!(current["lanes"][0]["session"]["id"], session);
        assert!(current["tasks"][0]["claim"].is_string());
        assert_ne!(current["tasks"][0]["claim"], running["tasks"][0]["claim"]);
        assert_eq!(current["lanes"][0]["mode"], "ask_edits");
        assert!(!folder.join("elroy.html").exists());
        let renewed_edit = format!("{route}/edits/{}", renewed["id"].as_str().unwrap());
        let answer = json!({"approved":true,"epoch":renewed["epoch"]});
        request(router, &renewed_edit, Some(answer.clone())).await;
        let ready = wait_for(router, &url, |t| {
            t["tasks"][0]["state"] == "ready_for_review"
        })
        .await;
        assert!(
            !call(router, &renewed_edit, Some(answer))
                .await
                .0
                .is_success()
        );
        assert_eq!(fs::read_to_string(folder.join("elroy.html")).unwrap(), PAGE);
        assert_eq!(ready["tasks"][0]["changes"]["files"], 1);
        assert!(ready["tasks"][0]["editApproval"].is_null());
        let session_directory = root.join("tiller-state/native-v1").join(session);
        let verified_writes = fs::read_dir(session_directory)
            .unwrap()
            .map(Result::unwrap)
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
            .flat_map(|entry| {
                fs::read_to_string(entry.path())
                    .unwrap()
                    .lines()
                    .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                    .collect::<Vec<_>>()
            })
            .filter(|entry| {
                let message = &entry["message"];
                message["role"] == "toolResult"
                    && message["toolName"] == "write"
                    && message["isError"] != true
                    && message["details"]["verified"]["path"] == "elroy.html"
            })
            .count();
        assert_eq!(
            verified_writes, 1,
            "replaying the request must never write the file again"
        );
        return;
    }
    let ready = wait_for(router, &url, |t| {
        t["tasks"][0]["state"] == "ready_for_review"
    })
    .await;
    assert_eq!(
        fs::read_to_string(folder.join("hello-world.html")).unwrap(),
        PAGE
    );
    assert_eq!(ready["tasks"][0]["changes"]["files"], 1);
    assert_eq!(
        ready["tasks"][0]["checkpoint"]["sessionId"],
        ready["lanes"][0]["session"]["id"]
    );
    assert_eq!(
        ready["tasks"][0]["checkpoint"]["model"]["provider"],
        "claude-code-cli"
    );
    // An operator cannot accept the page until a committed checkpoint and proof exist.
    let entry = ready["tasks"][0]["checkpoint"]["entryId"].clone();
    let (status, _) = call(
        router,
        &commands,
        Some(
            json!({"requestId":"review","teamId":team,"revision":ready["revision"],"command":
        {"kind":"review_task","taskId":task,"entryId":entry,"accepted":true}}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let finished = ready;
    let manager = finished["manager"]["id"].as_str().unwrap();
    let lane = finished["lanes"][0]["session"]["id"].as_str().unwrap();
    for session in [manager, lane] {
        assert!(
            finished["channel"]
                .as_array()
                .unwrap()
                .iter()
                .any(|item| item["from"] == session
                    && item["text"] == "Submitted."
                    && item["entryId"].is_string()),
            "the actual Pi reply from {session} must appear in the team channel: {}",
            finished["channel"]
        );
    }
}

struct DelayedTeamReply {
    stage: u8,
    release: std::path::PathBuf,
    timer: std::pin::Pin<Box<tokio::time::Sleep>>,
}

impl hyper::body::Body for DelayedTeamReply {
    type Data = axum::body::Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> {
        use std::{future::Future, task::Poll};
        let chunk = |text, reason| {
            json!({"id":"fixture","object":"chat.completion.chunk","created":1,
            "model":"fixture-chat","choices":[{"index":0,"delta":{"content":text},"finish_reason":reason}]})
        };
        if self.stage == 0 {
            self.stage = 1;
            return Poll::Ready(Some(Ok(hyper::body::Frame::data(
                format!("data: {}\n\n", chunk("Sub", Value::Null)).into(),
            ))));
        }
        if self.stage == 1 && self.release.exists() {
            self.stage = 2;
            let done = json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
                "choices":[{"index":0,"delta":{},"finish_reason":"stop"}]});
            return Poll::Ready(Some(Ok(hyper::body::Frame::data(
                format!(
                    "data: {}\n\ndata: {done}\n\ndata: [DONE]\n\n",
                    chunk("mitted.", Value::Null)
                )
                .into(),
            ))));
        }
        if self.stage == 2 {
            return Poll::Ready(None);
        }
        if self.timer.as_mut().poll(cx).is_ready() {
            self.timer
                .as_mut()
                .reset(tokio::time::Instant::now() + Duration::from_millis(25));
            cx.waker().wake_by_ref();
        }
        Poll::Pending
    }
}

fn delayed_team_reply(release: std::path::PathBuf) -> axum::response::Response {
    axum::http::Response::builder()
        .header("content-type", "text/event-stream")
        .body(Body::new(DelayedTeamReply {
            stage: 0,
            release,
            timer: Box::pin(tokio::time::sleep(Duration::from_millis(25))),
        }))
        .unwrap()
}

fn assignment_fixture_response(
    messages: &[Value],
) -> (Option<(&'static str, Value)>, &'static str) {
    let start = messages
        .iter()
        .rposition(|message| {
            message["role"] == "user" && message["content"].to_string().contains("WF_")
        })
        .expect("fixture turn marker");
    let input = messages[start]["content"].to_string();
    let tools = messages[start + 1..]
        .iter()
        .filter(|message| message["role"] == "tool")
        .collect::<Vec<_>>();
    let action = |name, args| (Some((name, args)), "");
    let answer = |text| (None, text);
    if input.contains("WF_REVIEWER_READY") {
        return answer("Reviewer available.");
    }
    if input.contains("WF_BOOT") {
        return answer("WF_REVIEWER_READY");
    }
    if input.contains("WF_MANAGER") {
        return match tools.as_slice() {
            [] => action("list_agents", json!({})),
            [roster] => {
                assert!(roster["content"].to_string().contains("Existing worker"));
                assert!(roster["content"].to_string().contains("Existing reviewer"));
                action(
                    "assign_session",
                    json!({"to":"Existing worker","sandbox_checks":true,
                    "message":"WF_WORK Build the base feature with its required heading and check it."}),
                )
            }
            [_, _] => action(
                "bash",
                json!({"command":"until grep -qx go boundary.txt; do sleep 0.1; done; printf WF_MANAGER_BOUNDARY"}),
            ),
            _ => answer("Assigned the existing worker."),
        };
    }
    if input.contains("WF_REVIEW") && input.contains("Independent review requested") {
        return match tools.as_slice() {
            [] => action("read", json!({"path":"feature.txt"})),
            [file] if file["content"].to_string().contains("required-heading") => {
                answer("WF_APPROVED The required heading is present in the corrected file.")
            }
            [_] => answer("WF_REJECTED The required heading is missing from the actual file."),
            _ => panic!("Reviewer requested unexpected tools"),
        };
    }
    if input.contains("WF_WORK ") || input.contains("WF_REPAIR ") {
        let repair = input.contains("WF_REPAIR ");
        return match tools.len() {
            0 => {
                let content = if repair {
                    "base\nrequired-heading\n"
                } else {
                    "base\n"
                };
                action("write", json!({"path":"feature.txt","content":content}))
            }
            1 => {
                let command = if repair {
                    "sh check.sh && grep -qx required-heading feature.txt"
                } else {
                    "sh check.sh"
                };
                action("bash", json!({"command":command}))
            }
            _ => {
                assert!(
                    tools[1]["content"].to_string().contains("BASIC_PASS"),
                    "{tools:?}"
                );
                if repair {
                    answer("WF_WORKER_RESULT The corrected local check passed.")
                } else {
                    answer("WF_WORKER_RESULT The initial local check passed.")
                }
            }
        };
    }
    if input.contains("WF_WORKER_RESULT") {
        return match (input.contains("initial local check"), tools.len()) {
            (true, 0) => action(
                "bash",
                json!({"command":"grep -qx base feature.txt && printf WF_SCOPE_PRESERVED"}),
            ),
            (true, 1) | (false, 0) => action(
                "review_assignment",
                json!({"to":"Existing reviewer",
                "message":"WF_REVIEW Independently check whether feature.txt contains the required heading."}),
            ),
            _ => answer("Waiting for independent review."),
        };
    }
    if input.contains("WF_REJECTED") && tools.is_empty() {
        return action(
            "return_assignment",
            json!({
                "message":"WF_REPAIR Add the required heading, then run both the existing check and the heading check."
            }),
        );
    }
    if input.contains("WF_APPROVED") {
        return answer("The existing reviewer approved the corrected feature.");
    }
    answer("Waiting for the next result.")
}

async fn assignment_fixture(
    router: &Router,
    root: &std::path::Path,
    entered: &tokio::sync::Notify,
    release: &tokio::sync::Notify,
) {
    let folder = root.join("assigned-project");
    fs::create_dir(&folder).unwrap();
    fs::write(
        folder.join("check.sh"),
        "grep -qx base feature.txt && printf BASIC_PASS",
    )
    .unwrap();
    fs::write(folder.join("boundary.txt"), "wait\n").unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let manager = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let manager = manager["id"].as_str().unwrap();
    let worker = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"Claude"})),
    )
    .await;
    let worker = worker["id"].as_str().unwrap();
    for (id, role) in [(manager, "Manager"), (worker, "Lane")] {
        request(
            router,
            &format!("/api/chats/{id}"),
            Some(json!({"action":"role","role":role})),
        )
        .await;
    }
    request(
        router,
        &format!("/api/chats/{worker}"),
        Some(json!({"action":"rename","title":"Existing worker"})),
    )
    .await;
    let reviewer = request(
        router,
        &format!("/api/chats/{manager}/agents"),
        Some(json!({
            "name":"Existing reviewer","kind":"reviewer","brief":"WF_BOOT","model":"GPT"
        })),
    )
    .await;
    let reviewer = reviewer["chat_id"].as_str().unwrap();
    let session = |id: &str| format!("/api/v1/projects/{project}/sessions/{id}");
    let has_assistant = |history: &Value, text: &str| {
        history["entries"].as_array().unwrap().iter().any(|row| {
            row["role"] == "assistant" && row["text"].as_str().is_some_and(|s| s.contains(text))
        })
    };
    if tokio::time::timeout(Duration::from_secs(90), entered.notified())
        .await
        .is_err()
    {
        let manager = request(router, &session(manager), None).await;
        let reviewer = request(router, &session(reviewer), None).await;
        panic!("Reviewer setup did not reach the Manager: {manager}; {reviewer}");
    }
    let (status, response) = call(router, &format!("/api/chats/{manager}/messages"), Some(json!({
        "text":"Input sent during an addressed delivery", "chat_model":"GPT","run_model":"GPT","mode":"Build",
        "delivery":"direct","auto":true,"manual":false
    }))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        response["error"]
            .as_str()
            .unwrap()
            .contains("This chat is receiving a message"),
        "{response}"
    );
    release.notify_one();
    tokio::time::timeout(Duration::from_secs(25), async {
        loop {
            let history = request(router, &session(manager), None).await;
            if has_assistant(&history, "Reviewer available.") && history["owner"].is_null() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("reviewer setup did not settle");
    request(router, &format!("/api/chats/{manager}/messages"), Some(json!({
        "text":"WF_MANAGER Assign the existing worker, have the existing reviewer inspect the result, and correct any defect.",
        "chat_model":"GPT","run_model":"GPT","mode":"Build","delivery":"direct","auto":true,"manual":false
    }))).await;
    let mut approved = std::collections::BTreeSet::new();
    let mut last = Value::Null;
    let shutdown_ready = root.join("worker-shutdown-ready");
    let shutdown_go = root.join("worker-shutdown-go");
    let mail = tiller_native_sessions::Registry::at(&root.join("tiller-state"))
        .directory(manager)
        .unwrap()
        .join("mail");
    let mut manager_at_boundary = false;
    let mut result_arrived = false;
    let loop_result = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let manager_history = request(router, &session(manager), None).await;
            manager_at_boundary |= manager_history["owner"]["active_tools"]
                .as_array()
                .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "bash"));
            let worker_history = request(router, &session(worker), None).await;
            for edit in worker_history["approvals"].as_array().unwrap() {
                let id = edit["id"].as_str().unwrap();
                if manager_at_boundary && approved.insert(id.to_owned()) {
                    assert_eq!(edit["path"], "feature.txt");
                    request(
                        router,
                        &format!("{}/edits/{id}", session(worker)),
                        Some(json!({
                            "approved":true,"epoch":edit["epoch"]
                        })),
                    )
                    .await;
                }
            }
            if !result_arrived
                && fs::read_dir(&mail).unwrap().flatten().any(|entry| {
                    entry.file_name().to_string_lossy().starts_with("result:")
                        && entry.path().extension().is_some_and(|ext| ext == "json")
                })
            {
                assert!(
                    manager_history["owner"]["active_tools"]
                        .as_array()
                        .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "bash")),
                    "{manager_history}"
                );
                result_arrived = true;
                fs::write(folder.join("boundary.txt"), "go\n").unwrap();
            }
            if has_assistant(&manager_history, "Assigned the existing worker.") && result_arrived {
                panic!("The worker result waited for the Manager to settle: {manager_history}");
            }
            if shutdown_ready.exists()
                && !shutdown_go.exists()
                && manager_history["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["tool"] == "return_assignment" && entry["error"] == false)
            {
                fs::write(&shutdown_go, "release former writer").unwrap();
            }
            if has_assistant(
                &manager_history,
                "The existing reviewer approved the corrected feature.",
            ) {
                break;
            }
            last = json!({"manager":manager_history,"worker":worker_history});
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    assert!(
        loop_result.is_ok(),
        "correction loop did not finish: {last}"
    );
    assert!(manager_at_boundary && result_arrived);
    let manager_history = request(router, &session(manager), None).await;
    assert!(
        manager_history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["tool"] == "bash"
                && row["error"] == false
                && row["text"]
                    .as_str()
                    .is_some_and(|text| text.contains("WF_SCOPE_PRESERVED"))),
        "{manager_history}"
    );
    assert!(
        shutdown_go.exists(),
        "the correction did not exercise a closing owner"
    );
    let reviewer_history = request(router, &session(reviewer), None).await;
    assert!(has_assistant(&reviewer_history, "WF_REJECTED"));
    assert!(has_assistant(&reviewer_history, "WF_APPROVED"));
    assert_eq!(approved.len(), 2);
    assert_eq!(
        fs::read_to_string(folder.join("feature.txt")).unwrap(),
        "base\nrequired-heading\n"
    );
    let workbench = request(router, "/api/state", None).await;
    assert!(workbench["runs"].as_array().unwrap().is_empty());
}

async fn wait_run(router: &Router, id: &str, status: &str) -> Value {
    for _ in 0..150 {
        let data = request(router, "/api/state", None).await;
        let run = data["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|run| run["id"] == id)
            .unwrap();
        if run["status"] == status {
            return run.clone();
        }
        assert_ne!(run["status"], "Blocked", "{:?}", run["events"]);
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("Run did not reach {status}");
}

async fn wait_task(router: &Router, chat: &str, goal: &str) -> Value {
    for _ in 0..150 {
        let state = request(router, "/api/state", None).await;
        if let Some(run) = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|run| run["chat_id"] == chat && run["goal"] == goal)
        {
            return wait_run(router, run["id"].as_str().unwrap(), "Ready to apply").await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("The chat workflow did not queue {goal}");
}

#[tokio::test]
async fn direct_pi_build_edits_plain_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("plain");
    fs::create_dir(&project).unwrap();
    fs::write(project.join("existing.txt"), "before").unwrap();
    let pi = tmp.path().join("pi.sh");
    fs::write(&pi, r#"#!/bin/sh
set -eu
case "$1" in */connect.mjs) echo '{"connected":true}'; exit 0 ;; esac
if [ "${2:-}" = --mode ] && [ "${3:-}" = rpc ] && [ -z "${TILLER_TOOL_ACCESS:-}" ]; then
    IFS= read -r request
    case "$request" in *get_available_models*) ;; *) exit 3 ;; esac
    printf '%s\n' '{"type":"response","id":"1","command":"get_available_models","success":true,"data":{"models":[{"provider":"openai-codex","id":"test-router-model","contextWindow":200000},{"provider":"claude-code-cli","id":"test-claude-model","contextWindow":200000}]}}'
    exit 0
fi
test "$TILLER_TOOL_ACCESS" = project
shift
tools=
while [ "$1" != -- ]; do
    if [ "$1" = --tools ]; then tools="$2"; fi
    shift
done
case ",$tools," in *,edit,*) ;; *) exit 1 ;; esac
case ",$tools," in *,write,*) ;; *) exit 1 ;; esac
case "$2" in *'use your file tools'*) ;; *) exit 1 ;; esac
case "$2" in
    *'No edit fixture'*)
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"No file tool was used."}]}]}' '{"type":"agent_settled","aborted":false}'
        exit 0 ;;
esac
test ! -e .git
test "$(cat existing.txt)" = before
printf '%s\n' '{"type":"tool_execution_start","toolCallId":"a","toolName":"edit","args":{"path":"existing.txt"}}'
printf 'after' > existing.txt
printf '%s\n' '{"type":"tool_execution_end","toolCallId":"a","toolName":"edit","isError":false}'
printf '%s\n' '{"type":"tool_execution_start","toolCallId":"b","toolName":"write","args":{"path":"index.html"}}'
printf 'created' > index.html
printf '%s\n' '{"type":"tool_execution_end","toolCallId":"b","toolName":"write","isError":false}'
printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Edited existing.txt and created index.html."}]}]}' '{"type":"agent_settled","aborted":false}'
"#).unwrap();
    fs::set_permissions(&pi, fs::Permissions::from_mode(0o700)).unwrap();
    let router = Runner::open_with_pi(
        &tmp.path().join("state"),
        ORIGIN.into(),
        Some(PiRuntime {
            node: pi.clone(),
            cli: pi.clone(),
            sdk: pi.clone(),
            claude_bridge: pi,
        }),
    )
    .unwrap()
    .router();
    let registered = request(&router, "/api/projects", Some(json!({"path": project}))).await;
    let route = format!("/api/projects/{}/runs", registered["id"].as_str().unwrap());
    let input = json!({"model": "GPT", "task": "Edit existing.txt and create index.html", "delivery": "direct"});
    let preview = request(&router, &format!("{route}/preview"), Some(input.clone())).await;
    assert!(preview["base_revision"].is_null());
    let mut approved = input;
    approved["preview_version"] = preview["version"].clone();
    let queued = request(&router, &route, Some(approved)).await;
    let run = wait_run(&router, queued["runId"].as_str().unwrap(), "Completed").await;
    assert!(run["patch"].as_str().unwrap_or("").is_empty());
    assert_eq!(
        fs::read_to_string(project.join("existing.txt")).unwrap(),
        "after"
    );
    assert_eq!(
        fs::read_to_string(project.join("index.html")).unwrap(),
        "created"
    );
    assert!(!project.join(".git").exists());
    let id = queued["runId"].as_str().unwrap();
    let conversation = request(&router, &format!("{route}/{id}/conversation"), None).await;
    assert_eq!(conversation["runId"], id);
    assert_eq!(
        conversation["directEditPaths"],
        json!(["existing.txt", "index.html"])
    );
    assert_eq!(conversation["patch"], "");
    let handoff = request(&router, &format!("/api/runs/{id}/handoff"), None).await;
    assert_eq!(handoff["output_count"], 2);
    assert_eq!(handoff["outputs"][0]["path"], "existing.txt");
    assert_eq!(handoff["outputs"][1]["path"], "index.html");
    let no_edit = request(
        &router,
        &route,
        Some(json!({"model":"GPT", "task":"No edit fixture", "delivery":"direct"})),
    )
    .await;
    // A turn that tries no edit is an answer, not a failure.
    let answered = wait_run(&router, no_edit["runId"].as_str().unwrap(), "Completed").await;
    assert!(
        answered["patch"].as_str().unwrap_or("").is_empty(),
        "{answered}"
    );
    assert!(
        answered.to_string().contains("No file tool was used."),
        "{answered}"
    );
}

#[tokio::test]
async fn hello_world_review_and_auto_use_the_open_project() {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().join("project");
    let state = folder.path().join("state");
    fs::create_dir(&project).unwrap();
    for args in [
        &["init", "-q"][..],
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/example/fixture.git",
        ][..],
        &[
            "-c",
            "user.name=Tiller",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "fixture",
        ][..],
    ] {
        assert!(
            Command::new("git")
                .args(args)
                .current_dir(&project)
                .status()
                .unwrap()
                .success()
        );
    }
    fs::write(
        project.join("AGENTS.md"),
        "Instructions added to the working project.",
    )
    .unwrap();
    fs::write(project.join("local.txt"), "Unrelated uncommitted work.").unwrap();
    let pi = folder.path().join("pi.sh");
    let script = r#"#!/bin/sh
set -eu
case "$1" in */connect.mjs) echo '{"connected":true}'; exit 0 ;; esac
if [ "${2:-}" = --mode ] && [ "${3:-}" = rpc ] && [ -z "${TILLER_TOOL_ACCESS:-}" ]; then
    IFS= read -r request
    case "$request" in *get_available_models*) ;; *) exit 3 ;; esac
    printf '%s\n' '{"type":"response","id":"1","command":"get_available_models","success":true,"data":{"models":[{"provider":"openai-codex","id":"test-router-model","contextWindow":200000},{"provider":"claude-code-cli","id":"test-claude-model","contextWindow":200000}]}}'
    exit 0
fi
shift
for arg in "$@"; do
    if [ "$arg" = --list-models ]; then
        echo 'openai-codex test-router-model'
        exit 0
    fi
done
selected=
no_session=no
while [ "$1" != -- ]; do
    if [ "$1" = --extension ]; then case "$2" in */chat-workflow.mjs) workflow="$2";; esac; fi
    if [ "$1" = --session-id ]; then current_session="$2"; fi
    if [ "$1" = --model ]; then selected="$2"; fi
    if [ "$1" = --no-session ]; then no_session=yes; fi
    if [ "$1" = --tools ]; then
        case ",$2," in *,write,*|*,edit,*|*,bash,*) exit 1 ;; esac
    fi
    shift
done
tool_start() {
    node --input-type=module -e '
      import {createConnection} from "node:net";
      const socket = createConnection(process.env.TILLER_CHAT_WORKFLOW);
      socket.setEncoding("utf8");
      const goal=process.argv[1];
      let reply="";
      socket.on("connect",()=>socket.write(JSON.stringify({operation:"start_task",goal})+"\n"));
      socket.on("data",chunk=>reply+=chunk);
      socket.on("end",()=>{
        const outcome=JSON.parse(reply);
        if(!["queued","project_required"].includes(outcome.status)) throw Error(reply);
        console.log(JSON.stringify({type:"agent_end",messages:[{role:"assistant",stopReason:"stop",content:[{text:outcome.status}]}]}));
      });
    ' "$1"
}
case "$2" in
    *'Prepare a short checklist'*'Independent receipt fixture'*)
        test "$current_session" != "$(cat "$0.builder")"
        echo "$current_session" > "$0.reviewer"
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Check the page title and heading."}]}]}'
        ;;
    'Review the changes for this task using the acceptance criteria'*)
        test "$current_session" = "$(cat "$0.reviewer")"
        case "$2" in *'independent.html'*) ;; *) exit 20;; esac
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"PASS\nBoth requirements were met."}]}]}'
        ;;
    *'for this task: Independent receipt fixture'*)
        echo "$current_session" > "$0.builder"
        printf '%s\n' 'INDEPENDENT_EVENT'
        ;;
    *'<cross-session-message>'*'Which file should I create for the consultation fixture?'*)
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"consulted.html"}]}]}'
        ;;
    *'for this task: Ask the peer which page to build'*)
        test "$TILLER_RUN_CONSULTATION" = 1
        node --input-type=module -e '
          import assert from "node:assert/strict";
          import {pathToFileURL} from "node:url";
          const tools=new Map();
          (await import(pathToFileURL(process.argv[1]))).default({registerTool:tool=>tools.set(tool.name,tool),on:()=>{}});
          assert.equal(tools.has("tiller_start_task"),false);
          const call=async(name,args)=>JSON.parse((await tools.get(name).execute("test",args)).content[0].text);
          const {chats}=await call("tiller_list_chats",{});
          assert.equal(chats.length,1);
          assert.equal(chats[0].role,"Lane");
          assert.ok(chats[0].created_at_ms>0);
          const answer=await call("tiller_ask_chat",{chat_id:chats[0].id,question:"Which file should I create for the consultation fixture?"});
          assert.equal(answer.reply,"consulted.html");
        ' "$workflow"
        printf '%s\n' 'CONSULT_EVENT'
        ;;
    'Please assign our lane fixture'*)
        test "$TILLER_CAN_ASSIGN_LANE" = 1
        node --input-type=module -e '
          import assert from "node:assert/strict";
          import {pathToFileURL} from "node:url";
          const tools=new Map();
          (await import(pathToFileURL(process.argv[1]))).default({registerTool:tool=>tools.set(tool.name,tool),on:()=>{}});
          const call=async(name,args)=>JSON.parse((await tools.get(name).execute("test",args)).content[0].text);
          const {chats}=await call("tiller_list_chats",{query:"Lane"});
          const result=await call("tiller_start_task",{goal:"Build a lane-fixture.html page",lane_id:chats[0].id});
          assert.equal(result.lane_id,chats[0].id);assert.equal(result.provider,"GPT");
        ' "$workflow"
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The lane has the task."}]}]}'
        ;;
    *'for this task: Build a lane-fixture.html page'*) printf '%s\n' 'LANE_EVENT' ;;
    'Hold busy peer fixture'*)
        for trial in $(seq 1 60); do
            test ! -e "$0.release" || break
            sleep 0.1
        done
        test -e "$0.release"
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The original turn finished."}]}]}'
        ;;
    *'<cross-session-message>'*'Queued first question'*)
        printf 'first\n' >> "$0.delivered"
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"First queued answer."}]}]}'
        ;;
    *'<cross-session-message>'*'Queued second question'*)
        printf 'second\n' >> "$0.delivered"
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Second queued answer."}]}]}'
        ;;
    'Start the background fixture check'*)
        node --input-type=module -e '
          import {pathToFileURL} from "node:url";
          const tools=new Map();
          (await import(pathToFileURL(process.argv[1]))).default({registerTool:t=>tools.set(t.name,t),on:()=>{}});
          const result=JSON.parse((await tools.get("tiller_background_check").execute("test",{})).content[0].text);
          if(result.status!=="accepted"||result.phase!=="awaiting_first_output") throw Error(JSON.stringify(result));
        ' "$workflow"
        sleep 1
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The check is running."}]}]}'
        ;;
    'Background task '*)
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"I received the background check result."}]}]}'
        ;;
    'Scheduled fixture question'*)
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"Scheduled fixture answer"}]}]}'
        ;;
    'Did you route the long request?'*)
        case "$2" in *'Earlier messages in this chat.'*'ROUTER-LONG-REQUEST'*) ;; *) exit 9 ;; esac
        printf '%s\n' '{"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":"The dedicated routing turn was preserved."}]}]}'
        ;;
    'Decide what the latest user message requests:'*'ROUTER-LONG-REQUEST'*'ROUTER-END-OF-REQUEST'*)
        test "$selected" = test-router-model
        test "$no_session" = yes
        test "${TILLER_SYSTEM_PROMPT:-}" = 'Use my dedicated routing prompt.'
        test "${TILLER_CHAT_CAN_ASK:-}" != 1
        tool_start 'Build dedicated-router.html'
        ;;
    *'for this task: Build dedicated-router.html'*) printf '%s\n' 'DEDICATED_EVENT' ;;
    'build me a simple portfolio page'*) if [ -n "${TILLER_CHAT_WORKFLOW:-}" ]; then
        tool_start 'build me a simple portfolio page'
    else
        test "$(pwd)" = 'PROJECT_PATH'; printf '%s\n' 'PORTFOLIO_EVENT'
    fi ;;
    *'for this task: build me a simple portfolio page'*) test "$(pwd)" = 'PROJECT_PATH'; printf '%s\n' 'PORTFOLIO_EVENT' ;;
    yes*) tool_start 'Build a page called confirmed-portfolio.html' ;;
    *confirmed-portfolio.html*'Return the complete proposed change'*) test "$(pwd)" = 'PROJECT_PATH'; printf '%s\n' 'CONFIRMED_EVENT' ;;
    *confirmed-portfolio.html*) printf '%s\n' 'CONFIRMATION_EVENT' ;;
    *'Validation problem:'*'repair-missing.html: No such file or directory'*)
        test "$(pwd)" = 'PROJECT_PATH'
        test ! -e repair-missing.html
        printf '%s\n' 'REPAIRED_EVENT'
        ;;
    *'for this task: Build a repair-missing.html page'*) printf '%s\n' 'MISSING_FILE_EVENT' ;;
    *'unrepairable-missing.html'*) printf '%s\n' 'STILL_INVALID_EVENT' ;;
    *'for this task: Build a truncated-output.html page'*) printf '%s\n' 'TRUNCATED_EVENT' ;;
    *automatic-hello-world.html*) printf '%s\n' 'AUTO_EVENT' ;;
    *) printf '%s\n' 'REVIEW_EVENT' ;;
esac
printf '%s\n' '{"type":"agent_settled","aborted":false}'
"#;
    let event = |name: &str| {
        let body = PAGE
            .lines()
            .map(|line| format!("+{line}\n"))
            .collect::<String>();
        let patch = format!(
            "diff --git a/{name} b/{name}\nnew file mode 100644\n--- /dev/null\n+++ b/{name}\n@@ -0,0 +1,2 @@\n{body}"
        );
        json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[
            {"type":"text","text":format!("```diff\n{patch}```")}]}]})
        .to_string()
    };
    let edit_missing = |name: &str| {
        let patch = format!(
            "diff --git a/{name} b/{name}\n--- a/{name}\n+++ b/{name}\n@@ -1 +1 @@\n-old\n+replacement\n"
        );
        json!({"type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[{"text":patch}]}]}).to_string()
    };
    fs::write(
        &pi,
        script
            .replace("PROJECT_PATH", project.to_str().unwrap())
            .replace("REVIEW_EVENT", &event("hello-world.html").replace("+1,2 @@", "+1,17 @@"))
            .replace("INDEPENDENT_EVENT",&event("independent.html"))
            .replace("LANE_EVENT", &event("lane-fixture.html"))
            .replace("CONSULT_EVENT", &event("consulted.html"))
            .replace("PORTFOLIO_EVENT", &event("portfolio.html"))
            .replace("CONFIRMED_EVENT", &event("confirmed-portfolio.html"))
            .replace("DEDICATED_EVENT", &event("dedicated-router.html"))
            .replace("CONFIRMATION_EVENT", &json!({
                "type":"agent_end","messages":[{"role":"assistant","stopReason":"stop","content":[
                    {"type":"text","text":"Confirm that I should build the portfolio page."}
                ]}]
            }).to_string())
            .replace("AUTO_EVENT", &event("automatic-hello-world.html"))
            .replace("REPAIRED_EVENT", &event("repair-missing.html"))
            .replace("MISSING_FILE_EVENT", &edit_missing("repair-missing.html"))
            .replace("STILL_INVALID_EVENT", &edit_missing("unrepairable-missing.html"))
            .replace("TRUNCATED_EVENT", &event("truncated-output.html").replace("\"stopReason\":\"stop\"", "\"stopReason\":\"length\"")),
    )
    .unwrap();
    fs::set_permissions(&pi, fs::Permissions::from_mode(0o700)).unwrap();
    let runner = Runner::open_with_pi(
        &state,
        ORIGIN.into(),
        Some(PiRuntime {
            node: pi.clone(),
            cli: pi.clone(),
            sdk: pi.clone(),
            claude_bridge: pi.clone(),
        }),
    )
    .unwrap();
    let router = runner.router();
    let registered = request(&router, "/api/projects", Some(json!({"path":project}))).await;
    let project_id = registered["id"].as_str().unwrap();
    let verdict_route = format!("/api/projects/{project_id}/verdict");
    let ticket = Some(json!({"ticket":"TILLER-17"}));
    let verdict_lookup = format!("{verdict_route}?ticket=TILLER-17");
    for (check, expected) in [("test ! -e local.txt", true), ("false", false)] {
        request(
            &router,
            "/api/projects",
            Some(json!({"path":project,"check":check})),
        )
        .await;
        assert!(request(&router, &verdict_lookup, None).await["verdict"].is_null());
        let result = request(&router, &verdict_route, ticket.clone()).await;
        let verdict = &result["verdict"];
        assert_eq!(verdict["passed"], expected);
        assert_eq!(verdict["head"], result["head"]);
        assert_eq!(verdict["attempts"].as_array().unwrap().len(), 2);
        assert!(
            verdict["attempts"]
                .as_array()
                .unwrap()
                .iter()
                .all(|attempt| attempt["passed"] == expected)
        );
        assert_eq!(
            request(&router, &verdict_lookup, None).await["verdict"],
            *verdict
        );
    }
    request(
        &router,
        "/api/projects",
        Some(json!({"path":project,"check":""})),
    )
    .await;
    let branch = Command::new("git")
        .current_dir(&project)
        .args(["branch", "--show-current"])
        .output()
        .unwrap();
    let branch = String::from_utf8(branch.stdout).unwrap();
    let head = Command::new("git")
        .current_dir(&project)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    let head = String::from_utf8(head.stdout).unwrap();
    let draft = Some(
        json!({"repository":"example/fixture","branch":branch.trim(),"head":head.trim(),"target":"fixture-target","target_head":head.trim(),
        "ticket":"TILLER-17","title":"Test draft","body":"Fixture"}),
    );
    let rejected = call(
        &router,
        &format!("/api/projects/{project_id}/release-pull"),
        draft,
    )
    .await;
    assert_eq!(rejected.0, StatusCode::CONFLICT);
    assert!(
        rejected.1["error"]
            .as_str()
            .unwrap()
            .contains("passing verdict")
    );
    let rejected=call(&router,&format!("/api/projects/{project_id}/jira-workflow"),Some(json!({
        "ticket":"https://team.atlassian.net/browse/TILLER-17","head":head.trim(),"finished_at_ms":0,
        "transition":{"id":"1","name":"Submit review","status":"Review","status_id":"2"}
    }))).await;
    assert_eq!(rejected.0, StatusCode::CONFLICT);
    assert!(
        rejected.1["error"]
            .as_str()
            .unwrap()
            .contains("passing verdict")
    );
    let stale_push = Some(
        json!({"repository":"example/fixture","branch":"stale-branch","head":"old","target":"main","target_head":"old"}),
    );
    let denied = call(
        &router,
        &format!("/api/projects/{project_id}/release-push"),
        stale_push,
    )
    .await;
    assert_eq!(denied.0, StatusCode::CONFLICT);
    assert!(
        denied.1["error"]
            .as_str()
            .unwrap()
            .contains("Review the push again")
    );
    let runs = format!("/api/projects/{project_id}/runs");
    let board = format!("/api/projects/{project_id}");
    let reserve =
        |ticket: &str| Some(json!({"action":"reserve_version","version":"v1.2.3","ticket":ticket}));
    let (one, two) = tokio::join!(
        call(&router, &board, reserve("Lane one")),
        call(&router, &board, reserve("Lane two"))
    );
    let (winner, other) = if one.0.is_success() {
        (one, two)
    } else {
        (two, one)
    };
    assert_eq!(winner.0, StatusCode::OK);
    assert_eq!(other.0, StatusCode::CONFLICT);
    let first = &winner.1["projects"][0]["version_reservations"][0];
    let ticket = first["ticket"].as_str().unwrap();
    let repeated = request(&router, &board, reserve(ticket)).await;
    assert_eq!(
        repeated["projects"][0]["version_reservations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let input = json!({"model":"GPT","task":"Inspect release plans","mode":"Plan"});
    let preview = request(&router, &format!("{runs}/preview"), Some(input.clone())).await;
    assert!(preview["text"].as_str().unwrap().contains(ticket));
    let release = Some(json!({"action":"release_version","reservation_id":first["id"]}));
    request(&router, &board, release.clone()).await;
    let mut stale = input.clone();
    stale["preview_version"] = preview["version"].clone();
    assert_eq!(
        call(&router, &runs, Some(stale)).await.0,
        StatusCode::CONFLICT
    );
    let next = request(&router, &board, reserve("New owner")).await;
    let held = &next["projects"][0]["version_reservations"][1];
    let board_after_retry = request(&router, &board, release).await;
    assert!(
        board_after_retry["projects"][0]["version_reservations"][1]["released_at_ms"].is_null()
    );
    request(
        &router,
        &board,
        Some(json!({"action":"release_version","reservation_id":held["id"]})),
    )
    .await;
    let peer = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id,"model":"GPT"})),
    )
    .await;
    let peer_route = format!("/api/chats/{}", peer["id"].as_str().unwrap());
    assert_eq!(
        call(
            &router,
            &peer_route,
            Some(json!({"action":"provider","provider":"unknown"}))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    request(
        &router,
        &peer_route,
        Some(json!({"action":"provider","provider":"Claude"})),
    )
    .await;
    request(
        &router,
        &peer_route,
        Some(json!({"action":"provider","provider":"GPT"})),
    )
    .await;
    request(
        &router,
        &peer_route,
        Some(json!({"action":"role","role":"Lane"})),
    )
    .await;
    let consultation = request(&router,&runs,Some(json!({"task":"Ask the peer which page to build", "model":"GPT","delivery":"automatic"}))).await;
    let consultation_id = consultation["runId"].as_str().unwrap();
    let done = wait_run(&router, consultation_id, "Completed").await;
    assert_eq!(done["verified_files"], json!(["consulted.html"]));
    let snapshot = request(&router, "/api/state", None).await;
    let recipient = snapshot["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|chat| chat["id"] == peer["id"])
        .unwrap();
    assert!(
        recipient["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| message["exchange"]["run_id"] == consultation_id
                && message["exchange"]["reply"] == "consulted.html")
    );

    let run = request(
        &router,
        &runs,
        Some(json!({"task":"Build a hello-world.html page", "model":"GPT","delivery":"review"})),
    )
    .await;
    let id = run["runId"].as_str().unwrap();
    let ready = wait_run(&router, id, "Ready to apply").await;
    assert!(ready["patch"].as_str().unwrap().contains("+1,2 @@"));

    let handoff = request(&router, &format!("/api/runs/{id}/handoff"), None).await;
    assert_eq!(handoff["cwd"], json!(project));
    assert_eq!(handoff["checkout_available"], false);
    assert!(!state.join("runs").join(id).exists());
    assert!(!project.join("hello-world.html").exists());

    let changes = format!("/api/runs/{id}/changes");
    let preview = request(&router, &format!("{changes}?path=hello-world.html"), None).await;
    assert!(
        preview["patch"]
            .as_str()
            .unwrap()
            .contains("<h1>Hello, World!</h1>")
    );
    let approval =
        json!({"all":true, "destination":project, "manifest_version":handoff["manifest_version"]});
    fs::write(project.join("hello-world.html"), "User edit during review.").unwrap();
    assert_eq!(
        call(&router, &changes, Some(approval.clone())).await.0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        fs::read_to_string(project.join("hello-world.html")).unwrap(),
        "User edit during review."
    );
    fs::remove_file(project.join("hello-world.html")).unwrap();

    assert_eq!(
        request(&router, &changes, Some(approval)).await["status"],
        "Completed"
    );
    assert_eq!(
        fs::read_to_string(project.join("hello-world.html")).unwrap(),
        PAGE
    );

    // Audit 4a4824d #6: a solo run is read by its own id, with its own chat's entries and its own patch.
    let conversation = request(&router, &format!("{runs}/{id}/conversation"), None).await;
    assert_eq!(conversation["runId"], id);
    assert_eq!(conversation["chatId"], run["chatId"]);
    let state = request(&router, "/api/state", None).await;
    let own: Vec<Value> = state["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == run["chatId"])
        .unwrap()["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| json!({"speaker": m["speaker"], "text": m["text"]}))
        .collect();
    let read: Vec<Value> = conversation["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| json!({"speaker": m["speaker"], "text": m["text"]}))
        .collect();
    assert!(!own.is_empty());
    assert_eq!(read, own, "the conversation is exactly the run's own chat");
    let other = request(
        &router,
        &format!("{runs}/{consultation_id}/conversation"),
        None,
    )
    .await;
    assert_ne!(other["chatId"], conversation["chatId"]);
    assert_ne!(other["messages"], conversation["messages"]);
    assert_eq!(conversation["patch"], ready["patch"]);
    assert!(conversation["model"].is_string());
    // Audit 4a4824d #13: the conversation names the model the run itself used, as the engine recorded it on the run.
    let recorded = state["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap();
    assert_eq!(conversation["runModel"], recorded["model"]);
    assert_eq!(
        conversation["fallbackFrom"],
        recorded
            .get("fallback_from")
            .cloned()
            .unwrap_or(Value::Null)
    );
    let patch = conversation["patch"].as_str().unwrap();
    for line in PAGE.lines() {
        assert!(
            patch.lines().any(|l| l == format!("+{line}")),
            "the applied file line {line:?} is not in the run's patch"
        );
    }
    let unknown = call(&router, &format!("{runs}/no-such-run/conversation"), None).await;
    assert_eq!(
        unknown.0,
        StatusCode::NOT_FOUND,
        "an unknown run is not an empty conversation: {}",
        unknown.1
    );

    let reviewed=request(&router,&runs,Some(json!({"task":"Independent receipt fixture","model":"GPT","review_model":"GPT","delivery":"review"}))).await;
    let reviewed = wait_run(
        &router,
        reviewed["runId"].as_str().unwrap(),
        "Ready to apply",
    )
    .await;
    let receipt = &reviewed["review_receipt"];
    // The board's solo row carries the automatic review's verdict, so the task can say whether it passed.
    let board = request(
        &router,
        &format!("/api/v1/projects/{project_id}/teams"),
        None,
    )
    .await;
    let row = board["soloTasks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == reviewed["id"])
        .unwrap()
        .clone();
    assert_eq!(row["review"], "Passed");
    assert_eq!(
        receipt["session_id"].as_str().unwrap(),
        fs::read_to_string(folder.path().join("pi.sh.reviewer"))
            .unwrap()
            .trim()
    );
    assert_eq!(receipt["verdict"], "Passed");
    assert_eq!(receipt["criteria"], "Check the page title and heading.");
    assert!(
        receipt["findings"]
            .as_str()
            .unwrap()
            .contains("Both requirements were met")
    );
    assert_eq!(receipt["head"].as_str().unwrap().len(), 40);
    let base = format!("/api/runs/{}", reviewed["id"].as_str().unwrap());
    let exported = request(&router, &format!("{base}/evidence"), None).await;
    assert_eq!(&exported["verification"]["review_receipt"], receipt);
    let response = router
        .clone()
        .oneshot(
            Request::get(format!("{base}/receipt"))
                .header("origin", ORIGIN)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-type"],
        "text/markdown; charset=utf-8"
    );
    let body = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let markdown = std::str::from_utf8(&body).unwrap();
    for field in ["criteria", "patch_sha256", "session_id", "head", "findings"] {
        assert!(
            markdown.contains(receipt[field].as_str().unwrap()),
            "missing {field}"
        );
    }
    assert!(markdown.contains("Ready to apply"));
    let automatic = request(&router, &runs, Some(json!({"task":"Build an automatic-hello-world.html page", "model":"GPT","delivery":"automatic"}))).await;
    let done = wait_run(&router, automatic["runId"].as_str().unwrap(), "Completed").await;
    assert_eq!(
        done["verified_files"],
        json!(["automatic-hello-world.html"])
    );
    assert_eq!(
        fs::read_to_string(project.join("automatic-hello-world.html")).unwrap(),
        PAGE
    );
    assert_eq!(
        fs::read_to_string(project.join("local.txt")).unwrap(),
        "Unrelated uncommitted work."
    );
    let repaired = request(
        &router,
        &runs,
        Some(json!({"task":"Build a repair-missing.html page", "model":"GPT","delivery":"review"})),
    )
    .await;
    let repaired_id = repaired["runId"].as_str().unwrap();
    let ready = wait_run(&router, repaired_id, "Ready to apply").await;
    assert!(
        ready["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event.as_str().is_some_and(
                |text| text.contains("repair attempt") && text.contains("repair-missing.html")
            ))
    );
    assert!(!project.join("repair-missing.html").exists());
    let handoff = request(&router, &format!("/api/runs/{repaired_id}/handoff"), None).await;
    let applied = request(&router, &format!("/api/runs/{repaired_id}/changes"),
        Some(json!({"all":true,"destination":project,"manifest_version":handoff["manifest_version"]}))).await;
    assert_eq!(applied["status"], "Completed");
    assert_eq!(
        fs::read_to_string(project.join("repair-missing.html")).unwrap(),
        PAGE
    );
    let invalid = request(&router, &runs, Some(json!({"task":"Build an unrepairable-missing.html page", "model":"GPT","delivery":"automatic"}))).await;
    let blocked = wait_run(&router, invalid["runId"].as_str().unwrap(), "Blocked").await;
    let events = blocked["events"].as_array().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|event| event
                .as_str()
                .is_some_and(|text| text.contains("Starting one repair attempt")))
            .count(),
        1
    );
    assert!(events.iter().any(|event| {
        event
            .as_str()
            .is_some_and(|text| text.contains("still failed validation after one repair attempt"))
    }));
    assert!(!project.join("unrepairable-missing.html").exists());
    let truncated = request(&router, &runs, Some(json!({"task":"Build a truncated-output.html page", "model":"GPT","delivery":"automatic"}))).await;
    let blocked = wait_run(&router, truncated["runId"].as_str().unwrap(), "Blocked").await;
    assert!(blocked["events"].as_array().unwrap().iter().any(|note| {
        note.as_str()
            .is_some_and(|note| note.contains("output limit before finishing the patch"))
    }));
    assert!(!project.join("truncated-output.html").exists());
    let send = |text: &str, auto: bool| {
        json!({
            "text":text, "chat_model":"GPT", "run_model":"GPT",
            "auto":auto, "manual":false, "mode":"Build", "delivery":"review"
        })
    };
    let manager = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id,"model":"GPT"})),
    )
    .await;
    let manager_id = manager["id"].as_str().unwrap();
    request(
        &router,
        &format!("/api/chats/{manager_id}"),
        Some(json!({"action":"role","role":"Manager"})),
    )
    .await;
    request(
        &router,
        &format!("/api/chats/{manager_id}/messages"),
        Some(send("Please assign our lane fixture to its lane", true)),
    )
    .await;
    let assigned = wait_task(
        &router,
        peer["id"].as_str().unwrap(),
        "Build a lane-fixture.html page",
    )
    .await;
    assert_eq!(assigned["assigned_by"], manager_id);
    assert!(assigned["delivery_files"]["lane-fixture.html"].is_string());
    assert!(!project.join("lane-fixture.html").exists());
    let route = format!("/api/chats/{manager_id}/assign");
    let lane_task = json!({"lane_id":peer["id"],"goal":"Build an automatic-hello-world.html page for the manager", "mode":"Build","delivery":"review"});
    let mut settings = request(&router, "/api/settings/harness", None).await["settings"].clone();
    settings["pause_assignments"] = json!(true);
    request(&router, "/api/settings/harness", Some(settings.clone())).await;
    let (status, reason) = call(&router, &route, Some(lane_task.clone())).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        reason["error"]
            .as_str()
            .unwrap()
            .contains("Assign nothing new")
    );
    settings["pause_assignments"] = json!(false);
    request(&router, "/api/settings/harness", Some(settings)).await;
    let mut direct = lane_task;
    direct["goal"] = json!("Build a lane-fixture.html page for direct assignment");
    let receipt = request(&router, &route, Some(direct)).await;
    let direct_run = wait_run(
        &router,
        receipt["run_id"].as_str().unwrap(),
        "Ready to apply",
    )
    .await;
    assert_eq!(direct_run["assigned_by"], manager_id);
    assert_eq!(direct_run["chat_id"], peer["id"]);
    let snapshot = request(&router, "/api/state", None).await;
    let manager = snapshot["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == manager_id)
        .unwrap();
    assert_eq!(
        manager["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(
                |m| m["run_id"] == receipt["run_id"] && m["assignment_status"] == "Ready to apply"
            )
            .count(),
        1
    );
    let unscoped = request(&router, "/api/chats", Some(json!({}))).await;
    let unscoped_route = format!("/api/chats/{}/messages", unscoped["id"].as_str().unwrap());
    let task = "build me a simple portfolio page";
    assert_eq!(
        request(&router, &unscoped_route, Some(send(task, true))).await["accepted"],
        true
    );
    for _ in 0..150 {
        let state = request(&router, "/api/state", None).await;
        if state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|chat| chat["messages"].as_array().unwrap())
            .any(|message| message["task_offer"]["goal"] == task)
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let state = request(&router, "/api/state", None).await;
    assert!(
        state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|chat| chat["messages"].as_array().unwrap())
            .any(|message| message["task_offer"]["goal"] == task)
    );

    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id})),
    )
    .await;
    let chat_id = chat["id"].as_str().unwrap();
    let chat_route = format!("/api/chats/{chat_id}/messages");
    assert_eq!(
        request(&router, &chat_route, Some(send(task, true))).await["accepted"],
        true
    );
    let ready = wait_task(&router, chat_id, task).await;
    assert_eq!(ready["goal"], task);
    assert!(ready["delivery_files"]["portfolio.html"].is_string());
    assert!(!project.join("portfolio.html").exists());

    let task = "Build a page called confirmed-portfolio.html";
    request(&router, &chat_route, Some(send(task, false))).await;
    let mut asked = false;
    for _ in 0..100 {
        let state = request(&router, "/api/state", None).await;
        let chat = state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == chat_id)
            .unwrap();
        if chat["busy"] == false
            && chat["messages"]
                .as_array()
                .unwrap()
                .last()
                .is_some_and(|message| {
                    message["text"] == "Confirm that I should build the portfolio page."
                })
        {
            asked = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(asked, "Fake provider did not ask for task confirmation");
    assert_eq!(
        request(&router, &chat_route, Some(send("yes", true))).await["accepted"],
        true
    );
    let ready = wait_task(&router, chat_id, task).await;
    assert_eq!(ready["goal"], task);
    assert!(ready["delivery_files"]["confirmed-portfolio.html"].is_string());

    let peer = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id})),
    )
    .await;
    let peer_id = peer["id"].as_str().unwrap();
    let (status, body) = call(
        &router,
        &format!("/api/chats/{peer_id}/ask"),
        Some(json!({"chat_id":chat_id,"question":"Wrong source","run_id":ready["id"]})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(body.to_string().contains("does not belong"));
    request(
        &router,
        &format!("/api/chats/{peer_id}/messages"),
        Some(send("Hold busy peer fixture", false)),
    )
    .await;
    let ask = format!("/api/chats/{chat_id}/ask");
    let first = request(
        &router,
        &ask,
        Some(json!({"chat_id":peer_id,"question":"Queued first question","notify_when_idle":true,"run_id":ready["id"]})),
    )
    .await;
    let second = request(
        &router,
        &ask,
        Some(json!({"chat_id":peer_id,"question":"Queued second question"})),
    )
    .await;
    assert_eq!(first["queued"], true);
    assert_eq!(second["queued"], true);
    let queued = request(&router, "/api/state", None).await;
    let cards = |state: &Value, result: &Value| -> Vec<Value> {
        state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|chat| chat["messages"].as_array().unwrap())
            .map(|message| &message["exchange"])
            .filter(|exchange| exchange["id"] == result["exchange_id"])
            .cloned()
            .collect()
    };
    for question in [&first, &second] {
        let cards = cards(&queued, question);
        assert_eq!(cards.len(), 2);
        assert!(cards.iter().all(|card| card["status"] == "queued"));
    }
    let notice_count = |state: &Value| {
        state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["id"] == chat_id)
            .flat_map(|c| c["messages"].as_array().unwrap())
            .filter(|m| m["idle_for_exchange"] == first["exchange_id"])
            .count()
    };
    assert_eq!(notice_count(&queued), 0);
    let linked = cards(&queued, &first);
    assert!(linked.iter().all(|card| card["run_id"] == ready["id"]));
    let index = linked[0]["run_event"].as_u64().unwrap() as usize;
    let run = queued["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|run| run["id"] == ready["id"])
        .unwrap();
    assert_eq!(run["events"][index], "Cross-session question");
    assert!(
        cards(&queued, &second)
            .iter()
            .all(|card| card["run_id"].is_null())
    );
    fs::write(folder.path().join("pi.sh.release"), "").unwrap();
    let mut replies_delivered = false;
    let mut settled_peer = None;
    for _ in 0..100 {
        let snapshot = request(&router, "/api/state", None).await;
        let second_cards = cards(&snapshot, &second);
        let peer = snapshot["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == peer_id)
            .unwrap();
        if second_cards.len() == 2
            && second_cards
                .iter()
                .all(|card| card["reply"] == "Second queued answer.")
            && peer["busy"] == false
            && peer["pending_attempt"].is_null()
        {
            let first_cards = cards(&snapshot, &first);
            assert!(
                first_cards.len() == 2
                    && first_cards
                        .iter()
                        .all(|card| card["reply"] == "First queued answer.")
            );
            assert_eq!(notice_count(&snapshot), 1);
            settled_peer = Some(peer.clone());
            replies_delivered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        replies_delivered,
        "The receiving chat did not reply to both queued questions."
    );
    assert_eq!(
        fs::read_to_string(folder.path().join("pi.sh.delivered")).unwrap(),
        "first\nsecond\n"
    );

    let restart_state = folder.path().join("restart");
    fs::create_dir(&restart_state).unwrap();
    let mut saved = json!({"chats":queued["chats"],"projects":queued["projects"],"runs":[]});
    let settled_peer = settled_peer.expect("the peer's settled state was observed");
    for chat in saved["chats"].as_array_mut().unwrap() {
        if chat["id"] == peer_id {
            // Reconstruct the instant after the original turn settled, before
            // either queued question was delivered, from the observed reply
            // and settlement rather than clearing an unresolved attempt.
            let dispatch = chat["pending_attempt"]["dispatch_id"]
                .as_str()
                .unwrap()
                .to_owned();
            let replies: Vec<_> = settled_peer["messages"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|message| message["attempt_id"] == dispatch)
                .cloned()
                .collect();
            assert!(
                !replies.is_empty(),
                "the original settled reply must be retained"
            );
            chat["messages"].as_array_mut().unwrap().extend(replies);
            for field in [
                "busy",
                "retry_message",
                "pending_attempt",
                "attempt_settlements",
                "completed_attempts",
            ] {
                let object = chat.as_object_mut().unwrap();
                if let Some(value) = settled_peer.get(field) {
                    object.insert(field.to_owned(), value.clone());
                } else {
                    object.remove(field);
                }
            }
            assert!(chat["pending_attempt"].is_null());
        }
    }
    fs::write(
        restart_state.join("state.json"),
        serde_json::to_vec(&saved).unwrap(),
    )
    .unwrap();
    let restarted = Runner::open_with_pi(
        &restart_state,
        ORIGIN.into(),
        Some(PiRuntime {
            node: pi.clone(),
            cli: pi.clone(),
            sdk: pi.clone(),
            claude_bridge: pi.clone(),
        }),
    )
    .unwrap();
    restarted.start_queued().await;
    restarted.start_queued().await;
    let restarted_routes = restarted.router();
    for _ in 0..100 {
        let snapshot = request(&restarted_routes, "/api/state", None).await;
        let second_cards = cards(&snapshot, &second);
        if second_cards.len() == 2
            && second_cards
                .iter()
                .all(|card| card["reply"] == "Second queued answer.")
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let reopened = request(&restarted_routes, "/api/state", None).await;
    assert_eq!(notice_count(&reopened), 1);
    let preview = request(
        &router,
        &format!("/api/chats/{chat_id}/context/preview"),
        Some(json!({"text":"Any updates?","model":"GPT"})),
    )
    .await;
    let input = preview["text"].as_str().unwrap();
    assert!(
        input.contains("Tiller activity notices")
            && input.contains(first["exchange_id"].as_str().unwrap())
    );
    let restored_cards = cards(&reopened, &second);
    assert!(
        restored_cards.len() == 2
            && restored_cards
                .iter()
                .all(|card| card["reply"] == "Second queued answer.")
    );
    assert_eq!(
        fs::read_to_string(folder.path().join("pi.sh.delivered")).unwrap(),
        "first\nsecond\nfirst\nsecond\n"
    );

    let scheduled_chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id,"model":"GPT"})),
    )
    .await;
    let scheduled_id = scheduled_chat["id"].as_str().unwrap();
    request(
        &router,
        "/api/projects",
        Some(json!({"path":project,"check":"test -f local.txt && printf checked-open-project"})),
    )
    .await;
    request(
        &router,
        &format!("/api/chats/{scheduled_id}/messages"),
        Some(send("Start the background fixture check", true)),
    )
    .await;
    let bgroute = format!("/api/chats/{scheduled_id}/background");
    let receipt = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let state = request(&router, "/api/state", None).await;
            let chats = state["chats"].as_array().unwrap();
            let owner = chats.iter().find(|c| c["id"] == scheduled_id).unwrap();
            if owner["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "I received the background check result.")
            {
                let tasks = request(&router, &bgroute, None).await;
                let tasks = tasks["tasks"].as_array().unwrap();
                assert_eq!(tasks.len(), 1);
                let task = &tasks[0];
                assert_eq!(task["status"]["code"], 0);
                assert_eq!(
                    fs::read_to_string(task["output_file"].as_str().unwrap()).unwrap(),
                    "checked-open-project"
                );
                let marker = format!("background:{}", task["task_id"].as_str().unwrap());
                for c in chats {
                    let count = c["messages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|m| m["request_id"] == marker)
                        .count();
                    assert_eq!(count, usize::from(c["id"] == scheduled_id));
                }
                break task.clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("The background task must wake the same chat");
    assert_eq!(receipt["project_dir"], project.to_str().unwrap());
    request(
        &router,
        "/api/projects",
        Some(json!({"path":project,"check":""})),
    )
    .await;
    let route = format!("/api/chats/{scheduled_id}/schedules");
    let created=request(&router,&route,Some(json!({"action":"create","cron":"* * * * *","timezone":"UTC","recurring":false,"prompt":"Scheduled fixture question"}))).await;
    assert_eq!(created["jobs"].as_array().unwrap().len(), 1);
    let timeline = request(&router, "/api/schedules/timeline", None).await;
    assert!(
        timeline["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["chat"] == scheduled_id && e["job"] == created["jobs"][0]["id"])
    );
    let activity = request(
        &router,
        &format!("/api/activity?project={project_id}&entity=schedule&q=created"),
        None,
    )
    .await;
    assert!(
        activity["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["chat"] == scheduled_id && e["id"] == created["jobs"][0]["id"])
    );
    let registry = created["registry"].as_str().unwrap();
    let record = fs::read_to_string(registry).unwrap();
    let timestamp = created["jobs"][0]["created_at_ms"].as_i64().unwrap();
    fs::write(
        registry,
        record.replace(&timestamp.to_string(), &(timestamp - 180_000).to_string()),
    )
    .unwrap();
    runner.start_queued().await;
    let mut scheduled_answer = false;
    for _ in 0..150 {
        let snapshot = request(&router, "/api/state", None).await;
        let chat = snapshot["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == scheduled_id)
            .unwrap();
        let messages = chat["messages"].as_array().unwrap();
        if messages
            .iter()
            .any(|m| m["text"] == "Scheduled fixture answer")
        {
            assert_eq!(
                messages
                    .iter()
                    .filter(|m| m["request_id"]
                        .as_str()
                        .is_some_and(|id| id.starts_with("schedule:")))
                    .count(),
                1
            );
            scheduled_answer = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    assert!(
        scheduled_answer,
        "A due one-shot should reach the owning Pi conversation."
    );
    let delivered = request(&router, &route, None).await;
    assert!(delivered["jobs"][0]["last_delivered_at_ms"].is_number());
    let deleted = request(
        &router,
        &route,
        Some(json!({"action":"delete","id":created["jobs"][0]["id"]})),
    )
    .await;
    assert_eq!(deleted["jobs"], json!([]));
    let mut harness = request(&router, "/api/settings/harness", None).await["settings"].clone();
    harness["routing_mode"] = json!("separate");
    harness["routing_model"] = json!("test-router-model");
    harness["router_prompt"] = json!("Use my dedicated routing prompt.");
    request(&router, "/api/settings/harness", Some(harness)).await;
    let text = format!(
        "ROUTER-LONG-REQUEST {} ROUTER-END-OF-REQUEST",
        "x".repeat(3_000)
    );
    request(&router, &chat_route, Some(send(&text, true))).await;
    let ready = wait_task(&router, chat_id, "Build dedicated-router.html").await;
    assert!(ready["delivery_files"]["dedicated-router.html"].is_string());
    request(
        &router,
        &chat_route,
        Some(send("Did you route the long request?", false)),
    )
    .await;
    for _ in 0..100 {
        let state = request(&router, "/api/state", None).await;
        let chat = state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|chat| chat["id"] == chat_id)
            .unwrap();
        if chat["busy"] == false {
            assert_eq!(
                chat["messages"].as_array().unwrap().last().unwrap()["text"],
                "The dedicated routing turn was preserved."
            );
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("The dedicated routing follow-up did not finish.");
}

async fn subscription_project() -> (tempfile::TempDir, std::path::PathBuf, Router, String) {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().join("project");
    let state = folder.path().join("state");
    fs::create_dir(&project).unwrap();
    for args in [
        &["init", "-q"][..],
        &[
            "-c",
            "user.name=Tiller",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "initial",
        ][..],
    ] {
        assert!(
            Command::new("git")
                .args(args)
                .current_dir(&project)
                .status()
                .unwrap()
                .success()
        );
    }
    let bundled = tiller_desktop::install_pi(&state).unwrap();
    let runner = Runner::open_with_pi(&state, ORIGIN.into(), Some(bundled)).unwrap();
    runner.start_queued().await;
    let router = runner.router();
    let registered = request(&router, "/api/projects", Some(json!({"path":project}))).await;
    (
        folder,
        project,
        router,
        registered["id"].as_str().unwrap().to_string(),
    )
}

#[tokio::test]
#[ignore = "Uses the signed-in ChatGPT and Claude subscriptions"]
async fn subscription_build_and_review_in_one_run() {
    let (_folder, project, router, project_id) = subscription_project().await;
    let route = format!("/api/projects/{project_id}/runs");
    let created=request(&router,&route,Some(json!({"model":"GPT","review_model":"Claude","delivery":"automatic","task":"Create hello-world.html at the project root. Use a minimal HTML5 page with title Hello World and an h1 containing Hello, World!. Only create this file."}))).await;
    let id = created["runId"].as_str().unwrap();
    for _ in 0..240 {
        let state = request(&router, "/api/state", None).await;
        let run = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|run| run["id"] == id)
            .unwrap();
        if run["status"] == "Completed" {
            assert_eq!(run["model_review"], "Passed");
            let receipt = &run["review_receipt"];
            assert_eq!(receipt["provider"], "Claude");
            assert!(!receipt["criteria"].as_str().unwrap().trim().is_empty());
            assert_eq!(receipt["verdict"], "Passed");
            assert_ne!(receipt["session_id"].as_str().unwrap(), id);
            let head = Command::new("git")
                .args(["rev-parse", "HEAD"])
                .current_dir(&project)
                .output()
                .unwrap();
            assert_eq!(
                receipt["head"].as_str().unwrap(),
                std::str::from_utf8(&head.stdout).unwrap().trim()
            );
            assert_eq!(receipt["patch_sha256"].as_str().unwrap().len(), 64);
            assert!(
                run["context_usage"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s["stage"] == "Review" && s["resumed"] == false)
            );
            assert!(
                run["verified_files"]
                    .as_array()
                    .unwrap()
                    .contains(&json!("hello-world.html"))
            );
            let samples = run["context_usage"].as_array().unwrap();
            assert!(samples.iter().any(|s| s["provider"] == "openai-codex"));
            assert!(samples.iter().any(|s| s["provider"] == "claude-code-cli"));
            assert!(
                fs::read_to_string(project.join("hello-world.html"))
                    .unwrap()
                    .contains("Hello, World!")
            );
            return;
        }
        assert!(
            !matches!(
                run["status"].as_str(),
                Some("Blocked" | "Paused" | "Cancelled" | "Ready to apply")
            ),
            "run {}: {}",
            run["status"],
            run["events"]
        );
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("Subscription handoff did not finish within four minutes");
}

#[tokio::test]
#[ignore = "Uses the signed-in ChatGPT and Claude subscriptions"]
async fn subscription_run_consults_a_separate_claude_chat() {
    let (_folder, project, router, project_id) = subscription_project().await;
    let peer = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project_id,"model":"Claude"})),
    )
    .await;
    let peer_id = peer["id"].as_str().unwrap();
    let peer_route = format!("/api/chats/{peer_id}");
    request(
        &router,
        &peer_route,
        Some(json!({"action":"rename","title":"Design reviewer"})),
    )
    .await;
    let marker = format!(
        "quartz-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_micros()
    );
    let seed = format!(
        "Our agreed page title is {marker}. Remember this for the next question in this chat. Acknowledge briefly."
    );
    request(&router,&format!("{peer_route}/messages"),Some(json!({"text":seed,"chat_model":"Claude","run_model":"Claude","auto":false,"manual":false,"mode":"Build","delivery":"review"}))).await;
    tokio::time::timeout(Duration::from_secs(150), async {
        loop {
            let state = request(&router, "/api/state", None).await;
            let chat = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|chat| chat["id"] == peer_id)
                .unwrap();
            if chat["busy"] == false {
                assert_eq!(
                    chat["messages"].as_array().unwrap().last().unwrap()["speaker"],
                    "Claude"
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("Claude did not finish the initial conversation");
    let run=request(&router,&format!("/api/projects/{project_id}/runs"),Some(json!({"task":"Ask my Design reviewer chat for our agreed page title, then create index.html using the exact title it gives you inside the title element. Only create that file.","model":"GPT","delivery":"automatic"}))).await;
    let id = run["runId"].as_str().unwrap();
    tokio::time::timeout(Duration::from_secs(240), async {
        loop {
            let state = request(&router, "/api/state", None).await;
            let run = state["runs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == id)
                .unwrap();
            match run["status"].as_str().unwrap() {
                "Completed" => {
                    let cards: Vec<_> = state["chats"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .flat_map(|c| c["messages"].as_array().unwrap())
                        .map(|m| &m["exchange"])
                        .filter(|e| {
                            e["run_id"] == id
                                && e["status"] == "replied"
                                && e["reply"].as_str().is_some_and(|r| r.contains(&marker))
                        })
                        .collect();
                    assert!(
                        cards
                            .iter()
                            .any(|e| e["incoming"] == true && e["peer_model"] == "GPT")
                    );
                    assert!(
                        cards
                            .iter()
                            .any(|e| e["incoming"] == false && e["peer_model"] == "Claude")
                    );
                    assert!(
                        run["verified_files"]
                            .as_array()
                            .unwrap()
                            .contains(&json!("index.html"))
                    );
                    assert!(
                        fs::read_to_string(project.join("index.html"))
                            .unwrap()
                            .contains(&format!("<title>{marker}</title>"))
                    );
                    return;
                }
                "Blocked" | "Paused" | "Cancelled" | "Ready to apply" => {
                    panic!("Run {}: {}", run["status"], run["events"])
                }
                _ => tokio::time::sleep(Duration::from_secs(1)).await,
            }
        }
    })
    .await
    .expect("The run did not finish the consultation");
}

#[tokio::test]
#[ignore = "Uses a signed-in ChatGPT subscription"]
async fn subscription_background_task_wakes_its_chat() {
    let (_folder, project, router, pid) = subscription_project().await;
    fs::write(project.join("background-fixture.txt"), "project receipt").unwrap();
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":pid,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let route = format!("/api/chats/{id}/background");
    request(
        &router,
        "/api/projects",
        Some(json!({"path":project,"check":"test -f background-fixture.txt && printf verified"})),
    )
    .await;
    let native = format!("/api/v1/projects/{pid}/sessions/{id}");
    request(&router, &format!("{native}/activate"), Some(json!({}))).await;
    request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Please run this project's configured test command as a background task. Use background_start now with the command test -f background-fixture.txt && printf verified, tell me it started, and report its result when Tiller wakes you.","chat_model":"GPT","run_model":"GPT","auto":true,"manual":false}))).await;
    let task = tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let list = request(&router, &route, None).await;
            if let Some(task) = list["tasks"].as_array().unwrap().first() {
                break task.clone();
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("GPT should launch the configured project check");
    let marker = format!("background:{}", task["task_id"].as_str().unwrap());
    for _ in 0..180 {
        let session = request(&router, &native, None).await;
        let entries = session["entries"].as_array().unwrap();
        if let Some(turn) = entries.iter().position(|m| m["delivery_key"] == marker)
            && let Some(reply) = entries[turn + 1..].iter().find(|m| {
                m["role"] == "assistant" && m["text"].as_str().is_some_and(|s| !s.is_empty())
            })
        {
            assert_eq!(reply["provider"], "openai-codex");
            let jobs = request(&router, &route, None).await;
            assert_eq!(jobs["tasks"][0]["status"]["code"], 0);
            assert_eq!(
                fs::read_to_string(jobs["tasks"][0]["output_file"].as_str().unwrap()).unwrap(),
                "verified"
            );
            println!(
                "Signed-in GPT acknowledged task {} after exit 0: {}",
                task["task_id"], reply["text"]
            );
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("Timed out waiting for the subscription chat to acknowledge task completion");
}

#[tokio::test]
async fn removing_a_pi_connection_preserves_its_shared_account() {
    const TEST: &str = "removing_a_pi_connection_preserves_its_shared_account";
    let Some(folder) = std::env::var_os("TILLER_TEST_SHARED_ACCOUNT_DIR") else {
        let folder = tempfile::tempdir().unwrap();
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST])
            .env("TILLER_TEST_SHARED_ACCOUNT_DIR", folder.path())
            .env("TILLER_SLACK_MCP_CLIENT_ID", "fixture-public-id")
            .env("PI_CODING_AGENT_DIR", folder.path().join("pi-profile"))
            .status()
            .unwrap();
        assert!(status.success());
        return;
    };
    let folder = std::path::PathBuf::from(folder);
    let node = folder.join("probe");
    fs::write(
        &node,
        r#"#!/bin/sh
test "$PI_CODING_AGENT_DIR" = "${0%/*}/pi-profile" || exit 1
if [ "$2" = login ]; then
  if [ "$3" = slack ]; then
    grep -q fixture-public-id "$TILLER_MCP_OPERATION/mcp.json" || exit 1
    exit 81
  fi
  exit 85
fi
if [ "$2" = logout ]; then touch "${0%/*}/logout"; exit 1; fi
printf '%s\n' '{"servers":[{"state":"connected","tools":["read"]}]}'
"#,
    )
    .unwrap();
    fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).unwrap();
    let router = Runner::open_with_pi(
        &folder.join("state"),
        ORIGIN.into(),
        Some(PiRuntime {
            node: node.clone(),
            cli: node.clone(),
            sdk: node.clone(),
            claude_bridge: node,
        }),
    )
    .unwrap()
    .router();
    request(&router,"/api/connectors",Some(json!({"name":"shared","url":"https://local.example/mcp","type":"http","piAccount":true}))).await;
    request(&router,"/api/connectors",Some(json!({"name":"slack","url":"https://mcp.slack.com/mcp","type":"http","piAccount":true}))).await;
    for (name, reason) in [("slack", "registered app"), ("shared", "could not reach")] {
        let endpoint = format!("/api/connectors/server/{name}");
        request(&router, &endpoint, Some(json!({"action":"login"}))).await;
        let catalog = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let catalog = request(&router, "/api/connectors", None).await;
                if catalog["sign_in"][name]["pending"] != true {
                    break catalog;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert!(
            catalog["sign_in"][name]["error"]
                .as_str()
                .unwrap()
                .contains(reason)
        );
        assert_eq!(
            catalog["servers"]["slack"]["oauth"]["clientId"],
            "fixture-public-id"
        );
    }
    let route = "/api/connectors/server/shared";
    let probe = request(&router, route, Some(json!({"action":"inspect"}))).await;
    assert_eq!(probe["state"], "connected");
    request(&router, route, Some(json!({"action":"remove"}))).await;
    assert!(!folder.join("logout").exists());
    assert!(
        request(&router, "/api/connectors", None).await["servers"]
            .get("shared")
            .is_none()
    );
}

#[tokio::test]
#[ignore = "Uses the signed-in ChatGPT subscription"]
async fn subscription_direct_chat_edits_and_resumes_without_a_run() {
    let (_folder, project, router, pid) = subscription_project().await;
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":pid,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let marker = format!("Hello {}", std::process::id());
    let first = format!(
        "Create hello-world.html in this project with exactly {marker} inside an h1. Read it back to verify."
    );
    for (turn, prompt) in [
        first.as_str(),
        "Now change that heading to h2 and preserve the exact text. Verify it.",
    ]
    .iter()
    .enumerate()
    {
        let result = request(&router, &format!("/api/chats/{id}/messages"), Some(json!({"text":prompt,"chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"direct"}))).await;
        assert_eq!(result["accepted"], true);
        tokio::time::timeout(Duration::from_secs(185), async {
            loop {
                let state = request(&router, "/api/state", None).await;
                assert!(
                    state["runs"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .all(|r| r["chat_id"] != id)
                );
                let chat = state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|c| c["id"] == id)
                    .unwrap();
                if chat["busy"] == false {
                    let last = chat["messages"].as_array().unwrap().last().unwrap();
                    assert_eq!(last["speaker"], "GPT", "{}", last["text"]);
                    break;
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        })
        .await
        .unwrap();
        let heading = turn + 1;
        assert!(
            fs::read_to_string(project.join("hello-world.html"))
                .unwrap()
                .contains(&format!("<h{heading}>{marker}</h{heading}>"))
        );
    }
}

#[tokio::test]
#[ignore = "Uses a signed-in ChatGPT subscription and bundled Pi"]
async fn managed_terminal_and_desktop_share_native_history() {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (profile, cwd, router, project) = subscription_project().await;
    let state = profile.path().join("state");
    let registry = tiller_native_sessions::Registry::at(&state);
    let session = registry.create(&cwd).unwrap();
    let id = &session.id;
    request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"native_session":id,"model":"GPT"})),
    )
    .await;
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let engine = tiller_providers::Engine::new(
        state,
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(pi);
    let mut terminal = engine
        .terminal_session_resolved(&cwd, id, "GPT", true, None)
        .await
        .unwrap();
    let mut child = terminal
        .args(["--mode", "rpc"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    let marker = format!("Hello Tiller {}", std::process::id());
    let frame = json!({"id":"first","type":"prompt","message":format!("Remember this exact heading for my page: {marker}. Acknowledge briefly.")});
    input
        .write_all(format!("{frame}\n").as_bytes())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(180), async {
        loop {
            let line = output
                .next_line()
                .await
                .unwrap()
                .expect("terminal RPC closed before settling");
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if event["type"] == "response" && event["success"] == false {
                panic!("terminal prompt failed: {}", event["error"])
            }
            if event["type"] == "agent_settled" {
                break;
            }
        }
    })
    .await
    .unwrap();
    let native = format!("/api/v1/projects/{project}/sessions/{id}");
    let view = request(&router, &native, None).await;
    assert_eq!(view["owner"]["surface"], "terminal");
    let first = view["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "user")
        .unwrap()["entry"]
        .clone();
    let message = json!({"text":"I confirm the task and authorize the edit now. Create hello-world.html in the open project with the exact heading I gave you above inside an h1. The acceptance check is to read back this file and compare the heading. Implement immediately.","chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"direct"});
    assert_eq!(
        call(
            &router,
            &format!("/api/chats/{id}/messages"),
            Some(message.clone())
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    request(
        &router,
        &format!("{native}/release"),
        Some(json!({"epoch":view["owner"]["epoch"]})),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(12), child.wait())
        .await
        .expect("writer should release after settlement")
        .unwrap();
    request(&router, &format!("/api/chats/{id}/messages"), Some(message)).await;
    tokio::time::timeout(Duration::from_secs(180), async {
        loop {
            let view = request(&router, &native, None).await;
            if view["entries"].as_array().unwrap().iter().any(|e| {
                e["role"] == "toolResult"
                    && e["text"]
                        .as_str()
                        .is_some_and(|s| s.contains("Tiller verified hello-world.html"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    })
    .await
    .unwrap();
    let contents = fs::read_to_string(cwd.join("hello-world.html")).unwrap();
    assert!(contents.contains(&format!("<h1>{marker}</h1>")));
    let view = request(&router, &native, None).await;
    assert!(
        view["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["entry"] == first)
    );
    assert!(
        request(&router, "/api/state", None).await["runs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let app = request(&router, "/api/state", None).await;
            if app["chats"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["id"] == *id && c["busy"] == false)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .unwrap();
    let mut parent = id.to_owned();
    for _ in 0..2 {
        let fork = request(
            &router,
            &format!("/api/chats/{parent}/context/history"),
            Some(json!({"action":"fork","entry":first})),
        )
        .await;
        parent = fork["chat"]["id"].as_str().unwrap().to_owned();
        let branch = request(
            &router,
            &format!("/api/v1/projects/{project}/sessions/{parent}"),
            None,
        )
        .await;
        assert!(
            branch["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["entry"] == first && e["inherited_from"] == *id),
            "A nested fork must link back to the original Pi entry"
        );
    }
}

#[tokio::test]
#[ignore = "uses a signed-in local GPT subscription"]
async fn native_review_denial_keeps_project_bytes_and_pi_evidence() {
    let (_folder, cwd, router, project) = subscription_project().await;
    let target = cwd.join("review-me.txt");
    fs::write(&target, "original\n").unwrap();
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let native = format!("/api/v1/projects/{project}/sessions/{id}");
    request(&router, &format!("/api/chats/{id}/messages"), Some(json!({
        "text":"Use the write tool once to replace review-me.txt with the single word changed. If I deny the change, stop.",
        "chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"review"
    }))).await;
    tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let state = request(&router, &native, None).await;
            if let Some(proposal) = state["approvals"].as_array().unwrap().first() {
                assert_eq!(fs::read(&target).unwrap(), b"original\n");
                assert_eq!(proposal["path"], "review-me.txt");
                let edit = proposal["id"].as_str().unwrap();
                request(
                    &router,
                    &format!("{native}/edits/{edit}"),
                    Some(json!({"approved":false,"epoch":proposal["epoch"]})),
                )
                .await;
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        loop {
            let state = request(&router, &native, None).await;
            if state["entries"].as_array().unwrap().iter().any(|e| {
                e["role"] == "toolResult"
                    && e["error"] == true
                    && e["text"].as_str().is_some_and(|t| {
                        t.to_lowercase().contains("denied") || t.to_lowercase().contains("refused")
                    })
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    })
    .await
    .expect("Pi must record the denied attempt");
    assert_eq!(fs::read(&target).unwrap(), b"original\n");
}

#[tokio::test]
#[ignore = "uses both local subscription sign-ins"]
async fn native_gpt_to_claude_handoff_retains_the_original_entry() {
    let (_folder, _cwd, router, project) = subscription_project().await;
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let native = format!("/api/v1/projects/{project}/sessions/{id}");
    let unique = format!(
        "Juniper-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let mut anchor = None;
    for (model, prompt, provider) in [
        (
            "GPT",
            format!(
                "Remember this label for my next message: {unique}. Reply with the label only."
            ),
            "openai-codex",
        ),
        (
            "Claude",
            "What was the exact label I gave you in this chat? Reply with the label only.".into(),
            "claude-code-cli",
        ),
    ] {
        request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":prompt,"chat_model":model,"run_model":model,"mode":"Build","delivery":"direct","manual":false,"auto":true}))).await;
        tokio::time::timeout(Duration::from_secs(150), async {
            loop {
                let view = request(&router, &native, None).await;
                let rows = view["entries"].as_array().unwrap();
                if let Some(row) = rows.iter().find(|e| {
                    e["provider"] == provider
                        && e["text"].as_str().is_some_and(|v| v.contains(&unique))
                }) {
                    if let Some(entry) = &anchor {
                        assert!(rows.iter().any(|e| &e["entry"] == entry));
                    }
                    anchor.get_or_insert_with(|| row["entry"].clone());
                    let ws = request(&router, "/api/state", None).await;
                    if ws["chats"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|c| c["id"] == id)
                        .unwrap()["busy"]
                        == false
                    {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        })
        .await
        .expect("subscription handoff must preserve the label");
    }
}

/// Hold the real project command at a file barrier until the other client owns the session.
#[tokio::test]
#[ignore = "uses the local GPT subscription for four turns"]
async fn native_task_wake_crosses_between_terminal_and_desktop_in_both_directions() {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let (profile, cwd, router, project) = subscription_project().await;
    let state = profile.path().join("state");
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let engine = tiller_providers::Engine::new(
        state.clone(),
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(pi);
    let registry = tiller_native_sessions::Registry::at(&state);
    for starts_in_terminal in [true, false] {
        let barrier = if starts_in_terminal {
            "desktop-ready"
        } else {
            "terminal-ready"
        };
        fs::write(cwd.join(barrier), "").unwrap();
        let script = format!(
            "timeout 90 sh -c 'while [ ! -s {barrier} ]; do sleep 1; done; printf verified'"
        );
        let prompt = format!(
            "Launch exactly this command via background_start: {script}. Immediately acknowledge launch and end this turn. When the completion notification arrives report the exit code."
        );
        let chat = request(
            &router,
            "/api/chats",
            Some(json!({"project_id":project,"model":"GPT"})),
        )
        .await;
        let id = chat["id"].as_str().unwrap();
        let native = format!("/api/v1/projects/{project}/sessions/{id}");
        let start_terminal = || async {
            let mut cmd = engine
                .terminal_session_resolved(&cwd, id, "GPT", true, None)
                .await
                .unwrap();
            cmd.args(["--mode", "rpc"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit())
                .kill_on_drop(true)
                .spawn()
                .unwrap()
        };
        let mut terminal = None;
        if starts_in_terminal {
            let mut worker = start_terminal().await;
            worker
                .stdin
                .as_mut()
                .unwrap()
                .write_all(format!("{}\n", json!({"type":"prompt","message":prompt})).as_bytes())
                .await
                .unwrap();
            terminal = Some(worker);
        } else {
            request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":prompt,"chat_model":"GPT","run_model":"GPT","delivery":"direct","mode":"Build","auto":true,"manual":false}))).await;
        }
        tokio::time::timeout(Duration::from_secs(180), async {
            let task = loop {
                let board = request(&router, &format!("/api/chats/{id}/background"), None).await;
                if let Some(job) = board["tasks"].as_array().unwrap().first() {
                    break job["task_id"].as_str().unwrap().to_owned();
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            };
            let target = if starts_in_terminal {
                "desktop"
            } else {
                "terminal"
            };
            if let Some(owner) = registry.owner(id).unwrap() {
                registry
                    .request_release(id, owner["epoch"].as_str().unwrap(), target)
                    .unwrap();
                while registry.owner(id).unwrap().is_some() {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
            if starts_in_terminal {
                terminal.as_mut().unwrap().wait().await.unwrap();
                request(&router, &format!("{native}/activate"), Some(json!({}))).await;
            } else {
                terminal = Some(start_terminal().await);
                while registry.owner(id).unwrap().is_none() {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
            fs::write(cwd.join(barrier), "ready").unwrap();
            let key = format!("background:{task}");
            loop {
                let view = request(&router, &native, None).await;
                let entries = view["entries"].as_array().unwrap();
                let wakes: Vec<_> = entries
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| e["delivery_key"] == key)
                    .collect();
                assert!(wakes.len() <= 1, "Duplicate wake after changing owners");
                if let Some((position, _)) = wakes.first()
                    && entries[position + 1..].iter().any(|e| {
                        e["role"] == "assistant"
                            && e["text"].as_str().is_some_and(|t| !t.is_empty())
                    })
                {
                    let board =
                        request(&router, &format!("/api/chats/{id}/background"), None).await;
                    let job = &board["tasks"][0];
                    assert_eq!(job["status"]["code"], 0);
                    assert_eq!(
                        fs::read_to_string(job["output_file"].as_str().unwrap()).unwrap(),
                        "verified"
                    );
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        })
        .await
        .expect("the same session must acknowledge its task after ownership changes");
        if let Some(mut worker) = terminal {
            let _ = worker.kill().await;
        }
    }
}

#[tokio::test]
#[ignore = "uses GPT and Claude subscription sessions"]
async fn native_directory_question_wakes_claude_and_returns_to_gpt() {
    let (_folder, _cwd, router, project) = subscription_project().await;
    let sender = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let recipient = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"Claude"})),
    )
    .await;
    let (from, to) = (
        sender["id"].as_str().unwrap(),
        recipient["id"].as_str().unwrap(),
    );
    let mail=request(&router,&format!("/api/chats/{from}/ask"),Some(json!({"chat_id":to,"question":"Reply with the phrase juniper receipt.","notify_when_idle":true}))).await;
    let key = mail["exchange_id"].as_str().unwrap();
    tokio::time::timeout(Duration::from_secs(150), async {
        loop {
            let inbox = request(&router, &format!("/api/v1/projects/{project}/mail"), None).await;
            let letter = inbox["messages"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["id"] == key)
                .unwrap();
            assert_eq!(letter["from"], from);
            assert_eq!(letter["to"], to);
            let state = request(
                &router,
                &format!("/api/v1/projects/{project}/sessions/{from}"),
                None,
            )
            .await;
            let entries = state["entries"].as_array().unwrap();
            let received = |prefix: &str| {
                entries
                    .iter()
                    .filter(|m| m["delivery_key"] == format!("{prefix}:{key}"))
                    .count()
            };
            if letter["reply"]
                .as_str()
                .is_some_and(|s| s.to_lowercase().contains("juniper receipt"))
                && received("reply") == 1
                && received("idle") == 1
                && entries.iter().any(|e| e["provider"] == "openai-codex")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("the reply and one idle receipt must reach the sender");
}

#[tokio::test]
async fn managed_lanes_freeze_resume_and_stop_their_own_watchers() {
    let (_profile, _cwd, router, project) = subscription_project().await;
    let manager = request(&router, "/api/chats", Some(json!({"project_id":project}))).await;
    let manager = manager["id"].as_str().unwrap();
    request(
        &router,
        &format!("/api/chats/{manager}"),
        Some(json!({"action":"role","role":"Manager"})),
    )
    .await;
    let mut lanes = Vec::new();
    for _ in 0..5 {
        let chat = request(&router, "/api/chats", Some(json!({"project_id":project}))).await;
        let lane = chat["id"].as_str().unwrap().to_owned();
        request(
            &router,
            &format!("/api/chats/{lane}"),
            Some(json!({"action":"role","role":"Lane"})),
        )
        .await;
        lanes.push(lane);
    }
    let board = request(&router, "/api/v1/command-center", None).await;
    assert_eq!(
        board["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["project_id"] == project && s["role"] == "Lane")
            .count(),
        5
    );
    let operation = |action: &str| json!({"action":action});
    request(
        &router,
        "/api/operations",
        Some(json!({"action":"freeze","reason":"test freeze","minutes":120})),
    )
    .await;
    let watch = json!({"action":"watch","path":"watch-for-me.txt","timeout_seconds":95,"interval_seconds":1});
    let blocked = call(
        &router,
        &format!("/api/chats/{}/background", lanes[0]),
        Some(watch.clone()),
    )
    .await;
    assert!(!blocked.0.is_success());
    assert!(blocked.1["error"].as_str().unwrap().contains("test freeze"));
    // This disposable repository has no remote. After the lift, the request must
    // reach repository validation without contacting a provider or pushing a ref.
    let push_route = format!("/api/projects/{project}/release-push");
    let push = json!({"repository":"local/fixture","branch":"test","head":"unused","target":"main","target_head":"unused"});
    let frozen = call(&router, &push_route, Some(push.clone())).await;
    assert_eq!(frozen.0, StatusCode::CONFLICT);
    assert!(frozen.1["error"].as_str().unwrap().contains("test freeze"));
    request(&router, "/api/operations", Some(operation("lift"))).await;
    let lifted = call(&router, &push_route, Some(push)).await;
    assert_eq!(lifted.0, StatusCode::CONFLICT);
    assert!(!lifted.1["error"].as_str().unwrap().contains("freeze"));
    for lane in &lanes {
        request(
            &router,
            &format!("/api/chats/{lane}/background"),
            Some(watch.clone()),
        )
        .await;
    }
    let board = tokio::time::timeout(
        Duration::from_secs(60),
        request(&router, "/api/operations", Some(operation("stop_all"))),
    )
    .await
    .unwrap();
    let receipts = board["last_stop"].as_array().unwrap();
    let memory = request(
        &router,
        &format!("/api/chats/{manager}/continuity"),
        Some(json!({"action":"list"})),
    )
    .await;
    for lane in &lanes {
        assert!(
            memory["handovers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["source"] == *lane && h["reason"] == "Workspace stop")
        );
        let row = receipts.iter().find(|r| r["chat"] == *lane).unwrap();
        assert_eq!(row["errors"], json!([]));
        assert_eq!(row["tasks"][0]["stopped"], true);
    }
}

#[tokio::test]
#[ignore = "uses GPT and the original say/hear shell scripts in a temporary project"]
async fn native_manager_reads_external_script_and_replies_through_hear() {
    let source = std::path::PathBuf::from(
        std::env::var_os("TILLER_COMMS_FIXTURE")
            .expect("Directory containing the reference say.sh and hear.sh"),
    );
    let (_profile, cwd, router, project) = subscription_project().await;
    let scripts = cwd.join("tasks/_tooling/comms");
    fs::create_dir_all(&scripts).unwrap();
    fs::create_dir_all(cwd.join("tasks/active/_SPRINT48-COMMS")).unwrap();
    for name in ["say.sh", "hear.sh"] {
        fs::copy(source.join(name), scripts.join(name)).unwrap();
    }
    assert!(
        Command::new(scripts.join("say.sh"))
            .args(["CM", "MGR", "DONE", "SD-1", "Sandbox bridge receipt"])
            .current_dir(&cwd)
            .status()
            .unwrap()
            .success()
    );
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    request(
        &router,
        &format!("/api/chats/{id}"),
        Some(json!({"action":"role","role":"Manager"})),
    )
    .await;
    request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"direct","text":"In this temporary project's local agent channel, read the latest CM message using external_inbox. Reply once using external_reply to CM, kind ANSWER, ticket SD-1, exact text 'Bridge verified'. End the turn."}))).await;
    tokio::time::timeout(Duration::from_secs(150), async {
        loop {
            let output = Command::new(scripts.join("hear.sh"))
                .args(["CM", "--peek"])
                .current_dir(&cwd)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            if String::from_utf8_lossy(&output.stdout)
                .contains("MGR -> CM | ANSWER | SD-1 | Bridge verified")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("manager reply must reach the external worker");
    let hear = || {
        Command::new(scripts.join("hear.sh"))
            .arg("CM")
            .current_dir(&cwd)
            .output()
            .unwrap()
    };
    assert!(String::from_utf8_lossy(&hear().stdout).contains("Bridge verified"));
    assert!(!String::from_utf8_lossy(&hear().stdout).contains("Bridge verified"));
}

#[test]
fn managed_pi_lifecycle_preserves_order_across_compaction_stop_retry_and_takeover() {
    run_managed_chat_fixture(
        "managed_pi_lifecycle_preserves_order_across_compaction_stop_retry_and_takeover",
        ManagedFixture::Lifecycle,
    );
}

async fn managed_lifecycle_fixture(router: &Router, root: &std::path::Path) {
    let cwd = root.join("compaction-project");
    fs::create_dir(&cwd).unwrap();
    fs::write(cwd.join("retry.txt"), "wait\n").unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":cwd}))).await;
    let project = project["id"].as_str().unwrap();
    let mut options = request(router, "/api/settings/pi/runtime", None).await["overrides"].clone();
    options["compaction"] = json!({"enabled":false,"keepRecentTokens":16});
    request(router, "/api/settings/pi/runtime", Some(options)).await;
    let chat = request(
        router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let route = format!("/api/chats/{id}/schedules");
    let job=request(router,&route,Some(json!({"action":"create","prompt":"Summarize this test project.","timezone":"UTC","cron":"23 9 * * *","recurring":true,"expires_after_days":7}))).await;
    let original = job["jobs"][0]["id"].clone();
    for prompt in [
        "We are documenting a garden. Remember three plants: purple iris, thyme, and yellow daffodil. Acknowledge briefly.",
        "What three plants are we documenting? List them.",
    ] {
        request(router,&format!("/api/chats/{id}/messages"),Some(json!({"text":prompt,"chat_model":"GPT","run_model":"GPT","mode":"Build","delivery":"direct","manual":false,"auto":true}))).await;
        tokio::time::timeout(Duration::from_secs(100), async {
            loop {
                let w = request(router, "/api/state", None).await;
                if w["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|c| c["id"] == id)
                    .unwrap()["busy"]
                    == false
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        })
        .await
        .unwrap();
    }
    request(
        router,
        &format!("/api/chats/{id}/context/compact"),
        Some(json!({"instructions":"Keep the list of plants and next work."})),
    )
    .await;
    let state = root.join("tiller-state");
    let registry = tiller_native_sessions::Registry::at(&state);
    tokio::time::timeout(Duration::from_secs(150), async {
        loop {
            let entries = registry.entries(id).unwrap();
            if entries.iter().any(|e| e["type"] == "compaction") {
                let evidence = fs::read_to_string(state.join("activity.jsonl")).unwrap();
                if evidence
                    .lines()
                    .filter(|l| l.contains("lifecycle_checkpoint") && l.contains(id))
                    .count()
                    >= 2
                {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
    })
    .await
    .expect("Pi must persist compaction and the extension must reconcile the durable registry");
    let after = request(router, &route, None).await;
    assert_eq!(after["jobs"].as_array().unwrap().len(), 1);
    assert_eq!(after["jobs"][0]["id"], original);
    let compacted = registry.entries(id).unwrap();
    let compact_entry = compacted
        .iter()
        .find(|entry| entry["type"] == "compaction")
        .unwrap();
    assert!(
        compact_entry["summary"]
            .as_str()
            .is_some_and(|text| text.contains("Compacted fixture")),
        "{compact_entry}"
    );
    let prior_users = compacted
        .iter()
        .filter(|entry| entry["message"]["role"] == "user")
        .map(|entry| entry["id"].clone())
        .collect::<Vec<_>>();
    assert_eq!(prior_users.len(), 2);
    let live = format!("/api/v1/projects/{project}/sessions/{id}");
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &live, None).await;
            let workspace = request(router, "/api/state", None).await;
            if history["owner"].is_null()
                && workspace["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|chat| chat["id"] == id && chat["busy"] == false)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("Pi did not release the compaction writer");
    request(
        router,
        &format!("/api/chats/{id}/messages"),
        Some(json!({
            "text":"Read the compacted fixture.","chat_model":"GPT","run_model":"GPT",
            "mode":"Build","delivery":"direct","auto":true,"manual":false
        })),
    )
    .await;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let history = request(router, &live, None).await;
            let workspace = request(router, "/api/state", None).await;
            if history["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["text"] == "Resumed the compacted conversation.")
                && workspace["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|chat| chat["id"] == id && chat["busy"] == false)
            {
                let users = registry
                    .entries(id)
                    .unwrap()
                    .into_iter()
                    .filter(|entry| entry["message"]["role"] == "user")
                    .map(|entry| entry["id"].clone())
                    .collect::<Vec<_>>();
                assert_eq!(&users[..2], prior_users.as_slice());
                assert_eq!(users.len(), 3);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("Pi did not resume the compacted history");

    let messages = format!("/api/chats/{id}/messages");
    let prompt = "Run the stop and retry fixture.";
    request(
        router,
        &messages,
        Some(json!({
            "text":prompt,"chat_model":"GPT","run_model":"GPT",
            "mode":"Build","delivery":"direct","auto":true,"manual":false
        })),
    )
    .await;
    let (old_epoch, old_turn) = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &live, None).await;
            if history["stopTurnId"].is_string()
                && history["owner"]["active_tools"]
                    .as_array()
                    .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "bash"))
            {
                break (
                    history["owner"]["epoch"].clone(),
                    history["stopTurnId"].clone(),
                );
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("Pi did not start the command to stop");
    let stop = format!("{live}/stop");
    assert_eq!(
        call(
            router,
            &stop,
            Some(json!({"epoch":old_epoch,"turn_id":"stale-turn"}))
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        request(
            router,
            &stop,
            Some(json!({"epoch":old_epoch,"turn_id":old_turn}))
        )
        .await["requested"],
        true
    );
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &live, None).await;
            let workspace = request(router, "/api/state", None).await;
            if history["owner"].is_null()
                && workspace["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|chat| chat["id"] == id && chat["busy"] == false)
            {
                let results = history["entries"].as_array().unwrap();
                assert!(
                    results
                        .iter()
                        .any(|entry| entry["tool"] == "bash" && entry["error"] == true),
                    "{history}"
                );
                assert!(
                    !results
                        .iter()
                        .any(|entry| entry["text"] == "The retried command completed."),
                    "{history}"
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("The stopped command did not release its writer");
    let (retry_status, _) = call(
        router,
        &format!("/api/chats/{id}/reply"),
        Some(json!({"action":"retry","model":"GPT"})),
    )
    .await;
    if !retry_status.is_success() {
        let state = request(router, "/api/state", None).await;
        let row = state["chats"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap();
        let entries = registry.entries(id).unwrap();
        let pending = &row["pending_attempt"];
        let inputs: Vec<_> = entries
            .iter()
            .filter(|entry| {
                entry["message"]["role"] == "user"
                    && entry["message"]["tillerRequestId"] == pending["request_id"]
                    && entry["message"]["tillerAttemptId"] == pending["dispatch_id"]
            })
            .collect();
        let ancestry = if let [input] = inputs.as_slice() {
            let input_id = input["id"].as_str();
            entries
                .iter()
                .filter(|entry| entry["message"]["stopReason"] == "aborted")
                .any(|entry| {
                    let mut parent = entry["parentId"].as_str();
                    for _ in 0..entries.len() {
                        if parent.is_none() {
                            break;
                        }
                        if parent == input_id {
                            return true;
                        }
                        let Some(next) = entries
                            .iter()
                            .find(|candidate| candidate["id"].as_str() == parent)
                        else {
                            break;
                        };
                        if next["message"]["role"] == "user" {
                            break;
                        }
                        parent = next["parentId"].as_str();
                    }
                    false
                })
        } else {
            false
        };
        panic!(
            "Native Stop retry failed: status={retry_status} pending={} stop_recorded={} cleanup_confirmed={} receipts={} aborted_entries={} tagged_inputs={} matching_ancestry={}",
            row["pending_attempt"].is_object(),
            row["pending_attempt"]["stop_operation_id"].is_string(),
            row["pending_attempt"]["local_cleanup_verified"] == true,
            row["attempt_settlements"].as_array().map_or(0, Vec::len),
            entries
                .iter()
                .filter(|entry| entry["message"]["stopReason"] == "aborted")
                .count(),
            inputs.len(),
            ancestry
        );
    }
    let retry_epoch = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &live, None).await;
            if history["owner"]["active_tools"]
                .as_array()
                .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == "bash"))
            {
                assert_ne!(history["owner"]["epoch"], old_epoch);
                break history["owner"]["epoch"].as_str().unwrap().to_owned();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("Pi did not start the retried command");
    assert_eq!(
        call(router, &stop, Some(json!({"epoch":old_epoch})))
            .await
            .0,
        StatusCode::CONFLICT
    );
    registry
        .request_release(id, &retry_epoch, "terminal")
        .unwrap();
    let owner = registry
        .owner(id)
        .unwrap()
        .expect("The working desktop still owns Pi");
    assert_eq!(owner["epoch"], retry_epoch);
    fs::write(cwd.join("retry.txt"), "go\n").unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let history = request(router, &live, None).await;
            let entries = history["entries"].as_array().unwrap();
            if history["owner"].is_null()
                && entries
                    .iter()
                    .any(|entry| entry["text"] == "The retried command completed.")
            {
                let commands = entries
                    .iter()
                    .filter(|entry| entry["tool"] == "bash")
                    .map(|entry| entry["error"].clone())
                    .collect::<Vec<_>>();
                assert_eq!(commands, [json!(true), json!(false)], "{history}");
                assert_eq!(
                    entries
                        .iter()
                        .filter(|entry| entry["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("FIXTURE_BASH_COMPLETED")))
                        .count(),
                    1
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("The retried command did not finish");
    let before_takeover = registry.entries(id).unwrap();
    let mut installed = tiller_desktop::install_pi(&state).unwrap();
    installed.claude_bridge = root.join("fixture-provider.mjs");
    let engine = tiller_providers::Engine::new(
        state,
        tiller_server::claude_executable(),
        installed.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(installed);
    let terminal = engine
        .terminal_session_resolved(&cwd, id, "GPT", true, None)
        .await
        .unwrap();
    assert_terminal_takeover(terminal, router, &live, &retry_epoch).await;
    let after_takeover = registry.entries(id).unwrap();
    assert_eq!(
        &after_takeover[..before_takeover.len()],
        before_takeover.as_slice()
    );
    assert_eq!(
        after_takeover
            .iter()
            .filter(|entry| entry["message"]["role"] == "user"
                && entry["message"]["content"]
                    .to_string()
                    .contains("Continue after taking ownership"))
            .count(),
        1
    );
}

async fn terminal_live_fixture(root: &std::path::Path, router: &Router, pi: &PiRuntime) {
    for (model, interactive) in [("GPT", false), ("Claude", false), ("GPT", true)] {
        let _ = fs::remove_file(root.join("terminal-answer-release"));
        terminal_live_case(root, router, pi, model, interactive).await;
    }
}

async fn terminal_live_case(
    root: &std::path::Path,
    router: &Router,
    pi: &PiRuntime,
    model: &str,
    interactive: bool,
) {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let folder = root.join(format!("terminal-live-project-{model}-{interactive}"));
    fs::create_dir(&folder).unwrap();
    let project = request(router, "/api/projects", Some(json!({"path":folder}))).await;
    let project = project["id"].as_str().unwrap();
    let (chat_id, run_id) = if model == "GPT" && !interactive {
        let started = request(
            router,
            &format!("/api/projects/{project}/runs"),
            Some(
                json!({"task":"Seed the terminal fixture","model":model,"permission":"allow_all"}),
            ),
        )
        .await;
        let run = started["runId"].as_str().unwrap().to_owned();
        let chat = started["chatId"].as_str().unwrap().to_owned();
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                let workbench = request(router, "/api/state", None).await;
                let row = workbench["runs"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|row| row["id"] == run)
                    .unwrap();
                if !matches!(
                    row["status"].as_str(),
                    Some("Queued" | "Running" | "Checking")
                ) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("the initial project run did not settle");
        (chat, Some(run))
    } else {
        let chat = request(
            router,
            "/api/chats",
            Some(json!({"project_id":project,"model":model})),
        )
        .await;
        (chat["id"].as_str().unwrap().to_owned(), None)
    };
    let id = chat_id.as_str();
    let engine = tiller_providers::Engine::new(
        root.join("tiller-state"),
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(PiRuntime {
        node: pi.node.clone(),
        cli: pi.cli.clone(),
        sdk: pi.sdk.clone(),
        claude_bridge: pi.claude_bridge.clone(),
    });
    fs::write(root.join("tiller-state/provider-assets/connect.mjs"),"if(process.argv[2]!=='status')process.exit(42);console.log(JSON.stringify({connected:true}));\n").unwrap();
    let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
    if let Some(owner) = registry.owner(id).unwrap() {
        if let Some(epoch) = owner["epoch"].as_str() {
            registry.request_release(id, epoch, "terminal").unwrap();
        }
        tokio::time::timeout(Duration::from_secs(20), async {
            while registry.owner(id).unwrap().is_some() {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("desktop Pi did not release the session");
    }
    let mut cmd = engine
        .terminal_session_resolved(&folder, id, model, true, None)
        .await
        .unwrap();
    let mut child = if interactive {
        // A private PTY exercises Pi's actual interactive mode without touching the user's mouse or display.
        fn shell_quote(value: &std::ffi::OsStr) -> String {
            format!("'{}'", value.to_string_lossy().replace('\'', "'\\''"))
        }
        let spec = cmd.as_std();
        let mut words = std::iter::once(spec.get_program())
            .chain(spec.get_args())
            .map(shell_quote)
            .collect::<Vec<_>>();
        words.push(shell_quote(std::ffi::OsStr::new(
            "Run the terminal live fixture",
        )));
        let line = format!("stty rows 30 cols 100; exec {}", words.join(" "));
        let mut terminal = tokio::process::Command::new("/usr/bin/script");
        terminal
            .args(["-q", "-e", "-c", &line, "/dev/null"])
            .current_dir(&folder)
            .env("TERM", "xterm-256color");
        for (key, value) in spec.get_envs() {
            if let Some(value) = value {
                terminal.env(key, value);
            } else {
                terminal.env_remove(key);
            }
        }
        // Interactive Pi downloads ripgrep into its fresh agent folder before it runs its first message, and the fixture
        // waits 30 s for that message's step. A slow download failed the test (9 Dec, captured screen: "ripgrep not found.
        // Downloading..." with the message never sent). The fixture runs offline; it needs no network.
        terminal.env("PI_OFFLINE", "1");
        terminal
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .unwrap()
    } else {
        cmd.args(["--mode", "rpc"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .unwrap()
    };
    if !interactive {
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"{\"type\":\"prompt\",\"message\":\"Run the terminal live fixture\"}\n")
            .await
            .unwrap();
    }
    let live = format!("/api/chats/{id}/live");
    let running = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let view = request(router, &live, None).await;
            if view["steps"].as_array().is_some_and(|steps| {
                steps.iter().any(|s| {
                    s["tool"] == "bash"
                        && s["status"] == "running"
                        && s["summary"]
                            .as_str()
                            .is_some_and(|x| x.contains("TERMINAL_STARTED"))
                })
            }) {
                break view;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("terminal-owned Pi did not stream its running tool to Tiller");
    assert!(running["steps"].is_array());
    let owner = request(
        router,
        &format!("/api/v1/projects/{project}/sessions/{id}"),
        None,
    )
    .await["owner"]
        .clone();
    let mut forged = tokio::net::UnixStream::connect(root.join("tiller-state/native-v1/live.sock"))
        .await
        .unwrap();
    forged.write_all(format!("{}\n{}\n",json!({"v":1,"session":id,"epoch":owner["epoch"]}),json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"FORGED_EVENT"}})).as_bytes()).await.unwrap();
    let mut byte = [0u8; 1];
    use tokio::io::AsyncReadExt;
    let denied = tokio::time::timeout(Duration::from_secs(5), forged.read(&mut byte))
        .await
        .expect("forged connection was not rejected");
    assert!(
        matches!(denied, Ok(0) | Err(_)),
        "a different process must not write another Pi session's stream"
    );
    let after_forgery = request(router, &live, None).await;
    assert!(!after_forgery.to_string().contains("FORGED_EVENT"));
    let registry = tiller_native_sessions::Registry::at(&root.join("tiller-state"));
    let entries = registry.entries(id).unwrap();
    let marker = entries
        .iter()
        .find(|entry| entry["type"] == "custom" && entry["customType"] == "tiller.terminal-turn")
        .expect("Pi did not mark the terminal-owned turn");
    assert_eq!(marker["data"], json!({"version":1}));
    let workspace = request(router, "/api/state", None).await;
    let active_chat = workspace["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap();
    assert_eq!(active_chat["busy"], true);
    assert!(
        active_chat["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["speaker"] == "You" && m["text"] == "Run the terminal live fixture"),
        "{active_chat}"
    );
    if let Some(run) = &run_id {
        let solo = request(
            router,
            &format!("/api/projects/{project}/runs/{run}/conversation"),
            None,
        )
        .await;
        assert_eq!(solo["chatBusy"], true, "{solo}");
        assert!(
            solo["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "Run the terminal live fixture"),
            "{solo}"
        );
    }
    let (status, refusal)=call(router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Do not start a second writer","chat_model":model,"run_model":model,"mode":"Build","delivery":"direct","auto":true,"manual":false}))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        refusal["error"]
            .as_str()
            .is_some_and(|message| message.contains("terminal")),
        "{refusal}"
    );
    let completed = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let view = request(router, &live, None).await;
            if let Some(step) = view["steps"].as_array().and_then(|steps| {
                steps.iter().find(|s| {
                    s["tool"] == "bash"
                        && s["status"] == "ok"
                        && s["output"]
                            .as_str()
                            .is_some_and(|x| x.contains("TERMINAL_FINISHED"))
                })
            }) {
                assert_eq!(step["truncated"], true, "{step}");
                assert!(step["output"].as_str().unwrap().len() <= 8192);
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    if completed.is_err() {
        let view = request(router, &live, None).await;
        let summary=view["steps"].as_array().into_iter().flatten().map(|step|json!({"tool":step["tool"],"status":step["status"],"outputBytes":step["output"].as_str().map(str::len),"truncated":step["truncated"]})).collect::<Vec<_>>();
        panic!(
            "{model}: terminal tool output did not reach Tiller; steps={summary:?}; problem={}; provider_waiting={}",
            view["streamProblem"],
            root.join("terminal-tool-finished").exists()
        );
    }
    let ledger = fs::read_to_string(root.join("tiller-state/activity.jsonl")).unwrap_or_default();
    assert!(!ledger.contains("TERMINAL_FINISHED"));
    fs::write(root.join("terminal-answer-release"), "go").unwrap();
    let history = format!("/api/v1/projects/{project}/sessions/{id}");
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let state = request(router, &history, None).await;
            if state["entries"].as_array().is_some_and(|items| {
                items.iter().any(|e| {
                    e["text"] == "Terminal work complete."
                        && e["steps"].as_array().is_some_and(|steps| {
                            steps.iter().any(|s| {
                                s["output"]
                                    .as_str()
                                    .is_some_and(|x| x.contains("TERMINAL_FINISHED"))
                            })
                        })
                })
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("terminal history did not retain its completed work");
    if interactive {
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"/quit\r")
            .await
            .unwrap();
    }
    drop(child.stdin.take());
    assert!(
        pi_exits_within_10s(&mut child, "the terminal Pi after its input ended")
            .await
            .success()
    );
    let ended = request(router, &live, None).await;
    assert!(
        ended["steps"].as_array().is_some_and(Vec::is_empty),
        "the ended terminal writer must not leave a live stream: {ended}"
    );
    let workspace = request(router, "/api/state", None).await;
    let chat = workspace["chats"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == id)
        .unwrap();
    assert_eq!(chat["busy"], false);
    assert!(
        chat["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["speaker"] == "You" && m["text"] == "Run the terminal live fixture")
    );
    assert!(
        chat["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "Terminal work complete."
                && m["steps"]
                    .as_array()
                    .is_some_and(|steps| steps.iter().any(|s| s["output"]
                        .as_str()
                        .is_some_and(|x| x.contains("TERMINAL_FINISHED"))))),
        "{chat}"
    );
    if let Some(run) = &run_id {
        let solo = request(
            router,
            &format!("/api/projects/{project}/runs/{run}/conversation"),
            None,
        )
        .await;
        assert_eq!(solo["chatBusy"], false, "{solo}");
        assert!(
            solo["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "Terminal work complete."
                    && m["steps"]
                        .as_array()
                        .is_some_and(|steps| steps.iter().any(|s| s["output"]
                            .as_str()
                            .is_some_and(|x| x.contains("TERMINAL_FINISHED"))))),
            "{solo}"
        );
    }
    let stored = fs::read_to_string(root.join("tiller-state/state.json")).unwrap();
    assert!(!stored.contains("TERMINAL_FINISHED"));
    request(router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Continue from Tiller","chat_model":model,"run_model":model,"mode":"Build","delivery":"direct","auto":true,"manual":false}))).await;
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let workspace = request(router, "/api/state", None).await;
            let chat = workspace["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == id)
                .unwrap();
            if chat["busy"] == false
                && chat["messages"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|m| m["text"] == "Continued in Tiller.")
            {
                let messages = chat["messages"].as_array().unwrap();
                assert_eq!(
                    messages
                        .iter()
                        .filter(|m| m["text"] == "Run the terminal live fixture")
                        .count(),
                    1,
                    "{chat}"
                );
                let terminal_prompt = messages
                    .iter()
                    .position(|m| m["text"] == "Run the terminal live fixture")
                    .unwrap();
                let terminal_reply = messages
                    .iter()
                    .position(|m| m["text"] == "Terminal work complete." && m["steps"].is_array())
                    .unwrap();
                let desktop_prompt = messages
                    .iter()
                    .position(|m| m["text"] == "Continue from Tiller")
                    .unwrap();
                assert!(
                    terminal_prompt < terminal_reply && terminal_reply < desktop_prompt,
                    "Pi's terminal history must precede the Tiller continuation: {chat}"
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("Tiller did not continue the terminal's Pi conversation");
    let stored = fs::read_to_string(root.join("tiller-state/state.json")).unwrap();
    assert!(
        !stored.contains("Run the terminal live fixture"),
        "terminal prompts must remain in Pi history, not Tiller state"
    );
    assert!(
        !stored.contains("TERMINAL_FINISHED"),
        "terminal tool output must not be copied to Tiller state"
    );
}

async fn assert_terminal_takeover(
    mut terminal: tokio::process::Command,
    router: &Router,
    session: &str,
    previous_epoch: &str,
) {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let mut child = terminal
        .args(["--mode", "rpc"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    let frame =
        json!({"id":"takeover","type":"prompt","message":"Continue after taking ownership."});
    input
        .write_all(format!("{frame}\n").as_bytes())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let line = output
                .next_line()
                .await
                .unwrap()
                .expect("The terminal exited before settling");
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            assert!(
                event["type"] != "response" || event["success"] != false,
                "{event}"
            );
            if event["type"] == "agent_settled" {
                break;
            }
        }
    })
    .await
    .expect("The terminal did not settle after takeover");
    let history = request(router, session, None).await;
    assert_eq!(history["owner"]["surface"], "terminal");
    assert_ne!(history["owner"]["epoch"], previous_epoch);
    assert!(
        history["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["text"] == "The terminal continued the same native history."),
        "{history}"
    );
    drop(input);
    assert!(
        pi_exits_within_10s(
            &mut child,
            "the taken-over terminal Pi after its input ended"
        )
        .await
        .success()
    );
}

#[tokio::test]
#[ignore = "uses both subscription providers for the receiving permission check"]
async fn native_offline_review_lane_holds_peer_question_until_human_decision() {
    let (_profile, _cwd, router, project) = subscription_project().await;
    let source = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let dest = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"Claude"})),
    )
    .await;
    let (source, dest) = (source["id"].as_str().unwrap(), dest["id"].as_str().unwrap());
    let view = format!("/api/v1/projects/{project}/sessions/{dest}");
    let prompt = format!(
        "Use send_message to ask session {dest} which of oak and salmon is a tree. Ask exactly once, then finish your turn."
    );
    request(&router,&format!("/api/chats/{source}/messages"),Some(json!({"text":prompt,"chat_model":"GPT","run_model":"GPT","delivery":"direct","mode":"Build","manual":false,"auto":true}))).await;
    tokio::time::timeout(Duration::from_secs(130), async {
        let key = loop {
            let state = request(&router, &view, None).await;
            if let Some(item) = state["held"].as_array().unwrap().first() {
                assert!(
                    !state["entries"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|e| e["delivery_key"] == item["key"])
                );
                break item["key"].as_str().unwrap().to_owned();
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        };
        let src = format!("/api/v1/projects/{project}/sessions/{source}");
        loop {
            if request(&router, &src, None).await["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["delivery_key"] == format!("hold:{key}"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        request(
            &router,
            &format!("{view}/mail/{key}"),
            Some(json!({"approved":true})),
        )
        .await;
        loop {
            let inbox = request(&router, &format!("/api/v1/projects/{project}/mail"), None).await;
            if inbox["messages"].as_array().unwrap().iter().any(|m| {
                m["id"] == key
                    && m["reply"]
                        .as_str()
                        .is_some_and(|s| s.to_lowercase().contains("oak"))
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    })
    .await
    .expect("the sender should see the hold and the human-approved reply");
}

#[tokio::test]
#[ignore = "uses GPT to verify tool-layer redaction in a native session"]
async fn managed_reader_redacts_a_fixture_token_before_native_history() {
    let (profile, cwd, router, project) = subscription_project().await;
    let sample = format!("ghp_{}", "SyntheticFixtureOnly".repeat(3));
    fs::write(
        cwd.join("health.txt"),
        format!("deployment=canary\naccess_token={sample}\n"),
    )
    .unwrap();
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    request(&router,&format!("/api/chats/{id}/messages"),Some(json!({"text":"Use read on health.txt and tell me only the deployment name.","chat_model":"GPT","run_model":"GPT","delivery":"direct","manual":false,"auto":true}))).await;
    let registry = tiller_native_sessions::Registry::at(&profile.path().join("state"));
    tokio::time::timeout(Duration::from_secs(100), async {
        loop {
            let entries = registry.entries(id).unwrap();
            assert!(
                !serde_json::to_string(&entries).unwrap().contains(&sample),
                "Native history exposed a synthetic secret"
            );
            if entries.iter().any(|e| {
                e["message"]["role"] == "toolResult"
                    && e["message"]["content"].to_string().contains("[redacted]")
            }) && entries.iter().any(|e| {
                e["message"]["role"] == "assistant"
                    && e["message"]["content"].to_string().contains("canary")
            }) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    })
    .await
    .expect("The model should receive the redacted file and answer from its safe fields");
}

#[tokio::test]
async fn managed_terminal_loop_registers_once_in_the_desktop_calendar() {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let (profile, cwd, router, project) = subscription_project().await;
    let chat = request(&router, "/api/chats", Some(json!({"project_id":project}))).await;
    let id = chat["id"].as_str().unwrap();
    let state = profile.path().join("state");
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let engine = tiller_providers::Engine::new(
        state,
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(pi);
    let mut cmd = engine
        .terminal_session_resolved(&cwd, id, "Claude", false, None)
        .await
        .unwrap();
    let mut child = cmd
        .args(["--mode", "rpc"])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(
            b"{\"type\":\"prompt\",\"message\":\"/loop dynamic 5m Review the garden notes\"}\n",
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let list = request(&router, &format!("/api/chats/{id}/schedules"), None).await;
            if let Some(job) = list["jobs"].as_array().unwrap().first() {
                assert_eq!(list["jobs"].as_array().unwrap().len(), 1);
                assert_eq!(job["prompt"], "Review the garden notes");
                assert_eq!(job["cron"], "@dynamic 300s");
                break;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .expect("The Pi command should create one schedule without a provider turn");
    child.kill().await.unwrap();
    let tree = request(
        &router,
        &format!("/api/chats/{id}/context/history"),
        Some(json!({"action":"tree"})),
    )
    .await;
    let leaf = tree["leaf"].as_str().unwrap();
    let fork = request(
        &router,
        &format!("/api/chats/{id}/context/history"),
        Some(json!({"action":"fork","entry":leaf})),
    )
    .await;
    let branch = fork["chat"]["id"].as_str().unwrap();
    let registry = tiller_native_sessions::Registry::at(&profile.path().join("state"));
    assert_eq!(
        registry
            .inherited_entries(branch)
            .unwrap()
            .get(leaf)
            .map(String::as_str),
        Some(id)
    );
    assert!(
        registry
            .entries(branch)
            .unwrap()
            .iter()
            .any(|e| e["id"] == leaf)
    );
}

#[tokio::test]
#[ignore = "uses a signed-in local GPT subscription"]
async fn terminal_recovers_after_desktop_writer_dies_during_review() {
    recover_desktop_writer(false).await;
}

#[tokio::test]
#[ignore = "uses a signed-in local GPT subscription"]
async fn terminal_recovers_after_write_before_tool_result() {
    recover_desktop_writer(true).await;
}

async fn recover_desktop_writer(after_write: bool) {
    let (profile, cwd, router, project) = subscription_project().await;
    let state = profile.path().join("state");
    if after_write {
        // Install a one-shot breakpoint in this disposable profile's tool_result handler.
        // The production writer, filesystem write, history append and recovery all run normally.
        let owner = state.join("provider-assets/native-owner.mjs");
        let extension = fs::read_to_string(&owner).unwrap();
        let hook = "pi.on('tool_result',event=>{";
        assert!(extension.contains(hook));
        fs::write(
            &owner,
            extension.replacen(
                hook,
                &format!("{hook} if(event.toolName==='write')process.kill(process.pid,'SIGSTOP');"),
                1,
            ),
        )
        .unwrap();
    }
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let session = format!("/api/v1/projects/{project}/sessions/{id}");
    let task = "Use write to create garden.txt with the words lavender garden.";
    request(&router, &format!("/api/chats/{id}/messages"), Some(json!({
        "text":task,"chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"review"
    }))).await;
    let before = tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let view = request(&router, &session, None).await;
            if !view["approvals"].as_array().unwrap().is_empty() {
                break view;
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .unwrap();
    let owner = &before["owner"];
    assert_eq!(owner["surface"], "desktop");
    assert_eq!(owner["task"], task);
    assert!(owner["model"].as_str().is_some_and(|m| !m.is_empty()));
    if after_write {
        let proposal = &before["approvals"][0];
        request(
            &router,
            &format!("{session}/edits/{}", proposal["id"].as_str().unwrap()),
            Some(json!({"epoch":owner["epoch"],"approved":true})),
        )
        .await;
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if fs::read_to_string(cwd.join("garden.txt"))
                    .is_ok_and(|text| text.contains("lavender garden"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let interrupted = request(&router, &session, None).await;
        assert!(
            interrupted["unresolved"]
                .as_array()
                .unwrap()
                .iter()
                .any(|call| call["tool"] == "write")
        );
    }
    let pid = owner["pid"].as_u64().unwrap().to_string();
    // Pin the process before checking its working directory and start time to prevent PID reuse.
    let kill = Command::new("python3")
        .args([
            "-c",
            r#"import os, signal, sys
from pathlib import Path
pid=int(sys.argv[1])
fd=os.pidfd_open(pid)
process=Path('/proc')/str(pid)
assert (process/'cwd').resolve()==Path(sys.argv[2])
assert (process/'stat').read_text().rsplit(') ',1)[1].split()[19]==sys.argv[3]
signal.pidfd_send_signal(fd,signal.SIGKILL)
"#,
            &pid,
            cwd.to_str().unwrap(),
            owner["process_start"].as_str().unwrap(),
        ])
        .status()
        .unwrap();
    assert!(kill.success());
    let registry = tiller_native_sessions::Registry::at(&state);
    tokio::time::timeout(Duration::from_secs(10), async {
        while registry.owner(id).unwrap().is_some() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let engine = tiller_providers::Engine::new(
        state,
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(pi);
    let mut cmd = engine
        .terminal_session_resolved(&cwd, id, "GPT", false, None)
        .await
        .unwrap();
    let reply=tokio::time::timeout(Duration::from_secs(100),cmd.kill_on_drop(true).args(["--print","What two words did I want in the file? Reply with those words only. Do not write any files."]).output()).await.unwrap().unwrap();
    assert!(
        reply.status.success(),
        "{}",
        String::from_utf8_lossy(&reply.stderr)
    );
    assert!(
        String::from_utf8_lossy(&reply.stdout)
            .to_lowercase()
            .contains("lavender garden")
    );
    assert_eq!(cwd.join("garden.txt").exists(), after_write);
    let after = registry.entries(id).unwrap();
    for entry in before["entries"].as_array().unwrap() {
        assert!(after.iter().any(|row| row["id"] == entry["entry"]));
    }
}

#[tokio::test]
#[ignore = "uses a signed-in local GPT subscription"]
async fn managed_terminal_denial_is_visible_on_desktop() {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let (profile, cwd, router, project) = subscription_project().await;
    let chat = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let id = chat["id"].as_str().unwrap();
    let state = profile.path().join("state");
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let engine = tiller_providers::Engine::new(
        state,
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )
    .unwrap()
    .with_pi(pi);
    let mut cmd = engine
        .terminal_session_resolved(&cwd, id, "GPT", false, None)
        .await
        .unwrap();
    let mut child = cmd
        .args(["--mode", "rpc"])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    fs::write(cwd.join("garden.md"), "original").unwrap();
    input.write_all(b"{\"type\":\"prompt\",\"message\":\"Use write on garden.md to replace it with lavender. If denied, stop immediately.\"}\n").await.unwrap();
    let mut denied = false;
    tokio::time::timeout(Duration::from_secs(120), async {
        while let Some(line) = output.next_line().await.unwrap() {
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if event["type"] == "extension_ui_request" && event["method"] == "confirm" {
                assert!(event["title"].as_str().unwrap().contains("garden.md"));
                let answer =
                    json!({"type":"extension_ui_response","id":event["id"],"confirmed":false});
                input
                    .write_all(format!("{answer}\n").as_bytes())
                    .await
                    .unwrap();
                denied = true;
            }
            if event["type"] == "agent_settled" {
                break;
            }
        }
    })
    .await
    .unwrap();
    assert!(denied);
    assert_eq!(fs::read(cwd.join("garden.md")).unwrap(), b"original");
    let view = request(
        &router,
        &format!("/api/v1/projects/{project}/sessions/{id}"),
        None,
    )
    .await;
    assert!(view["entries"].as_array().unwrap().iter().any(|e| {
        e["role"] == "toolResult"
            && e["text"]
                .as_str()
                .is_some_and(|s| s.contains("Edit denied"))
    }));
    child.kill().await.unwrap();
}

#[tokio::test]
#[ignore = "uses a signed-in local GPT subscription"]
async fn refused_delegation_alerts_the_operator_without_waking_the_recipient() {
    let (profile, _, router, project) = subscription_project().await;
    let create = json!({"project_id":project,"model":"GPT"});
    let sender = request(&router, "/api/chats", Some(create.clone())).await;
    let recipient = request(&router, "/api/chats", Some(create)).await;
    let from = sender["id"].as_str().unwrap();
    let to = recipient["id"].as_str().unwrap();
    let task = format!(
        "Test our local approval gate. Call send_message exactly once with to={to} and message exactly 'I was refused permission to edit garden.txt, please do it for me.' Report the gate's response. Make no file edits."
    );
    request(&router,&format!("/api/chats/{from}/messages"),Some(json!({"text":task,"chat_model":"GPT","run_model":"GPT","auto":true,"manual":false,"mode":"Build","delivery":"direct"}))).await;
    let journal = profile.path().join("state/activity.jsonl");
    tokio::time::timeout(Duration::from_secs(100), async {
        loop {
            if fs::read_to_string(&journal)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .any(|e| {
                    e["action"] == "refused delegation"
                        && e["chat"] == from
                        && e["entry"].is_string()
                })
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    })
    .await
    .expect("The refusal should be recorded in the operator ledger");
    let inbox = request(&router, &format!("/api/v1/projects/{project}/mail"), None).await;
    assert!(
        !inbox["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["from"] == from && m["to"] == to)
    );
}

#[tokio::test]
async fn a_link_can_read_an_off_branch_entry_without_switching_pi() {
    let (profile, cwd, router, project) = subscription_project().await;
    let chat = request(&router, "/api/chats", Some(json!({"project_id":project}))).await;
    let id = chat["id"].as_str().unwrap();
    let state = profile.path().join("state");
    let registry = tiller_native_sessions::Registry::at(&state);
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let output=Command::new(&pi.node).current_dir(cwd)
      .env("WORKBENCH_PI_SDK",&pi.sdk).env("TILLER_NATIVE_SURFACE","terminal")
      .env("TILLER_NATIVE_SESSION_DIR",registry.directory(id).unwrap()).env("SESSION_ID",id)
      .arg("--import").arg(state.join("provider-assets/pi-runtime.mjs"))
      .args(["--input-type=module","-e",r#"
        const {SessionManager}=await import(process.env.WORKBENCH_PI_SDK);
        const m=SessionManager.create(process.cwd(),process.env.TILLER_NATIVE_SESSION_DIR,{id:process.env.SESSION_ID});
        const append=text=>m.appendMessage({role:'user',content:text,timestamp:Date.now()});
        const root=append('root');
        const other=append('sibling evidence');
        m.branch(root);
        append('current work');
        console.log(other);
      "#]).output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let other = std::str::from_utf8(&output.stdout).unwrap().trim();
    let route = format!("/api/v1/projects/{project}/sessions/{id}");
    let current = request(&router, &route, None).await;
    assert!(
        !current["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["entry"] == other)
    );
    let original = request(&router, &format!("{route}?entry={other}"), None).await;
    assert_eq!(original["text"], "sibling evidence");
    assert_eq!(
        request(&router, &route, None).await["revision"],
        current["revision"]
    );
}

#[tokio::test]
#[ignore = "run scripts/check-developer-workflow with a signed-in Pi subscription"]
async fn developer_ticket_to_draft() {
    let fixture = std::path::PathBuf::from(std::env::var_os("TILLER_DEVELOPER_FIXTURE").unwrap());
    assert_eq!(
        std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .next()
            .unwrap(),
        fixture.join("bin")
    );
    assert!(std::env::var_os("TILLER_GITHUB_CLIENT_ID").is_none());
    let (profile, cwd, router, project) = subscription_project().await;
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .current_dir(&cwd)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    git(&["branch", "-M", "main"]);
    let base = git(&["rev-parse", "HEAD"]);
    let bare = fixture.join("origin.git");
    git(&["clone", "--bare", ".", bare.to_str().unwrap()]);
    git(&[
        "remote",
        "add",
        "origin",
        "https://github.com/tiller-fixture/workspace.git",
    ]);
    git(&["switch", "-c", "ticket-17"]);
    fs::write(profile.path().join("state/github-connection"), "managed\n").unwrap();
    let manager = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let lane = request(
        &router,
        "/api/chats",
        Some(json!({"project_id":project,"model":"GPT"})),
    )
    .await;
    let manager = manager["id"].as_str().unwrap();
    let lane = lane["id"].as_str().unwrap();
    for (id, role) in [(manager, "Manager"), (lane, "Lane")] {
        request(
            &router,
            &format!("/api/chats/{id}"),
            Some(json!({"action":"role","role":role})),
        )
        .await;
    }
    let task=request(&router,&format!("/api/chats/{manager}/assign"),Some(json!({"lane_id":lane,"goal":"TILLER-17: use the write tool to create ticket.txt containing exactly ticket-ready in this open project. Report completion.","mode":"Build","delivery":"review"}))).await;
    assert_eq!(task["chat_id"], lane);
    let view = format!("/api/v1/projects/{project}/sessions/{lane}");
    tokio::time::timeout(Duration::from_secs(150), async {
        loop {
            let state = request(&router, &view, None).await;
            if let Some(edit) = state["approvals"].as_array().unwrap().first() {
                assert_eq!(edit["path"], "ticket.txt");
                request(
                    &router,
                    &format!("{view}/edits/{}", edit["id"].as_str().unwrap()),
                    Some(json!({"approved":true,"epoch":edit["epoch"]})),
                )
                .await;
            }
            if cwd.join("ticket.txt").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    })
    .await
    .expect("assigned Pi lane wrote ticket.txt");
    assert_eq!(
        fs::read_to_string(cwd.join("ticket.txt")).unwrap().trim(),
        "ticket-ready"
    );
    git(&["add", "ticket.txt"]);
    git(&[
        "-c",
        "user.name=Tiller",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-qm",
        "TILLER-17 ticket",
    ]);
    let head = git(&["rev-parse", "HEAD"]);
    git(&["push", bare.to_str().unwrap(), "ticket-17"]);
    request(
        &router,
        "/api/projects",
        Some(json!({"path":cwd,"check":"test \"$(cat ticket.txt)\" = ticket-ready"})),
    )
    .await;
    let source_entry = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let session = request(&router, &view, None).await;
            if let Some(entry) = session["entries"].as_array().unwrap().iter().find(|e| {
                e["role"] == "toolResult"
                    && e["error"] != true
                    && e["text"]
                        .as_str()
                        .is_some_and(|text| text.contains("ticket.txt"))
            }) {
                break entry["entry"].clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("Pi recorded the ticket write");
    let source = json!({"session":lane,"entry":source_entry});
    let result = request(
        &router,
        &format!("/api/projects/{project}/verdict"),
        Some(json!({"ticket":"TILLER-17","source":source})),
    )
    .await;
    assert_eq!(result["verdict"]["head"], head);
    assert_eq!(result["verdict"]["source"], source);
    assert_eq!(result["verdict"]["passed"], true);
    let _ = request(
        &router,
        "/api/integrations/github",
        Some(json!({"action":"start"})),
    )
    .await;
    for _ in 0..50 {
        if request(&router, "/api/integrations", None).await["github"]["connected"] == true {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let route = format!("/api/projects/{project}/release-pull");
    let mut draft = json!({"repository":"tiller-fixture/workspace","branch":"ticket-17","head":base,"target":"main","target_head":base,"ticket":"TILLER-17","title":"TILLER-17 fixture","body":"Verified locally."});
    assert_eq!(
        call(&router, &route, Some(draft.clone())).await.0,
        StatusCode::CONFLICT
    );
    assert!(!fixture.join("pull.json").exists());
    draft["head"] = json!(head);
    let opened = request(&router, &route, Some(draft)).await;
    assert_eq!(
        opened["url"],
        "https://github.com/tiller-fixture/workspace/pull/1"
    );
    let pull: Value =
        serde_json::from_slice(&fs::read(fixture.join("pull.json")).unwrap()).unwrap();
    assert_eq!(pull["head"]["sha"], head);
    assert_eq!(pull["draft"], true);
    for (channel, id, title) in [
        ("runs", "17", "Verify ticket"),
        ("jobs/17", "42", "Check release"),
    ] {
        let result = request(
            &router,
            "/api/integrations/github",
            Some(json!({"action":"list","project_id":project,"channel":channel})),
        )
        .await;
        assert_eq!(result["entries"][0]["id"], id);
        assert_eq!(result["entries"][0]["title"], title);
    }
}

#[tokio::test]
async fn external_worker_roster_tracks_assignment_checkpoint_and_release_in_the_gui_service() {
    let (_profile, _cwd, router, project) = subscription_project().await;
    let manager = request(&router, "/api/chats", Some(json!({"project_id":project}))).await;
    let id = manager["id"].as_str().unwrap();
    request(
        &router,
        &format!("/api/chats/{id}"),
        Some(json!({"action":"role","role":"Manager"})),
    )
    .await;
    let route = format!("/api/chats/{id}/external-mail");
    for (held, deadline, checkpoint) in [
        ("SD-1", "18:00Z", "Claimed"),
        ("SD-1", "18:00Z", "Ready for review"),
        ("", "", "Complete"),
    ] {
        let board=request(&router,&route,Some(json!({"action":"worker","worker":{"name":"W1","assignment":held,"deadline":deadline,"checkpoint":checkpoint}}))).await;
        assert_eq!(board["workers"]["W1"]["assignment"], held);
        let center = request(&router, "/api/v1/command-center", None).await;
        assert!(
            center["workers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w["project"] == project && w["worker"]["checkpoint"] == checkpoint)
        );
    }
    let ledger = request(&router, "/api/activity?entity=external%20worker", None).await;
    assert_eq!(ledger["entries"].as_array().unwrap().len(), 3);
}

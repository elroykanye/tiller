//! Opt-in live acceptance test. Requires a signed-in Claude CLI and a request-spacing wrapper.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use std::{fs, path::Path, time::Duration};
use tiller_desktop::ORIGIN;
use tiller_server::Runner;
use tower::ServiceExt;

async fn call(router: &Router, path: &str, data: Option<Value>) -> (axum::http::StatusCode, Value) {
    let mut req = Request::builder().uri(path).header("origin", ORIGIN);
    if data.is_some() {
        req = req
            .method("POST")
            .header("content-type", "application/json");
    }
    let response = router
        .clone()
        .oneshot(
            req.body(data.map_or_else(Body::empty, |v| Body::from(v.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}
async fn get(router: &Router, path: &str) -> Value {
    let (s, v) = call(router, path, None).await;
    assert!(s.is_success(), "{path}: {s} {v}");
    v
}
async fn post(router: &Router, path: &str, data: Value) -> Value {
    let (s, v) = call(router, path, Some(data)).await;
    assert!(s.is_success(), "{path}: {s} {v}");
    v
}
#[test]
#[ignore = "uses the signed-in Claude subscription and incurs real requests"]
fn live_claude_manager_and_lane_write_documentation() {
    let root =
        std::path::PathBuf::from(std::env::var_os("TILLER_LIVE_ROOT").expect("TILLER_LIVE_ROOT"));
    let model = std::env::var("TILLER_LIVE_MODEL").expect("TILLER_LIVE_MODEL");
    assert!(matches!(model.as_str(), "opus" | "sonnet"));
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(run(&root, &model));
}
async fn run(root: &Path, model: &str) {
    fs::create_dir_all(root).unwrap();
    let project_dir = root.join("project");
    fs::create_dir_all(&project_dir).unwrap();
    fs::write(project_dir.join("evidence.md"), "# Evidence\nThe dry run passed on 20 December. The build produced 42 records. Deployment is pending.\n").unwrap();
    fs::write(
        project_dir.join("AGENTS.md"),
        "Use evidence.md as the source. Never invent evidence.\n",
    )
    .unwrap();
    let state = root.join("state");
    fs::create_dir_all(&state).unwrap();
    let pi = tiller_desktop::install_pi(&state).unwrap();
    let runner = Runner::open_with_pi(&state, ORIGIN.into(), Some(pi)).unwrap();
    fs::write(state.join("provider-assets/tiller-pi-launch.json"), json!({"claude_model":model,"offline_catalog":true,"context_files":true,"project_resources":false,"native_mcp":false,"extensions":false,"skills":false,"capture_requests":false}).to_string()).unwrap();
    runner.start_queued().await;
    let router = runner.router();
    let project = post(&router, "/api/projects", json!({"path":project_dir})).await;
    let pid = project["id"].as_str().unwrap();
    let url = format!("/api/v1/projects/{pid}/teams");
    let commands = format!("{url}/commands");
    let board = get(&router, &url).await;
    let mut spec = board["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    for lane in spec["lanes"].as_array_mut().unwrap() {
        lane["dailyTokens"] = json!(1_000_000);
    }
    spec["managerModel"] = json!({"provider":"claude-code-cli","id":model});
    spec["source"] = json!({"kind":"conversation"});
    spec["jobs"] = json!(["idle"]);
    spec["lanes"].as_array_mut().unwrap().truncate(1);
    spec["lanes"][0]["model"] = json!({"provider":"claude-code-cli","id":model});
    spec["lanes"][0]["environment"] = json!("project");
    spec["lanes"][0]["mode"] = json!("allow_all");
    let created = post(&router, &commands, json!({"requestId":"live-create","teamId":null,"revision":null,"command":{"kind":"create","spec":spec}})).await;
    let id = created["teamId"].as_str().unwrap();
    let team = wait(
        &router,
        &url,
        root,
        |t| t["state"] == "active" && t["manager"]["id"].is_string(),
        120,
    )
    .await;
    let manager = team["manager"]["id"].as_str().unwrap().to_owned();
    post(
        &router,
        &format!("/api/chats/{manager}"),
        json!({"action":"mode","mode":"allow_all"}),
    )
    .await;
    let message = "Please use the team to complete this documentation task. Read evidence.md and assign the lane to create summary.md and handover.md in the project. Summary must accurately state that the dry run passed on 20 December and the build produced 42 records. Handover must state that deployment is pending. Do not invent evidence.";
    for n in 0..10 {
        let team = get(&router, &url).await["teams"][0].clone();
        let (status, body) = call(&router, &commands, Some(json!({"requestId":format!("live-message-{n}"),"teamId":id,"revision":team["revision"],"command":{"kind":"message","to":"team","text":message}}))).await;
        if status.is_success() {
            break;
        }
        assert_eq!(status, axum::http::StatusCode::CONFLICT, "{body}");
        assert!(n < 9, "message never accepted");
    }
    eprintln!("{model}: manager message accepted; waiting for a lane to write both documents");
    let team = wait(
        &router,
        &url,
        root,
        |t| {
            project_dir.join("summary.md").is_file()
                && project_dir.join("handover.md").is_file()
                && t["lanes"][0]["session"]["id"].is_string()
                && t["tasks"].as_array().is_some_and(|tasks| {
                    tasks.iter().any(|task| {
                        matches!(
                            task["state"].as_str(),
                            Some("ready_for_review" | "complete")
                        )
                    })
                })
        },
        1800,
    )
    .await;
    let lane = team["lanes"][0]["session"]["id"].as_str().unwrap();
    let manager_history = get(
        &router,
        &format!("/api/v1/projects/{pid}/sessions/{manager}"),
    )
    .await;
    let lane_history = get(&router, &format!("/api/v1/projects/{pid}/sessions/{lane}")).await;
    fs::write(
        root.join("team.json"),
        serde_json::to_vec_pretty(&team).unwrap(),
    )
    .unwrap();
    fs::write(
        root.join("manager-history.json"),
        serde_json::to_vec_pretty(&manager_history).unwrap(),
    )
    .unwrap();
    fs::write(
        root.join("lane-history.json"),
        serde_json::to_vec_pretty(&lane_history).unwrap(),
    )
    .unwrap();
    let summary = fs::read_to_string(project_dir.join("summary.md"))
        .unwrap()
        .to_lowercase();
    let handover = fs::read_to_string(project_dir.join("handover.md"))
        .unwrap()
        .to_lowercase();
    assert!(
        summary.contains("42")
            && summary.contains("20")
            && summary.contains("dry run")
            && summary.contains("pass"),
        "summary lacks evidence: {summary}"
    );
    assert!(
        handover.contains("deploy")
            && (handover.contains("pending") || handover.contains("not yet")),
        "handover lacks deployment status: {handover}"
    );
    let entries = lane_history["entries"].as_array().unwrap();
    assert!(
        entries.iter().any(|e| e["role"] == "toolResult"
            && (e["tool"] == "write" || e["tool"] == "edit")
            && e["error"] != true),
        "lane has no successful write tool result"
    );
    eprintln!(
        "{model}: PASS manager={manager} lane={lane}; lane completed and both files contain the requested evidence"
    );
}
async fn wait(
    router: &Router,
    url: &str,
    root: &Path,
    predicate: impl Fn(&Value) -> bool,
    seconds: u64,
) -> Value {
    let stop = std::path::PathBuf::from(
        std::env::var_os("TILLER_LIVE_STOP_FILE").expect("TILLER_LIVE_STOP_FILE"),
    );
    let start = std::time::Instant::now();
    let mut previous = String::new();
    loop {
        assert!(!stop.exists(), "safeguard refusal: stopped");
        let board = get(router, url).await;
        let team = &board["teams"][0];
        let state = format!(
            "{} manager={} tasks={} lane={}",
            team["state"],
            team["manager"]["status"],
            team["tasks"].as_array().map_or(0, Vec::len),
            team["lanes"][0]["status"]
        );
        if state != previous {
            eprintln!("{state}");
            previous = state;
        }
        if predicate(team) {
            return team.clone();
        }
        if start.elapsed() > Duration::from_secs(seconds) {
            fs::write(
                root.join("timeout-board.json"),
                serde_json::to_vec_pretty(&board).unwrap(),
            )
            .unwrap();
            panic!("team timed out; board saved");
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use tiller_desktop::{ORIGIN, install_pi};
use tiller_server::Runner;
use tower::ServiceExt;

async fn call(router: &Router, path: &str, input: Option<Value>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(path).header("origin", ORIGIN);
    if input.is_some() {
        request = request
            .method("POST")
            .header("content-type", "application/json");
    }
    let response = router
        .clone()
        .oneshot(
            request
                .body(input.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 256 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// Pi lists Claude's models only when Claude Code is installed and signed in. A subprocess with a fixture that reports a
/// signed-in subscription keeps the check the same on a machine with Claude Code and on CI, which has none (18 Dec).
#[tokio::test]
async fn bundled_catalog_and_launch_preferences_are_available_and_persisted() {
    const CHILD: &str = "TILLER_TEST_CATALOG_CHILD";
    if std::env::var_os(CHILD).is_none() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let claude = folder.path().join("fixture-claude-auth");
        std::fs::write(
            &claude,
            "#!/bin/sh\n[ \"$*\" = 'auth status --json' ] || exit 42\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o700)).unwrap();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "bundled_catalog_and_launch_preferences_are_available_and_persisted",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("WORKBENCH_CLAUDE", &claude)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "isolated catalog test failed:\n{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr),
        );
        return;
    }

    let state = tempfile::tempdir().unwrap();
    let open = || {
        Runner::open_with_pi(
            state.path(),
            ORIGIN.into(),
            Some(install_pi(state.path()).unwrap()),
        )
        .unwrap()
    };
    let runner = open();
    let router = runner.router();
    let (status, initial) = call(&router, "/api/settings/pi", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        initial["version"]
            .as_str()
            .is_some_and(|version| !version.is_empty())
    );
    assert!(
        initial["catalog"]
            .as_str()
            .unwrap()
            .contains("defaultThinkingLevel")
    );
    assert_eq!(initial["settings"]["thinking"], "inherit");
    for flag in [
        "context_files",
        "project_resources",
        "extensions",
        "native_mcp",
        "skills",
        "prompt_templates",
        "themes",
        "directory_listing",
        "file_search",
        "native_tool_search",
    ] {
        assert_eq!(initial["settings"][flag], true, "{flag}");
    }

    let (catalog_status, models) = call(&router, "/api/settings/pi/models", None).await;
    assert_eq!(catalog_status, StatusCode::OK);
    assert!(
        models["claude"]
            .as_array()
            .unwrap()
            .contains(&json!("sonnet"))
    );
    // The live GPT list needs a ChatGPT sign-in; signed_in_gpt_catalog_lists_models checks it on its own.

    let mut desired = initial["settings"].clone();
    desired["claude_model"] = json!("sonnet");
    desired["thinking"] = json!("high");
    desired["profiles"]["build"]["claude_model"] = json!("haiku");
    desired["profiles"]["build"]["thinking"] = json!("low");
    desired["skills"] = json!(false);
    desired["native_mcp"] = json!(false);
    desired["offline_catalog"] = json!(true);
    desired["capture_requests"] = json!(false);
    for flag in ["directory_listing", "file_search", "native_tool_search"] {
        desired[flag] = json!(false);
    }
    assert_eq!(
        call(&router, "/api/settings/pi", Some(desired.clone()))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        call(
            &router,
            "/api/settings/pi",
            Some(json!({"thinking":"--approve","context_files":true}))
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let (_, harness) = call(&router, "/api/settings/harness", None).await;
    assert_eq!(harness["settings"]["routing_mode"], "conversation");
    let mut desired_harness = harness["settings"].clone();
    desired_harness["routing_mode"] = json!("separate");
    desired_harness["routing_provider"] = json!("Claude");
    desired_harness["routing_model"] = json!("sonnet");
    desired_harness["system_prompt"] = json!("A test-specific conversation prompt.");
    desired_harness["project_only"] = json!(true);
    assert_eq!(
        call(
            &router,
            "/api/settings/harness",
            Some(desired_harness.clone())
        )
        .await
        .0,
        StatusCode::OK
    );
    let mut invalid = desired_harness.clone();
    invalid["routing_model"] = json!("not-an-available-claude-model");
    let status = call(&router, "/api/settings/harness", Some(invalid))
        .await
        .0;
    assert!(status.is_client_error());
    let options = json!({"compaction":{"enabled":false,"modelOverrides":{"openai-codex/gpt-6-sol":{"keepRecentTokens":600}}},
        "cacheWarming":"streaming","retry":{"maxRetries":4,"provider":{"maxRetries":1}}});
    assert_eq!(
        call(&router, "/api/settings/pi/runtime", Some(options.clone()))
            .await
            .0,
        StatusCode::OK
    );
    assert_eq!(
        call(
            &router,
            "/api/settings/pi/runtime",
            Some(json!({"retry":{"maxRetries":50}}))
        )
        .await
        .0,
        StatusCode::BAD_REQUEST
    );
    let projects = tempfile::tempdir().unwrap();
    let project = projects.path().join("packages-project");
    let separate = projects.path().join("separate-package-storage");
    std::fs::create_dir_all(project.join(".pi")).unwrap();
    std::fs::create_dir(&separate).unwrap();
    assert!(
        std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&project)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        std::process::Command::new("git")
            .args([
                "-c",
                "user.name=Tiller",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "--allow-empty",
                "-qm",
                "fixture"
            ])
            .current_dir(&project)
            .status()
            .unwrap()
            .success()
    );
    let (status, registered) = call(&router, "/api/projects", Some(json!({"path":project}))).await;
    assert!(status.is_success(), "{registered}");
    let package_route = format!(
        "/api/projects/{}/pi/packages",
        registered["id"].as_str().unwrap()
    );
    std::os::unix::fs::symlink(&separate, project.join(".pi/npm")).unwrap();
    let (status, problem) = call(
        &router,
        &package_route,
        Some(json!({"action":"install","source":"./local-package"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        problem["error"]
            .as_str()
            .unwrap()
            .contains("inside this project")
    );
    let (status, listed) = call(&router, &package_route, Some(json!({"action":"list"}))).await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    std::fs::remove_file(project.join(".pi/npm")).unwrap();
    let trust_route = format!(
        "/api/projects/{}/pi/trust",
        registered["id"].as_str().unwrap()
    );
    assert_eq!(
        call(&router, &trust_route, Some(json!({"decision":"deny"})))
            .await
            .0,
        StatusCode::OK
    );
    let (status, blocked) = call(
        &router,
        &package_route,
        Some(json!({"action":"install","source":"./local-package"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        blocked["error"]
            .as_str()
            .unwrap()
            .contains("blocks Pi package execution")
    );
    drop(router);
    drop(runner);

    let runner = open();
    let (_, reopened) = call(&runner.router(), "/api/settings/pi", None).await;
    assert_eq!(reopened["settings"], desired);
    let (_, reopened_harness) = call(&runner.router(), "/api/settings/harness", None).await;
    assert_eq!(reopened_harness["settings"], desired_harness);
    assert_eq!(reopened_harness["defaults"], harness["defaults"]);
    let (_, reopened_options) = call(&runner.router(), "/api/settings/pi/runtime", None).await;
    assert_eq!(reopened_options["overrides"], options);
}

#[tokio::test]
#[ignore = "Uses a signed-in ChatGPT subscription to list its live GPT models"]
async fn signed_in_gpt_catalog_lists_models() {
    let state = tempfile::tempdir().unwrap();
    let runner = Runner::open_with_pi(
        state.path(),
        ORIGIN.into(),
        Some(install_pi(state.path()).unwrap()),
    )
    .unwrap();
    let (status, models) = call(&runner.router(), "/api/settings/pi/models", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!models["gpt"].as_array().unwrap().is_empty(), "{models}");
}

#[tokio::test]
async fn native_rpc_uses_runtime_overrides_in_bundled_pi() {
    use std::{fs, time::Duration};
    use tiller_providers::PiRpc;
    use tokio::process::Command;
    let state = tempfile::tempdir().unwrap();
    let pi = install_pi(state.path()).unwrap();
    let project = state.path().join("project");
    let agent = state.path().join("test-agent");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&agent).unwrap();
    fs::create_dir(project.join(".pi")).unwrap();
    fs::write(
        project.join(".pi/settings.json"),
        r#"{"compaction":{"enabled":true}}"#,
    )
    .unwrap();
    let adapter =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../providers/assets/pi-runtime.mjs");
    let mut command = Command::new(pi.node);
    command
        .current_dir(&project)
        .arg("--import")
        .arg(adapter)
        .arg(pi.sdk.with_file_name("cli.js"))
        .args([
            "--offline",
            "--mode",
            "rpc",
            "--approve",
            "--no-session",
            "--no-extensions",
            "--no-mcp",
            "--no-skills",
        ])
        .env("PI_CODING_AGENT_DIR", agent)
        .env("WORKBENCH_PI_SDK", pi.sdk)
        .env(
            "TILLER_PI_OVERRIDES",
            r#"{"compaction":{"enabled":false},"cacheWarming":"off"}"#,
        );
    let mut rpc = PiRpc::spawn(command).unwrap();
    let state = rpc
        .request("get_state", json!({}), Duration::from_secs(15))
        .await
        .unwrap();
    assert_eq!(
        state["autoCompactionEnabled"], true,
        "the project setting should override the Tiller-wide default"
    );
    assert_eq!(state["messageCount"], 0);
    let entries = rpc
        .request("get_entries", json!({}), Duration::from_secs(5))
        .await
        .unwrap();
    assert!(entries["entries"].is_array());
}

#[tokio::test]
async fn native_worker_reuses_session_with_fresh_workflow_and_restarts_after_input_changes() {
    use axum::routing::post;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        sync::{Arc, Mutex},
        time::Duration,
    };
    use tiller_providers::{ChatTools, Engine, LivePiInput, PiSettings, ProjectTrust, ToolAccess};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::sync::Notify;
    let root = tempfile::tempdir().unwrap();
    let runtime = root.path().join("runtime");
    let project = root.path().join("repo");
    fs::create_dir(&runtime).unwrap();
    fs::create_dir(&project).unwrap();
    let mut pi = install_pi(&runtime).unwrap();
    let claude = root.path().join("fixture-auth");
    fs::write(
        &claude,
        "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
    )
    .unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    let provider = root.path().join("fixture-provider.mjs");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let received = Arc::new(Mutex::new(Vec::new()));
    let server_calls = received.clone();
    let loaded_provider = provider.clone();
    let fifth_started = Arc::new(Notify::new());
    let delayed_input = Arc::new(Notify::new());
    let provider_gate = (fifth_started.clone(), delayed_input.clone());
    let server=Router::new().route("/v1/chat/completions",post(move |axum::Json(body):axum::Json<Value>| {
        let server_calls=server_calls.clone();
        let loaded_provider=loaded_provider.clone();
        let (started, delayed) = provider_gate.clone();
        async move {
            let messages = body["messages"].as_array().unwrap();
            let recent = messages.iter().rev().find(|message| {
                message["role"] == "tool" || message["role"] == "user"
            });
            let deferred = recent.is_some_and(|message| message["content"].to_string().contains("Fixture deferred input"));
            let compacting = recent.is_some_and(|message| message["content"].to_string().contains("Keep the fixture handover details."));
            let cache_fixture = recent.is_some_and(|message| message["content"].to_string().contains("Cache fixture"));
            let warming = body["max_tokens"] == 1 || body["max_completion_tokens"] == 1;
            let needs_tool = !deferred && !compacting && !cache_fixture && recent.is_some_and(|message| message["role"] == "user");
            if needs_tool && recent.is_some_and(|message| message["content"].to_string().contains("Fourth fixture message")) {
                let source = fs::read_to_string(&loaded_provider).unwrap();
                fs::write(&loaded_provider, format!("{source}\n// changed during an active turn\n")).unwrap();
            }
            if needs_tool && recent.is_some_and(|message| message["content"].to_string().contains("Fifth fixture message")) {
                started.notify_one();
                tokio::time::timeout(Duration::from_secs(4), delayed.notified()).await.unwrap();
            }
            let turn = messages.iter().filter(|message| message["role"] == "user").count();
            server_calls.lock().unwrap().push(body);
            let (delta, reason) = if compacting {
                (json!({"role":"assistant","content":"Saved fixture handover."}), "stop")
            } else if deferred {
                (json!({"role":"assistant","content":"Deferred fixture reply"}), "stop")
            } else if needs_tool {
                (json!({"role":"assistant","tool_calls":[{"index":0,"id":format!("call_{turn}"),
                    "type":"function","function":{"name":"tiller_list_chats","arguments":"{}"}}]}), "tool_calls")
            } else {
                (json!({"role":"assistant","content":"Fixture reply"}), "stop")
            };
            let first=json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
                "choices":[{"index":0,"delta":delta,"finish_reason":null}]});
            let done=json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
                "choices":[{"index":0,"delta":{},"finish_reason":reason}]});
            let usage = if cache_fixture {
                let output = if warming { 1 } else { 7 };
                Some(json!({"prompt_tokens":12000,"completion_tokens":output,"total_tokens":12000+output,
                    "prompt_tokens_details":{"cached_tokens":11500}}))
            } else if compacting {
                Some(json!({"prompt_tokens":321,"completion_tokens":7,"total_tokens":328}))
            } else { None };
            let usage_frame = usage.map(|usage| {
                let frame=json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat","choices":[],"usage":usage});
                format!("data: {frame}\n\n")
            }).unwrap_or_default();
            ([("content-type","text/event-stream")],format!("data: {first}\n\ndata: {done}\n\n{usage_frame}data: [DONE]\n\n"))
        }
    })).route("/delayed-input", post(move || {
        let delayed_input = delayed_input.clone();
        async move { delayed_input.notify_one(); }
    }));
    let job = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });
    let model = r#"
export default pi => {
  pi.registerProvider('claude-code-cli',{
    baseUrl:'http://127.0.0.1:PORT/v1',apiKey:'loopback-fixture',api:'openai-completions',
    models:[{id:'fixture-chat',name:'Fixture chat',reasoning:false,input:['text'],cost:{input:100,output:2,cacheRead:0.1,cacheWrite:0},promptCache:{short:13},contextWindow:16000,maxTokens:2048}]
  });
  let followOnSettle = false;
  pi.on('input', async event => {
    if (event.text === 'Late fixture follow-up') {
      await fetch('http://127.0.0.1:PORT/delayed-input', {method:'POST'});
      await new Promise(resolve => setTimeout(resolve, 2000));
      return;
    }
    followOnSettle = event.text === 'First fixture message';
  });
  pi.on('agent_settled', async () => {
    if (!followOnSettle) return;
    followOnSettle = false;
    await pi.sendMessage({ customType:'fixture', content:'Fixture deferred input', display:true }, {triggerTurn:true});
  });
  pi.registerCommand('fixture-new', { description:'Switch the native session', handler: async (_, ctx) => { await ctx.newSession(); } });
};
"#;
    fs::write(&provider, model.replace("PORT", &port.to_string())).unwrap();
    pi.claude_bridge = provider.clone();
    let engine = Engine::new(runtime, claude, provider)
        .unwrap()
        .with_pi(pi)
        .capture_context(true);
    engine
        .save_settings(PiSettings {
            claude_model: Some("fixture-chat".into()),
            skills: false,
            native_mcp: false,
            extensions: false,
            project_resources: false,
            prompt_templates: false,
            themes: false,
            offline_catalog: true,
            ..PiSettings::default()
        })
        .unwrap();
    let session = "12345678-1234-4234-8234-123456789012";
    let turn = |prompt: &'static str, socket: std::path::PathBuf| {
        let engine = &engine;
        let project = &project;
        async move {
            let call = engine.call_with_chat_tools(
                "Claude",
                project,
                session,
                prompt,
                ToolAccess::ReadOnly,
                None,
                &[],
                Some(ChatTools {
                    socket: &socket,
                    can_ask: true,
                    can_assign: false,
                    run_consultation: false,
                    review_edits: false,
                    can_start: false,
                    system_prompt: "Fixture chat system prompt.",
                    model: None,
                    require_exact_model: false,
                }),
                |_, _| {},
                |_| {},
            );
            tokio::time::timeout(Duration::from_secs(45), call)
                .await
                .expect("Bundled Pi should complete the fixture turn.")
                .unwrap()
        }
    };
    let workflow = |name: &'static str| {
        let socket = root.path().join(format!("{name}.sock"));
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let task = tokio::spawn(async move {
            let (connection, _) = listener.accept().await.unwrap();
            let mut connection = BufReader::new(connection);
            let mut request = String::new();
            connection.read_line(&mut request).await.unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&request).unwrap(),
                json!({"operation":"list_chats"})
            );
            connection
                .get_mut()
                .write_all(json!({"chat":name}).to_string().as_bytes())
                .await
                .unwrap();
        });
        (socket, task)
    };
    let (socket, first_tool) = workflow("first");
    let first = turn("First fixture message", socket).await;
    assert_eq!(first.text, "Deferred fixture reply");
    tokio::time::timeout(Duration::from_secs(2), first_tool)
        .await
        .unwrap()
        .unwrap();
    assert!(!first.context.unwrap().worker_reused);
    assert_eq!(engine.parked_pi_workers(), 1);
    let (socket, second_tool) = workflow("second");
    let second = turn("Second fixture message", socket).await;
    tokio::time::timeout(Duration::from_secs(2), second_tool)
        .await
        .unwrap()
        .unwrap();
    let before_tool = second
        .assembly
        .first()
        .unwrap()
        .observations
        .as_ref()
        .unwrap();
    assert!(before_tool.called_tools.as_ref().unwrap().is_empty());
    assert!(
        before_tool
            .declared_tools
            .as_ref()
            .unwrap()
            .iter()
            .any(|tool| tool == "tiller_list_chats")
    );
    let after_tool = second
        .assembly
        .last()
        .unwrap()
        .observations
        .as_ref()
        .unwrap();
    assert_eq!(
        after_tool.called_tools.as_deref().unwrap(),
        ["tiller_list_chats"]
    );
    assert_eq!(after_tool.completed_tools, ["tiller_list_chats"]);
    assert!(after_tool.failed_tools.as_ref().unwrap().is_empty());
    let context = second.context.unwrap();
    assert!(
        context.worker_reused,
        "The second turn spawned a different worker."
    );
    assert!(
        context.resumed,
        "The second turn did not report prior history."
    );
    assert!(
        received.lock().unwrap().iter().any(|call| {
            let messages = call["messages"].as_array().unwrap();
            messages.iter().any(|message| {
                message["role"] == "user"
                    && message["content"]
                        .to_string()
                        .contains("First fixture message")
            }) && messages.last().is_some_and(|message| {
                message["role"] == "tool" && message["content"].to_string().contains("second")
            })
        }),
        "Pi should send the prior user message and the current socket's tool result."
    );
    let initial_reserve = before_tool
        .runtime_settings
        .as_ref()
        .unwrap()
        .reserve_tokens;
    let changed_reserve = if initial_reserve == 4096 { 8192 } else { 4096 };
    engine
        .save_runtime_options(
            serde_json::from_value(json!({
                "compaction":{"reserveTokens":changed_reserve}, "cacheWarming":"off"
            }))
            .unwrap(),
        )
        .unwrap();
    fs::write(project.join("CLAUDE.md"), "Changed project instructions.").unwrap();
    let (socket, third_tool) = workflow("third");
    let third = turn("Third fixture message", socket).await;
    tokio::time::timeout(Duration::from_secs(2), third_tool)
        .await
        .unwrap()
        .unwrap();
    let context = third.context.unwrap();
    assert!(!context.worker_reused && context.resumed);
    assert_eq!(
        third.assembly[0]
            .observations
            .as_ref()
            .unwrap()
            .runtime_settings
            .as_ref()
            .unwrap()
            .reserve_tokens,
        changed_reserve
    );
    let third_rules = third
        .assembly
        .first()
        .unwrap()
        .observations
        .as_ref()
        .unwrap()
        .rule_text
        .as_ref()
        .unwrap();
    assert!(third_rules.iter().any(|rule| rule.path
        == project.join("CLAUDE.md").to_string_lossy()
        && rule.text == "Changed project instructions."));
    assert_eq!(engine.parked_pi_workers(), 1);
    let (socket, fourth_tool) = workflow("fourth");
    let fourth = turn("Fourth fixture message", socket).await;
    tokio::time::timeout(Duration::from_secs(2), fourth_tool)
        .await
        .unwrap()
        .unwrap();
    assert!(fourth.context.unwrap().worker_reused);
    assert_eq!(
        engine.parked_pi_workers(),
        0,
        "Discard a worker whose loaded extension changed during the turn."
    );
    let (socket, fifth_tool) = workflow("fifth");
    let (_fifth, follow_up) = tokio::join!(turn("Fifth fixture message", socket), async {
        tokio::time::timeout(Duration::from_secs(30), fifth_started.notified())
            .await
            .unwrap();
        engine
            .live_pi_input(
                session,
                LivePiInput::FollowUp("Late fixture follow-up".into()),
            )
            .await
    });
    tokio::time::timeout(Duration::from_secs(2), fifth_tool)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        follow_up,
        Err("The active Pi turn ended before confirming the instruction.")
    );
    assert_eq!(
        engine.parked_pi_workers(),
        0,
        "Discard a worker with a live input handler that outlasts the primary prompt."
    );
    let (socket, sixth_tool) = workflow("sixth");
    let sixth = turn("Sixth fixture message", socket).await;
    tokio::time::timeout(Duration::from_secs(2), sixth_tool)
        .await
        .unwrap()
        .unwrap();
    let context = sixth.context.unwrap();
    assert!(!context.worker_reused && context.resumed);
    assert_eq!(engine.parked_pi_workers(), 1);
    let command = turn("/fixture-new", root.path().join("unused.sock")).await;
    assert_eq!(command.text, "Pi handled this as a command.");
    assert_eq!(engine.parked_pi_workers(), 0);
    let (socket, last_tool) = workflow("last");
    let last = turn("Last fixture message", socket).await;
    tokio::time::timeout(Duration::from_secs(2), last_tool)
        .await
        .unwrap()
        .unwrap();
    assert!(last.context.unwrap().resumed);
    let unrelated_directory = root.path().join("other-project");
    fs::create_dir(&unrelated_directory).unwrap();
    assert_eq!(
        engine
            .compact_pi("Claude", &unrelated_directory, session, "")
            .await
            .unwrap_err(),
        "This project has no matching saved Pi session."
    );
    let project_pi = project.join(".pi");
    fs::create_dir(&project_pi).unwrap();
    fs::write(project_pi.join("settings.json"), json!({
        "compaction":{"modelOverrides":{"claude-code-cli/fixture-chat":{"keepRecentTokens":140}}}
    }).to_string()).unwrap();
    engine
        .save_settings(PiSettings {
            project_resources: true,
            ..engine.settings()
        })
        .unwrap();
    engine
        .set_project_trust(&project, ProjectTrust::Deny)
        .unwrap();
    engine
        .save_runtime_options(
            serde_json::from_value(json!({
                "compaction":{"enabled":false,"keepRecentTokens":4000}
            }))
            .unwrap(),
        )
        .unwrap();
    assert!(
        engine
            .compact_pi(
                "Claude",
                &project,
                session,
                "Keep the fixture handover details."
            )
            .await
            .unwrap_err()
            .contains("Nothing to compact")
    );
    engine
        .set_project_trust(&project, ProjectTrust::Allow)
        .unwrap();
    let report = engine
        .compact_pi(
            "Claude",
            &project,
            session,
            "Keep the fixture handover details.",
        )
        .await
        .unwrap();
    assert!(
        report["summary"]
            .as_str()
            .unwrap()
            .starts_with("Saved fixture handover.")
    );
    assert!(
        report["estimated_tokens_after"]
            .as_u64()
            .is_some_and(|tokens| tokens > 0)
    );
    assert!(
        report["usage"]["output"]
            .as_u64()
            .is_some_and(|tokens| tokens >= 7)
    );
    let history = engine
        .session_history(&project, session, json!({"action":"tree"}))
        .await
        .unwrap();
    let receipt = &history["compaction"];
    assert_eq!(receipt["summary"], report["summary"]);
    assert_eq!(receipt["usage"]["input"], report["usage"]["input"]);
    assert!(
        receipt["retained"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| { message["text"] == "Last fixture message" })
    );
    assert!(
        !receipt["retained"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| { message["text"] == "First fixture message" })
    );
    let (socket, resumed_tool) = workflow("resumed");
    let resumed = turn("Resume after compaction", socket).await;
    tokio::time::timeout(Duration::from_secs(2), resumed_tool)
        .await
        .unwrap()
        .unwrap();
    let context = resumed.context.unwrap();
    assert!(context.resumed && !context.worker_reused);
    assert!(
        received.lock().unwrap().iter().any(|call| {
            let transmitted = call["messages"].to_string();
            transmitted.contains("Resume after compaction")
                && transmitted.contains("Saved fixture handover.")
                && transmitted.contains("Last fixture message")
                && !transmitted.contains("First fixture message")
        }),
        "The next provider request should contain the actual saved checkpoint and retained messages."
    );
    engine
        .save_runtime_options(
            serde_json::from_value(json!({
                "cacheWarming":"idle","compaction":{"enabled":false}
            }))
            .unwrap(),
        )
        .unwrap();
    // Subscribed before the turn, so the refresh's own event wakes the wait; the limit only stops a hang.
    let mut cache_updates = engine.pi_cache_updates();
    let warmed = turn(
        "Cache fixture initial request",
        root.path().join("cache.sock"),
    )
    .await;
    assert!(!warmed.context.unwrap().worker_reused);
    let report = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            if let Some(report) = engine.pi_cache_report(&project)
                && report["activity"]["completed"]
                    .as_u64()
                    .is_some_and(|count| count > 0)
            {
                break report;
            }
            cache_updates
                .changed()
                .await
                .expect("the engine keeps its cache update channel");
        }
    })
    .await
    .unwrap_or_else(|_| {
        panic!(
            "No refresh was recorded: {:?}",
            engine.pi_cache_report(&project)
        )
    });
    assert_eq!(report["activity"]["requests"], 1);
    assert_eq!(report["activity"]["with_cache_reads"], 1);
    assert_eq!(report["activity"]["usage"]["cacheRead"], 11500);
    let count_warm_requests = || {
        received
            .lock()
            .unwrap()
            .iter()
            .filter(|call| {
                (call["max_tokens"] == 1 || call["max_completion_tokens"] == 1)
                    && call["messages"].to_string().contains("Cache fixture")
            })
            .count()
    };
    assert_eq!(count_warm_requests(), 1);
    let reopened = turn(
        "Cache fixture follow-up",
        root.path().join("cache-second.sock"),
    )
    .await;
    assert!(reopened.context.unwrap().worker_reused);
    assert_eq!(
        engine.pi_cache_report(&project).unwrap()["activity"]["completed"],
        1
    );
    cache_updates.mark_unchanged();
    engine
        .save_runtime_options(serde_json::from_value(json!({"cacheWarming":"off"})).unwrap())
        .unwrap();
    assert_eq!(engine.parked_pi_workers(), 0);
    tokio::time::timeout(Duration::from_secs(60), async {
        while engine.pi_cache_report(&project).unwrap()["status"]["state"] != "inactive" {
            cache_updates
                .changed()
                .await
                .expect("the engine keeps its cache update channel");
        }
    })
    .await
    .expect("Stopping the idle worker should clear its refresh schedule.");
    let requests_when_stopped = count_warm_requests();
    let history = engine
        .session_history(&project, session, json!({"action":"tree"}))
        .await
        .unwrap();
    assert_eq!(history["cache"]["refreshes"], 1);
    assert_eq!(history["cache"]["usage"]["cacheRead"], 11500);
    tokio::time::sleep(Duration::from_millis(3200)).await;
    assert_eq!(count_warm_requests(), requests_when_stopped);
    job.abort();
}

/// The run that answers a chat's first message has its own operation id but writes the chat's history. Its idle
/// process keeps that history's write lock, so the chat's next message must find it and stop it.
#[tokio::test]
async fn a_chat_message_after_its_run_is_not_refused_by_the_runs_idle_process() {
    use axum::routing::post;
    use std::{fs, os::unix::fs::PermissionsExt, time::Duration};
    use tiller_providers::{ChatTools, Engine, PiSettings, ToolAccess};
    let root = tempfile::tempdir().unwrap();
    let runtime = root.path().join("runtime");
    let project = root.path().join("repo");
    fs::create_dir(&runtime).unwrap();
    fs::create_dir(&project).unwrap();
    let project = project.canonicalize().unwrap();
    let mut pi = install_pi(&runtime).unwrap();
    let claude = root.path().join("fixture-auth");
    fs::write(
        &claude,
        "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
    )
    .unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            let chunk = |delta: Value, reason: Value| {
                json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
                    "choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
            };
            let first = chunk(json!({"role":"assistant","content":"Fixture reply"}), Value::Null);
            let done = chunk(json!({}), json!("stop"));
            (
                [("content-type", "text/event-stream")],
                format!("data: {first}\n\ndata: {done}\n\ndata: [DONE]\n\n"),
            )
        }),
    );
    let job = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });
    let provider = root.path().join("fixture-provider.mjs");
    fs::write(
        &provider,
        format!(
            "export default pi => pi.registerProvider('claude-code-cli',{{baseUrl:'http://127.0.0.1:{port}/v1',apiKey:'loopback-fixture',api:'openai-completions',models:[{{id:'fixture-chat',name:'Fixture chat',reasoning:false,input:['text'],cost:{{input:0,output:0,cacheRead:0,cacheWrite:0}},contextWindow:16000,maxTokens:2048}}]}});"
        ),
    )
    .unwrap();
    pi.claude_bridge = provider.clone();
    let engine = Engine::new(runtime, claude, provider).unwrap().with_pi(pi);
    engine
        .save_settings(PiSettings {
            claude_model: Some("fixture-chat".into()),
            skills: false,
            native_mcp: false,
            extensions: false,
            project_resources: false,
            prompt_templates: false,
            themes: false,
            offline_catalog: true,
            ..PiSettings::default()
        })
        .unwrap();
    let chat = "22345678-1234-4234-8234-123456789012";
    engine
        .native_registry()
        .ensure_session(chat, &project)
        .unwrap();
    let socket = root.path().join("chat.sock");
    let turn = |operation: &'static str, access: ToolAccess, run_consultation: bool| {
        let (engine, project, socket) = (&engine, &project, &socket);
        async move {
            let call = engine.call_with_transcript(
                "Claude",
                project,
                operation,
                chat,
                "Fixture message",
                access,
                None,
                &[],
                Some(ChatTools {
                    socket,
                    can_ask: true,
                    can_assign: false,
                    run_consultation,
                    review_edits: false,
                    can_start: false,
                    system_prompt: "Fixture chat system prompt.",
                    model: None,
                    require_exact_model: false,
                }),
                |_, _| {},
                |_| {},
            );
            tokio::time::timeout(Duration::from_secs(45), call)
                .await
                .expect("Bundled Pi should complete the fixture turn.")
        }
    };
    turn("the-run", ToolAccess::Project, true).await.unwrap();
    assert_eq!(engine.parked_pi_workers(), 1);
    let next = turn(chat, ToolAccess::ReadOnly, false).await;
    assert_eq!(next.map(|reply| reply.text).unwrap(), "Fixture reply");
    assert_eq!(engine.parked_pi_workers(), 1, "one process per history");
    job.abort();
}

/// Use a subprocess so the missing installation cannot change other tests' HOME or PATH.
#[tokio::test]
async fn missing_claude_installation_is_unavailable_before_a_turn() {
    const CHILD: &str = "TILLER_TEST_MISSING_CLAUDE_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let home = tempfile::tempdir().unwrap();
        let no_cli = home.path().join("nonexistent-claude");
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "missing_claude_installation_is_unavailable_before_a_turn",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("HOME", home.path())
            .env("PATH", "/usr/bin:/bin")
            .env("WORKBENCH_CLAUDE", no_cli)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "isolated missing Claude test failed:\n{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr),
        );
        return;
    }

    let state = tempfile::tempdir().unwrap();
    let runner = Runner::open_with_pi(
        state.path(),
        ORIGIN.into(),
        Some(install_pi(state.path()).unwrap()),
    )
    .unwrap();
    let (status, models) = call(&runner.router(), "/api/settings/pi/models", None).await;
    assert_eq!(status, StatusCode::OK, "{models}");
    assert_eq!(
        models["claude"],
        json!([]),
        "the desktop offers Claude aliases even though it cannot launch Claude Code"
    );
    assert!(
        models["available"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["provider"] != "claude-code-cli"),
        "the unified model picker still exposes the missing provider"
    );
    assert!(
        models["claude_problem"]
            .as_str()
            .is_some_and(|problem| problem.contains("Install Claude Code")),
        "{models}"
    );

    let project = tempfile::tempdir().unwrap();
    let router = runner.router();
    let (status, registered) = call(
        &router,
        "/api/projects",
        Some(json!({"path": project.path()})),
    )
    .await;
    assert!(status.is_success(), "{registered}");
    let id = registered["id"].as_str().unwrap();
    let teams = format!("/api/v1/projects/{id}/teams");
    let (status, board) = call(&router, &teams, None).await;
    assert_eq!(status, StatusCode::OK, "{board}");
    let mut spec = board["templates"][0]["spec"].clone();
    spec["managerModel"] = json!({"provider":"claude-code-cli","id":"haiku"});
    spec["source"] = json!({"kind":"goal","text":"Write a README."});
    spec["limits"]["dailyTokens"] = json!(500_000);
    spec["lanes"] = json!([]);
    let (status, rejected) = call(
        &router,
        &format!("{teams}/commands"),
        Some(
            json!({"requestId":"missing-manager","teamId":null,"revision":null,
            "command":{"kind":"create","spec":spec}}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{rejected}");
    assert_eq!(rejected["error"], models["claude_problem"]);
    let (_, board) = call(&router, &teams, None).await;
    assert_eq!(board["teams"], json!([]));
}

/// A real Pi RPC turn, with a disposable local Claude CLI stand-in. No provider network or saved profile is used.
#[tokio::test]
async fn tagged_chat_abort_keeps_partial_history_and_the_next_turn_after_restart() {
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        sync::{Arc, Mutex},
        time::Duration,
    };
    use tiller_providers::{Engine, PiSettings, ToolAccess, TurnError};
    const CHILD: &str = "TILLER_TEST_TAGGED_ABORT_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let isolated = tempfile::tempdir().unwrap();
        let home = isolated.path().join("home");
        let agent = isolated.path().join("pi-agent");
        let user_runtime = isolated.path().join("xdg-runtime");
        fs::create_dir(&home).unwrap();
        fs::create_dir(&agent).unwrap();
        fs::create_dir(&user_runtime).unwrap();
        fs::set_permissions(&user_runtime, fs::Permissions::from_mode(0o700)).unwrap();
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tagged_chat_abort_keeps_partial_history_and_the_next_turn_after_restart",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("HOME", &home)
            .env("PI_CODING_AGENT_DIR", &agent)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", home.join(".local/share"))
            .env("XDG_CACHE_HOME", home.join(".cache"))
            .env("XDG_RUNTIME_DIR", &user_runtime)
            .env(
                "DBUS_SESSION_BUS_ADDRESS",
                format!("unix:path={}", user_runtime.join("no-bus").display()),
            )
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "isolated abort fixture failed:\n{}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr),
        );
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let runtime = root.path().join("runtime");
    let project = root.path().join("project");
    fs::create_dir(&runtime).unwrap();
    fs::create_dir(&project).unwrap();
    let project = project.canonicalize().unwrap();
    let pi = install_pi(&runtime).unwrap();
    let fake = root.path().join("claude-fixture");
    let pid_path = root.path().join("slow-child.pid");
    let script = r##"#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'})); process.exit(0); }
if (args.includes('--version')) { console.log('2.0.0 (Claude Code)'); process.exit(0); }
let input = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  const out = value => process.stdout.write(JSON.stringify(value) + '\n');
  const text = input.includes('SECOND_FIXTURE') ? 'second receipt' : 'partial receipt';
  fs.writeFileSync(@PID_FILE@, String(process.pid));
  out({type:'stream_event',event:{type:'message_start',message:{role:'assistant',content:[]}}});
  out({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}});
  out({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}});
  if (!input.includes('SECOND_FIXTURE')) { setTimeout(() => process.exit(0), 30000); return; }
  out({type:'stream_event',event:{type:'content_block_stop',index:0}});
  out({type:'stream_event',event:{type:'message_stop'}});
  out({type:'assistant',message:{content:[{type:'text',text}]}});
  out({type:'result',subtype:'success',is_error:false,result:text,usage:{input_tokens:1,output_tokens:1}});
  process.exit(0);
});
"##.replace("@PID_FILE@", &json!(pid_path.to_string_lossy()).to_string());
    fs::write(&fake, script).unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let bridge = pi.claude_bridge.clone();
    let engine = Engine::new(runtime.clone(), fake.clone(), bridge.clone())
        .unwrap()
        .with_pi(pi);
    engine
        .save_settings(PiSettings {
            claude_model: Some("sonnet".into()),
            skills: false,
            native_mcp: false,
            extensions: false,
            project_resources: false,
            prompt_templates: false,
            themes: false,
            offline_catalog: true,
            ..PiSettings::default()
        })
        .unwrap();
    engine
        .save_runtime_options(serde_json::from_value(json!({"cacheWarming":"off"})).unwrap())
        .unwrap();
    let chat = "42345678-1234-4234-8234-123456789012";
    engine
        .native_registry()
        .ensure_session(chat, &project)
        .unwrap();
    let partial = Arc::new(Mutex::new(String::new()));
    let captured = Arc::clone(&partial);
    let turn = engine.call_with_chat_tools_tagged(
        "Claude",
        &project,
        chat,
        "FIRST_FIXTURE",
        ToolAccess::ReadOnly,
        None,
        &[],
        None,
        "fixture-turn-a",
        |_, _| {},
        move |delta| {
            if let Some(delta) = delta {
                captured.lock().unwrap().push_str(delta);
            }
        },
    );
    let stop = async {
        let operation = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                if engine.pi_live_registration_id(chat).as_deref() == Some("fixture-turn-a")
                    && partial.lock().unwrap().contains("partial receipt")
                    && let Some(operation) = engine.pi_live_turn_id(chat)
                {
                    break operation;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("the fixture turn should stream before stop");
        assert!(
            engine
                .abort_pi_turn(chat, "fixture-turn-a", "stale-turn")
                .await
                .is_err(),
            "a stale identity must not stop the turn"
        );
        let pid: i32 = fs::read_to_string(&pid_path).unwrap().parse().unwrap();
        engine
            .abort_pi_turn(chat, "fixture-turn-a", &operation)
            .await
            .expect("Pi must acknowledge the abort command");
        pid
    };
    let (result, stopped_pid) = tokio::join!(turn, stop);
    assert!(
        matches!(result, Err(TurnError::Aborted { .. })),
        "an RPC acknowledgement alone is not an aborted result"
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        while unsafe { libc::kill(stopped_pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the fixture provider process should exit");
    let after_stop = engine.native_registry().entries(chat).unwrap();
    assert!(after_stop.iter().any(|row| {
        row["message"]["role"] == "assistant"
            && row["message"]["stopReason"] == "aborted"
            && row["message"]["content"]
                .to_string()
                .contains("partial receipt")
    }));
    let next = tokio::time::timeout(
        Duration::from_secs(30),
        engine.call_with_chat_tools_tagged(
            "Claude",
            &project,
            chat,
            "SECOND_FIXTURE",
            ToolAccess::ReadOnly,
            None,
            &[],
            None,
            "fixture-turn-b",
            |_, _| {},
            |_| {},
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(next.text, "second receipt");
    // Initial runs route controls by run ID while their saved history can belong to the chat.
    let run = "run-fixture";
    let run_chat = "52345678-1234-4234-8234-123456789012";
    engine
        .native_registry()
        .ensure_session(run_chat, &project)
        .unwrap();
    let run_partial = Arc::new(Mutex::new(String::new()));
    let captured_run = Arc::clone(&run_partial);
    let run_turn = engine.call_with_transcript_tagged(
        "Claude",
        &project,
        run,
        run_chat,
        "FIRST_FIXTURE",
        ToolAccess::ReadOnly,
        None,
        &[],
        None,
        "run-generation-b",
        |_, _| {},
        move |delta| {
            if let Some(delta) = delta {
                captured_run.lock().unwrap().push_str(delta);
            }
        },
    );
    let run_stop = async {
        let operation = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                if engine.pi_live_registration_id(run).as_deref() == Some("run-generation-b")
                    && run_partial.lock().unwrap().contains("partial receipt")
                    && let Some(operation) = engine.pi_live_turn_id(run)
                {
                    break operation;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("the run should stream before stop");
        assert!(
            engine
                .abort_pi_turn(run, "run-generation-a", &operation)
                .await
                .is_err()
        );
        let pid: i32 = fs::read_to_string(&pid_path).unwrap().parse().unwrap();
        engine
            .abort_pi_turn(run, "run-generation-b", &operation)
            .await
            .unwrap();
        pid
    };
    let (run_result, run_pid) = tokio::join!(run_turn, run_stop);
    assert!(
        matches!(run_result, Err(TurnError::Aborted { ref partial, .. }) if partial.contains("partial receipt"))
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        while unsafe { libc::kill(run_pid, 0) } == 0 {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("the stopped run provider must exit");
    drop(engine);
    let reopened = Engine::new(runtime.clone(), fake, bridge).unwrap();
    let history = reopened.native_registry().entries(chat).unwrap();
    let run_history = reopened.native_registry().entries(run_chat).unwrap();
    assert!(run_history.iter().any(|row| {
        row["message"]["stopReason"] == "aborted"
            && row["message"]["content"]
                .to_string()
                .contains("partial receipt")
    }));
    assert!(
        history
            .iter()
            .any(|row| row["message"]["role"] == "assistant"
                && row["message"]["stopReason"] == "aborted")
    );
    assert!(history.iter().any(|row| {
        row["message"]["role"] == "assistant"
            && row["message"]["stopReason"] == "stop"
            && row["message"]["content"]
                .to_string()
                .contains("second receipt")
    }));
}

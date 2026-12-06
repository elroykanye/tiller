use axum::{Json, Router, http::StatusCode, response::IntoResponse, routing::post};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};
use tiller_desktop::install_pi;
use tiller_providers::{Engine, LivePiInput, PiSettings, ToolAccess};
use tokio::sync::Notify;

#[tokio::test]
async fn native_retry_recovers_and_only_confirms_a_real_cancellation() {
    let root = tempfile::tempdir().unwrap();
    let runtime = root.path().join("runtime");
    let project = root.path().join("project");
    fs::create_dir(&runtime).unwrap();
    fs::create_dir(&project).unwrap();
    let mut pi = install_pi(&runtime).unwrap();
    let auth = root.path().join("fixture-auth");
    fs::write(
        &auth,
        "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
    )
    .unwrap();
    fs::set_permissions(&auth, fs::Permissions::from_mode(0o700)).unwrap();
    let provider = root.path().join("provider.mjs");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    fs::write(&provider, format!(r#"
export default pi=>pi.registerProvider('claude-code-cli',{{
  baseUrl:'http://127.0.0.1:{port}/v1',apiKey:'local-fixture',api:'openai-completions',
  models:[{{id:'fixture-chat',name:'Fixture chat',reasoning:false,input:['text'],cost:{{input:0,output:0,cacheRead:0,cacheWrite:0}},contextWindow:16000,maxTokens:2048}}]
}});
"#)).unwrap();
    pi.claude_bridge = provider.clone();
    let engine = Engine::new(runtime, auth, provider).unwrap().with_pi(pi);
    engine
        .save_settings(PiSettings {
            claude_model: Some("fixture-chat".into()),
            project_resources: false,
            native_mcp: false,
            extensions: false,
            skills: false,
            context_files: false,
            offline_catalog: true,
            ..PiSettings::default()
        })
        .unwrap();
    engine.save_runtime_options(serde_json::from_value(json!({"compaction":{"enabled":false},
        "retry":{"enabled":true,"maxRetries":1,"baseDelayMs":3000,"provider":{"maxRetries":0}}}
    )).unwrap()).unwrap();
    let started = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let recovery_requests = Arc::new(AtomicUsize::new(0));
    let cancelled_requests = Arc::new(AtomicUsize::new(0));
    let server = {
        let started = started.clone();
        let release = release.clone();
        let recovery_requests = recovery_requests.clone();
        let cancelled_requests = cancelled_requests.clone();
        Router::new().route(
            "/v1/chat/completions",
            post(move |Json(input): Json<Value>| {
                let started = started.clone();
                let release = release.clone();
                let recovery_requests = recovery_requests.clone();
                let cancelled_requests = cancelled_requests.clone();
                async move {
                    let messages = input["messages"].to_string();
                    if messages.contains("Fixture cancel retry") {
                        cancelled_requests.fetch_add(1, Ordering::Relaxed);
                        unavailable()
                    } else if messages.contains("Fixture recover retry") {
                        if recovery_requests.fetch_add(1, Ordering::Relaxed) == 0 {
                            unavailable()
                        } else {
                            fixture_reply()
                        }
                    } else if messages.contains("Fixture independent session") {
                        fixture_reply()
                    } else {
                        assert!(messages.contains("Fixture live request"));
                        started.notify_one();
                        release.notified().await;
                        fixture_reply()
                    }
                }
            }),
        )
    };
    let server = tokio::spawn(async move {
        axum::serve(listener, server).await.unwrap();
    });
    let session = "12345678-1234-4234-8234-123456789012";
    let (reply, cancel) = tokio::time::timeout(Duration::from_secs(240), async {
        tokio::join!(
            engine.call_with_images(
                "Claude",
                &project,
                session,
                "Fixture live request",
                ToolAccess::ReadOnly,
                None,
                &[],
                |_, _| {},
                |_| {}
            ),
            async {
                started.notified().await;
                // The bundled Pi process and its local HTTP fixture keep running
                // while the host clock crosses the former whole-turn deadline.
                tokio::time::pause();
                tokio::time::advance(Duration::from_secs(190)).await;
                tokio::time::resume();
                let independent = engine
                    .call_with_images(
                        "Claude",
                        &project,
                        "12345678-1234-4234-8234-123456789015",
                        "Fixture independent session",
                        ToolAccess::ReadOnly,
                        None,
                        &[],
                        |_, _| {},
                        |_| {},
                    )
                    .await
                    .unwrap();
                assert_eq!(independent.text, "Fixture reply");
                let cancel = engine.live_pi_input(session, LivePiInput::AbortRetry).await;
                release.notify_one();
                cancel
            }
        )
    })
    .await
    .unwrap();
    assert_eq!(reply.unwrap().text, "Fixture reply");
    assert_eq!(cancel, Err("Pi is not waiting to retry this request."));
    let scheduled = Notify::new();
    let cancelled_session = "12345678-1234-4234-8234-123456789013";
    let (reply, cancel) = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(
            engine.call_with_images(
                "Claude",
                &project,
                cancelled_session,
                "Fixture cancel retry",
                ToolAccess::ReadOnly,
                None,
                &[],
                |activity, _| {
                    if activity.is_some_and(|event| event.starts_with("Pi retry 1 of 1")) {
                        scheduled.notify_one();
                    }
                },
                |_| {}
            ),
            async {
                scheduled.notified().await;
                let retry = engine.pi_retry_status(cancelled_session).unwrap();
                assert_eq!(
                    (retry.attempt, retry.max_attempts, retry.reason),
                    (1, 1, "provider_unavailable")
                );
                assert!(retry.next_attempt_at_ms > 0);
                assert_eq!(
                    engine.cancel_pi_retry(cancelled_session, "old-retry").await,
                    Err("Pi is not waiting to retry this request.")
                );
                engine.cancel_pi_retry(cancelled_session, &retry.id).await
            }
        )
    })
    .await
    .unwrap();
    assert_eq!(cancel, Ok(()));
    assert!(matches!(reply, Err(problem) if problem.to_string().contains("Pi retry cancelled.")));
    assert_eq!(cancelled_requests.load(Ordering::Relaxed), 1);
    assert!(engine.pi_retry_status(cancelled_session).is_none());

    let recovered_session = "12345678-1234-4234-8234-123456789014";
    let recovered = tokio::time::timeout(
        Duration::from_secs(30),
        engine.call_with_images(
            "Claude",
            &project,
            recovered_session,
            "Fixture recover retry",
            ToolAccess::ReadOnly,
            None,
            &[],
            |_, _| {},
            |_| {},
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(recovered.text, "Fixture reply");
    assert!(
        recovered
            .events
            .iter()
            .any(|event| event.starts_with("Pi retry 1 of 1"))
    );
    assert!(
        recovered
            .events
            .iter()
            .any(|event| event == "Pi retry recovered.")
    );
    assert_eq!(recovery_requests.load(Ordering::Relaxed), 2);
    assert!(engine.pi_retry_status(recovered_session).is_none());
    server.abort();
}

fn unavailable() -> axum::response::Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({"error":{"message":"Service unavailable","type":"server_error"}})),
    )
        .into_response()
}

fn fixture_reply() -> axum::response::Response {
    let delta = json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
        "choices":[{"index":0,"delta":{"role":"assistant","content":"Fixture reply"},"finish_reason":null}]});
    let done = json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"fixture-chat",
        "choices":[{"index":0,"delta":{},"finish_reason":"stop"}]});
    (
        StatusCode::OK,
        [("content-type", "text/event-stream")],
        format!("data: {delta}\n\ndata: {done}\n\ndata: [DONE]\n\n"),
    )
        .into_response()
}

//! HP harness (Manager item 3, 7 Dec, approved by Elroy): one real PA reply through the bundled Pi on GPT.
//! Run once, by hand, only as below; it is #[ignore] so no suite ever runs it:
//!
//!   HOME=$(mktemp -d) PI_CODING_AGENT_DIR=$REAL_HOME/.pi/agent \
//!     cargo test -p tiller-desktop --test pa_real_pi -- --ignored --nocapture
//!
//! Tiller's state is a fresh tempdir, never the installed Tiller's profile. Pi signs in with the ChatGPT subscription
//! in PI_CODING_AGENT_DIR (auth.json, never opened by this test). HOME is a tempdir so nothing finds the Claude Code
//! sign-in under the real HOME. It sends one fixed message and logs only PA's reply and the model id.
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use std::time::Duration;
use tiller_desktop::ORIGIN;
use tiller_server::Runner;
use tower::ServiceExt;

const MESSAGE: &str = "Reply with the single word READY.";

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
                .body(data.map_or_else(Body::empty, |v| Body::from(v.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn request(router: &Router, path: &str, data: Option<Value>) -> Value {
    let (status, value) = call(router, path, data).await;
    assert!(status.is_success(), "{path}: {status} {value}");
    value
}

#[tokio::test]
#[ignore = "real ChatGPT subscription: run once by hand, as the file header says"]
async fn pa_replies_through_real_pi_on_gpt() {
    // Refuse to run anywhere the Claude Code sign-in could be reached, or without the approved Pi agent dir.
    let home = std::path::PathBuf::from(std::env::var_os("HOME").expect("HOME"));
    assert!(
        !home.join(".claude").exists(),
        "HOME must be an empty tempdir, not a home with a Claude sign-in"
    );
    let agent = std::path::PathBuf::from(
        std::env::var_os("PI_CODING_AGENT_DIR")
            .expect("set PI_CODING_AGENT_DIR to the Pi agent dir"),
    );
    assert!(
        agent.join("auth.json").is_file(),
        "PI_CODING_AGENT_DIR has no Pi sign-in"
    );

    let state = tempfile::tempdir().unwrap();
    let bundled = tiller_desktop::install_pi(state.path()).unwrap();
    let runner = Runner::open_with_pi(state.path(), ORIGIN.into(), Some(bundled)).unwrap();
    runner.start_queued().await;
    let router = runner.router();

    let pa = request(&router, "/api/pa", None).await;
    let chat = pa["chatId"].as_str().expect("PA chat id").to_owned();
    let models = request(&router, "/api/settings/pi/models", None).await;
    let model_id = models["default_gpt"]
        .as_str()
        .filter(|id| !id.is_empty())
        .expect("Pi names no default GPT model")
        .to_owned();
    let moved = request(
        &router,
        &format!("/api/chats/{chat}"),
        Some(json!({"action":"model","provider":"GPT","model_id":model_id})),
    )
    .await;
    assert_eq!(moved["chat"], json!({"model":"GPT","model_id":model_id}));

    request(&router, &format!("/api/chats/{chat}/messages"),
        Some(json!({"text":MESSAGE,"chat_model":"GPT","run_model":"GPT","auto":false,"manual":false,"request_id":"5e0c0000000040008000000000000a01"}))).await;
    let reply = tokio::time::timeout(Duration::from_secs(180), async {
        loop {
            let state = request(&router, "/api/state", None).await;
            let chat = state["chats"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == chat.as_str())
                .cloned()
                .expect("PA chat in state");
            let messages = chat["messages"].as_array().cloned().unwrap_or_default();
            let asked = messages
                .iter()
                .position(|m| m["speaker"] == "You" && m["text"] == MESSAGE);
            if let (Some(at), false) = (asked, chat["busy"].as_bool().unwrap_or(true))
                && let Some(answer) = messages[at + 1..].iter().find(|m| m["speaker"] != "You")
            {
                break (
                    answer["speaker"].as_str().unwrap_or("").to_owned(),
                    answer["text"].as_str().unwrap_or("").to_owned(),
                    chat["model_id"].clone(),
                );
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("PA did not reply within 180 s");
    println!(
        "PA reply (speaker {:?}, chat model id {}): {:?}",
        reply.0, reply.2, reply.1
    );
    assert_eq!(
        reply.2,
        json!(model_id),
        "the reply must come from the GPT model PA was moved to"
    );
    assert_eq!(
        reply.1.trim().trim_end_matches('.').to_ascii_uppercase(),
        "READY",
        "PA's reply was not the engine's READY"
    );
}

// The fixture model shared by the managed-chat tests (workspace_delivery.rs) and the native window walk (native.rs): a
// disposable bundled Pi whose providers point at a local OpenAI-compatible endpoint, and the endpoint's answers. The real
// Pi CLI still runs every turn; only the model behind it is the fixture. Moved here from workspace_delivery.rs (HP,
// 7 Dec) so the native parked-team walk reuses the same wiring and the same planning-fail answer instead of a copy.
#![allow(dead_code)]
use serde_json::json;
use std::{fs, path::Path};
use tiller_server::PiRuntime;

/// What the fixture Manager answers to its planning request in the planning-fail case: no team_plan call, so the engine
/// parks the plan (workspace_delivery.rs manager_parks_once_when_plan_turn_settles_without_plan, GPT 699bb00).
pub const PLAN_FAIL_ANSWER: &str = "I cannot propose a plan without a clear goal.";

/// Whether the latest user message is the Manager's planning request (its key is team-plan or team-plan-<n>).
pub fn asks_for_plan(latest: &str) -> bool {
    latest.contains("team-plan")
}

/// The Team fixture's plan: one unassigned task, proposed through the team_plan tool (`source_ref` null or a ref).
pub fn team_plan_call(source_ref: serde_json::Value) -> (&'static str, serde_json::Value) {
    (
        "team_plan",
        json!({"text":"Create the requested page.","tasks":[{"title":"Write hello-world.html","laneId":null,"sourceRef":source_ref}]}),
    )
}

/// One streamed chat completion: a tool call when `tool` is given, otherwise the answer text.
pub fn fixture_completion(
    turn: usize,
    tool: Option<(&str, serde_json::Value)>,
    answer: &str,
) -> ([(&'static str, &'static str); 1], String) {
    let (delta, reason) = if let Some((name, arguments)) = tool {
        (
            json!({"role":"assistant","tool_calls":[{"index":0,"id":format!("fixture_{turn}"),
            "type":"function","function":{"name":name,"arguments":arguments.to_string()}}]}),
            "tool_calls",
        )
    } else {
        (json!({"role":"assistant","content":answer}), "stop")
    };
    let first = json!({"id":"fixture","object":"chat.completion.chunk","created":1,
        "model":"fixture-chat","choices":[{"index":0,"delta":delta,"finish_reason":null}]});
    let mut done = json!({"id":"fixture","object":"chat.completion.chunk","created":1,
        "model":"fixture-chat","choices":[{"index":0,"delta":{},"finish_reason":reason}]});
    if std::env::var_os("TILLER_VERIFY_TEAM_GPT_BUDGET").is_some() {
        done["usage"] = json!({"prompt_tokens":10,"completion_tokens":1,"total_tokens":11});
    }
    (
        [("content-type", "text/event-stream")],
        format!("data: {first}\n\ndata: {done}\n\ndata: [DONE]\n\n"),
    )
}

/// Writes the Pi extension that registers `provider_ids` (a JS array literal) against the endpoint on `port`, with
/// `extra` JS run inside the extension (a test's gate).
pub fn write_provider(provider: &Path, port: u16, provider_ids: &str, extra: &str) {
    fs::write(
        provider,
        format!(
            r#"
import {{existsSync,writeFileSync}} from 'node:fs';
export default pi => {{
  for (const id of {provider_ids}) pi.registerProvider(id,{{
    baseUrl:'http://127.0.0.1:{port}/v1',apiKey:'fixture-local',api:'openai-completions',
    models:['fixture-chat','fixture-alt'].map(id=>({{id,name:id,reasoning:false,input:['text'],
      cost:{{input:0,output:0,cacheRead:0,cacheWrite:0}},contextWindow:16000,maxTokens:2048}}))
  }});
{extra}
}};
"#
        ),
    )
    .unwrap();
}

/// Injects the provider extension into this disposable bundle before either provider can make an API request: the
/// bundle's cli.js becomes a wrapper (after `prelude`) that adds the extension and runs the original CLI.
pub fn wrap_cli(bundled: &mut PiRuntime, provider: &Path, prelude: &str) {
    let cli = bundled.sdk.with_file_name("cli.js");
    fs::rename(&cli, cli.with_file_name("fixture-cli-original.js")).unwrap();
    fs::write(&cli, format!(
        "{}\nif (process.argv.includes('openai-codex') || process.argv.includes('fixture-provider')) process.argv.push('--extension', {});\nawait import('./fixture-cli-original.js');\n",
        prelude, json!(provider)
    )).unwrap();
    bundled.claude_bridge = provider.to_path_buf();
}

/// The launch settings that make Pi use the fixture models offline (provider-assets/tiller-pi-launch.json).
pub fn write_launch(state: &Path, skills: bool) {
    let assets = state.join("provider-assets");
    fs::create_dir_all(&assets).unwrap();
    fs::write(
        assets.join("tiller-pi-launch.json"),
        json!({
            "gpt_model":"fixture-chat","claude_model":"fixture-chat","offline_catalog":true,
            "context_files":false,"project_resources":skills,"native_mcp":false,
            "extensions":false,"skills":skills,"capture_requests":false
        })
        .to_string(),
    )
    .unwrap();
}

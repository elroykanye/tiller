// The native tour (scripts/check-native-tour): the real window, the real WebKit view and the in-process engine, driven
// by tour.js through every screen and state with real X input. Before any build reaches Elroy, the tour has to come back
// with no open flags.
//
// Everything it shows is labelled demo data that lives only in this run's throwaway folder: a git project with history,
// and a local fixture model (a loopback chat-completions server that the real bundled Pi CLI talks to) that drives the solo
// tasks and a three-lane team into real states. Nothing is written to any shared system.
//
// IPC from tour.js: TRACE, POINT x y, HOVER x y, DRAG x1 y1 x2 y2, TYPE text, KEY chord, RESIZE w h, NOTOOLTIP id,
// FRAME id, STEP {json}, GEOM {json}, then PASS. STEP and GEOM lines are appended to <TILLER_TOUR_OUT>/steps.jsonl and
// frames are saved to <TILLER_TOUR_OUT>/frames.
use axum::Router;
use gtk::{gdk::prelude::WindowExtManual, prelude::*};
use serde_json::{Value, json};
use std::{
    cell::RefCell, fs, io::Write, os::unix::fs::PermissionsExt, path::Path, process::Command,
    rc::Rc, time::Duration,
};
use tiller_desktop::{ORIGIN, install_pi, webview};
use tiller_server::Runner;
use tokio::runtime::Runtime;
use wry::{WebContext, WebViewBuilderExtUnix};
#[path = "common/xinput.rs"]
mod xinput;
use xinput::{real_click, real_drag, real_key, real_move, real_type_text};

fn main() {
    // The fixture's own logic is checked first, with no display needed, so `cargo test --test native-tour` proves it.
    fixture_self_check();
    if std::env::var_os("TILLER_TOUR").is_none() {
        println!("Run scripts/check-native-tour; it sets TILLER_TOUR and a private display.");
        return;
    }
    let out = std::path::PathBuf::from(
        std::env::var_os("TILLER_TOUR_OUT").expect("TILLER_TOUR_OUT names the output folder"),
    );
    fs::create_dir_all(out.join("frames")).unwrap();
    let folder = tempfile::tempdir().unwrap();
    // No real Pi agent folder and no real Claude sign-in: the runtime sees an empty agent folder and a fixture that reports
    // a signed-in subscription. Set before any thread starts.
    let agent = folder.path().join("empty-pi-agent");
    fs::create_dir(&agent).unwrap();
    let claude = folder.path().join("fixture-claude-auth");
    fs::write(&claude, "#!/bin/sh\n[ \"$*\" = 'auth status --json' ] || exit 42\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n").unwrap();
    fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
    unsafe {
        std::env::set_var("PI_CODING_AGENT_DIR", &agent);
        std::env::set_var("WORKBENCH_CLAUDE", &claude);
    }
    tour(folder.path(), &out);
}

fn git(args: &[&str], dir: &Path) {
    let ok = Command::new("git")
        .args([
            "-c",
            "user.name=Demo author",
            "-c",
            "user.email=demo@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}

/// The demo project: a small git repository with a few commits of history.
fn demo_project(project: &Path) {
    fs::create_dir_all(project.join("src")).unwrap();
    fs::create_dir_all(project.join("docs")).unwrap();
    git(&["init", "-q", "-b", "main"], project);
    fs::write(
        project.join("README.md"),
        "# Demo garden\n\nDemo data for the Tiller tour.\n\n**Important** and `inline`.\n",
    )
    .unwrap();
    git(&["add", "."], project);
    git(&["commit", "-qm", "Start the demo garden"], project);
    fs::write(
        project.join("course.md"),
        "Lavender grows best in direct sunlight.\n",
    )
    .unwrap();
    fs::write(
        project.join("src/math.mjs"),
        "export const double = value => value * 2;\n",
    )
    .unwrap();
    git(&["add", "."], project);
    git(
        &["commit", "-qm", "Add the planting course and math helpers"],
        project,
    );
    fs::write(
        project.join("src/strings.mjs"),
        "export const shout = text => text.toUpperCase();\n",
    )
    .unwrap();
    fs::write(
        project.join("docs/guide.md"),
        "# Guide\n\nWater in the morning.\n",
    )
    .unwrap();
    git(&["add", "."], project);
    git(
        &["commit", "-qm", "Add string helpers and the watering guide"],
        project,
    );
}

/// The text of a chat message's content, whether a string or a list of parts.
fn content_text(message: &Value) -> String {
    match &message["content"] {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        other => other.to_string(),
    }
}

/// What the fixture model does next, read from the conversation so far. Solo tasks are recognised by their "Tour:" title,
/// the team manager by the "Tour demo" goal, and lane assignments by the engine's own assignment wording.
fn tour_reply(messages: &[Value]) -> (Option<(&'static str, Value)>, Option<&'static str>, String) {
    let users: Vec<String> = messages
        .iter()
        .filter(|m| m["role"] == "user")
        .map(content_text)
        .collect();
    let all = users.join("\n");
    let start = messages
        .iter()
        .rposition(|m| m["role"] == "user")
        .unwrap_or(0);
    let steps = messages[start..]
        .iter()
        .filter(|m| m["role"] == "tool")
        .count();
    // Only this turn counts: a lane keeps one session across tasks, so an earlier task's calls must not stand in for this one's.
    let invoked = |name: &str| {
        messages[start..]
            .iter()
            .flat_map(|m| m["tool_calls"].as_array().into_iter().flatten())
            .any(|c| c["function"]["name"] == name)
    };
    let latest = users
        .iter()
        .rev()
        .find(|u| u.contains("Work on the approved team task"))
        .cloned()
        .unwrap_or_default();
    if !latest.is_empty() {
        // The id after "taskId", whether the task JSON is plain or escaped inside the message (\"taskId\":\"…\").
        let task: String = latest
            .split("taskId")
            .nth(1)
            .unwrap_or_default()
            .trim_start_matches(|c: char| c == '\\' || c == '"' || c == ':' || c.is_whitespace())
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        // Each of the plan's three tasks does and reports its own work, picked by the title the assignment carries.
        let (path, content, summary) = if latest.contains("README links") {
            (
                "LINKS.md",
                "# Links\n\nEvery README link was checked by a lane.\n",
                "Checked the README links; all of them resolve.",
            )
        } else if latest.contains("helper names") {
            (
                "HELPERS.md",
                "# Helper names\n\n- double and triple read clearly.\n",
                "Reviewed the helper names; double and triple read clearly.",
            )
        } else {
            (
                "CHANGELOG.md",
                "# Changelog\n\n- Demo entry written by a lane.\n",
                "Wrote the demo CHANGELOG entry for review.",
            )
        };
        return match steps {
            0 => (
                Some(("read", json!({"path":"README.md"}))),
                None,
                String::new(),
            ),
            1 => (
                Some(("write", json!({"path":path,"content":content}))),
                None,
                String::new(),
            ),
            2 if !invoked("team_finish") => (
                Some((
                    "team_finish",
                    json!({"taskId":task,"outcome":"ready_for_review",
                "summary":summary}),
                )),
                None,
                String::new(),
            ),
            _ => (None, None, "Finished the demo lane task.".into()),
        };
    }
    if all.contains("Tour demo") {
        // The plan is submitted once per conversation. The engine wakes the manager again for its periodic checks (frame
        // 112: each wake re-submitted the plan and repeated "Plan submitted for your approval."), so a later wake only
        // reports that it checked.
        let planned_before = messages[..start]
            .iter()
            .flat_map(|m| m["tool_calls"].as_array().into_iter().flatten())
            .any(|c| c["function"]["name"] == "team_plan");
        if planned_before {
            let check = messages[..start]
                .iter()
                .filter(|m| m["role"] == "user")
                .count();
            return (
                None,
                None,
                format!("Check {check}: the team has nothing new since the plan."),
            );
        }
        if !invoked("team_plan") {
            return (
                Some((
                    "team_plan",
                    json!({"text":"Tidy the demo docs and helpers in three small steps.","tasks":[
                {"title":"Write the demo CHANGELOG entry","laneId":null,"sourceRef":null},
                {"title":"Check the README links","laneId":null,"sourceRef":null},
                {"title":"Review the helper names","laneId":null,"sourceRef":null}]}),
                )),
                None,
                String::new(),
            );
        }
        return (None, None, "Plan submitted for your approval.".into());
    }
    // Solo project runs (POST /runs, the New task sheet) ask for the change as one fenced Git unified diff, which the engine
    // validates against the working tree; Plan runs answer in prose.
    let latest = users.last().cloned().unwrap_or_default();
    if latest.contains("Tour: summarise the README") {
        return match steps {
            0 => (
                Some(("read", json!({"path":"README.md"}))),
                Some("The user wants a summary, so I read the README first."),
                String::new(),
            ),
            _ => (
                None,
                Some("The README is short; one sentence covers it."),
                "The README introduces the demo garden used by the tour.".into(),
            ),
        };
    }
    if latest.contains("Tour: refactor math helpers across files") {
        return match steps {
            0 => (
                Some(("read", json!({"path":"src/math.mjs"}))),
                None,
                String::new(),
            ),
            _ => (
                None,
                None,
                format!(
                    "Added triple and whisper and listed the helpers in the README.\n\n```diff\n{REFACTOR_DIFF}```\n"
                ),
            ),
        };
    }
    if latest.contains("Tour: add a notes file") {
        return (
            None,
            None,
            format!("Adds notes.md.\n\n```diff\n{NOTES_DIFF}```\n"),
        );
    }
    if latest.contains("Tour: plan the docs") {
        return (None, None, "Plan:\n1. Move the watering guide under docs.\n2. Link it from the README.\n3. Add a short course index.".into());
    }
    (None, None, "Demo reply.".into())
}

/// Runs the tour keeps in progress (one it leaves running, one it stops from the screen): the fixture holds their answer.
fn held(messages: &[Value]) -> bool {
    messages
        .iter()
        .filter(|m| m["role"] == "user")
        .map(content_text)
        .any(|t| t.contains("Tour: keep checking") || t.contains("Tour: stop me"))
}

const REFACTOR_DIFF: &str = "diff --git a/src/math.mjs b/src/math.mjs
--- a/src/math.mjs
+++ b/src/math.mjs
@@ -1 +1,2 @@
 export const double = value => value * 2;
+export const triple = value => value * 3;
diff --git a/src/strings.mjs b/src/strings.mjs
--- a/src/strings.mjs
+++ b/src/strings.mjs
@@ -1 +1,2 @@
 export const shout = text => text.toUpperCase();
+export const whisper = text => text.toLowerCase();
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -3,3 +3,5 @@
 Demo data for the Tiller tour.
 
 **Important** and `inline`.
+
+Helpers: double, triple, shout, whisper.
";

const NOTES_DIFF: &str = "diff --git a/notes.md b/notes.md
new file mode 100644
--- /dev/null
+++ b/notes.md
@@ -0,0 +1,3 @@
+# Notes
+
+Demo notes from the tour.
";

/// One streamed completion in the chat-completions shape: optional reasoning, then a tool call or an answer.
fn completion(
    turn: usize,
    tool: Option<(&str, Value)>,
    thinking: Option<&str>,
    answer: &str,
) -> ([(&'static str, &'static str); 1], String) {
    let mut chunks = Vec::new();
    let chunk = |delta: Value, reason: Value| {
        json!({"id":"tour","object":"chat.completion.chunk","created":1,
        "model":"fixture-chat","choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
    };
    if let Some(text) = thinking {
        chunks.push(chunk(
            json!({"role":"assistant","reasoning_content":text}),
            Value::Null,
        ));
    }
    let reason = if let Some((name, arguments)) = tool {
        chunks.push(chunk(
            json!({"role":"assistant","tool_calls":[{"index":0,"id":format!("tour_{turn}"),
            "type":"function","function":{"name":name,"arguments":arguments.to_string()}}]}),
            Value::Null,
        ));
        "tool_calls"
    } else {
        chunks.push(chunk(
            json!({"role":"assistant","content":answer}),
            Value::Null,
        ));
        "stop"
    };
    chunks.push(chunk(json!({}), json!(reason)));
    let body: String = chunks.iter().map(|c| format!("data: {c}\n\n")).collect();
    (
        [("content-type", "text/event-stream")],
        body + "data: [DONE]\n\n",
    )
}

/// Start the fixture model and open the engine on a disposable state folder wired to it.
fn fixture_runner(runtime: &Runtime, root: &Path) -> (Runner, std::path::PathBuf) {
    let listener = runtime
        .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let provider = root.join("fixture-provider.mjs");
    fs::write(
        &provider,
        format!(
            r#"
export default pi => {{
  for (const id of ['openai-codex','claude-code-cli']) pi.registerProvider(id,{{
    baseUrl:'http://127.0.0.1:{port}/v1',apiKey:'fixture-local',api:'openai-completions',
    models:[{{id:'fixture-chat',name:'Demo fixture model',reasoning:true,input:['text'],
      cost:{{input:0,output:0,cacheRead:0,cacheWrite:0}},contextWindow:16000,maxTokens:2048}}]
  }});
}};
"#
        ),
    )
    .unwrap();
    let endpoint = Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(|axum::Json(body): axum::Json<Value>| async move {
            let messages = body["messages"].as_array().cloned().unwrap_or_default();
            if held(&messages) {
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
            let (tool, thinking, answer) = tour_reply(&messages);
            completion(messages.len(), tool, thinking, &answer)
        }),
    );
    runtime.spawn(async move { axum::serve(listener, endpoint).await.unwrap() });
    let state = root.join("state");
    let mut bundled = install_pi(&state).unwrap();
    let cli = bundled.sdk.with_file_name("cli.js");
    fs::rename(&cli, cli.with_file_name("fixture-cli-original.js")).unwrap();
    fs::write(&cli, format!(
        "if (process.argv.includes('openai-codex')) process.argv.push('--extension', {});\nawait import('./fixture-cli-original.js');\n",
        json!(provider)
    )).unwrap();
    bundled.claude_bridge = provider;
    let assets = state.join("provider-assets");
    fs::create_dir_all(&assets).unwrap();
    fs::write(
        assets.join("tiller-pi-launch.json"),
        json!({
            "gpt_model":"fixture-chat","claude_model":"fixture-chat","offline_catalog":true,
            "context_files":false,"project_resources":false,"native_mcp":false,
            "extensions":false,"skills":false,"capture_requests":false
        })
        .to_string(),
    )
    .unwrap();
    let runner = Runner::open_with_pi(&state, ORIGIN.into(), Some(bundled)).unwrap();
    fs::write(assets.join("connect.mjs"),
        "if(process.argv[2]!=='status')process.exit(42);console.log(JSON.stringify({connected:true}));\n").unwrap();
    runtime.block_on(runner.start_queued());
    (runner, state)
}

fn append(path: &Path, line: &str) {
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap();
    writeln!(file, "{line}").unwrap();
}

fn tour(folder: &Path, out: &Path) {
    let project = folder.join("repo");
    demo_project(&project);
    gtk::init().unwrap();
    let runtime = Runtime::new().unwrap();
    let (runner, state_dir) = fixture_runner(&runtime, folder);

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(1360, 860);
    window.move_(0, 0);
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let result = Rc::new(RefCell::new(None));
    let response = Rc::clone(&result);
    let frame_window = window.clone();
    let point_window = window.clone();
    let resize_window = window.clone();
    let steps = out.join("steps.jsonl");
    let _ = fs::remove_file(&steps);
    let steps_at_end = steps.clone();
    let frames = out.join("frames");
    let theme = std::env::var("TOUR_THEME").unwrap_or_else(|_| "light".into());
    assert!(
        theme == "light" || theme == "dark",
        "TOUR_THEME is light or dark"
    );
    // The theme is chosen before the first paint; window.tillerDemo labels every screen as demo data in the status bar.
    // TOUR_UNTIL=<n>: end the walk after step n (region frames during the rebuild; 0 walks everything).
    let until: u32 = std::env::var("TOUR_UNTIL")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let setup = format!(
        "window.testProject = {:?}; window.tillerDemo = true; window.tourTheme = {theme:?}; window.tourUntil = {until};\n\
         try {{ if (!sessionStorage.getItem('tour.themed')) {{ localStorage.setItem('tiller.theme', {theme:?}); sessionStorage.setItem('tour.themed', '1'); }} }} catch (e) {{}}\n",
        project.to_str().unwrap(),
    );
    let mut context = WebContext::new(Some(state_dir.join("webview")));
    let view = webview(&mut context, &runtime, runner.router())
        .with_initialization_script(setup + include_str!("tour.js"))
        .with_ipc_handler(move |request| {
            let body = request.body();
            let origin = || point_window.window().expect("a realized window").origin();
            let numbers = |rest: &str, n: usize| -> Vec<i32> {
                let v: Vec<i32> = rest
                    .split(' ')
                    .map(|s| s.parse().expect("a number"))
                    .collect();
                assert_eq!(v.len(), n, "{body}");
                v
            };
            if body.starts_with("TRACE ") {
                eprintln!("{body}");
            } else if let Some(rest) = body
                .strip_prefix("STEP ")
                .or_else(|| body.strip_prefix("GEOM "))
            {
                let kind = if body.starts_with("STEP ") {
                    "step"
                } else {
                    "geom"
                };
                let mut value: Value =
                    serde_json::from_str(rest).expect("STEP and GEOM carry JSON");
                value["kind"] = json!(kind);
                append(&steps, &value.to_string());
                if kind == "step" {
                    eprintln!(
                        "TOUR {} {} flag(s)",
                        value["id"].as_str().unwrap_or("?"),
                        value["flags"].as_array().map_or(0, Vec::len)
                    );
                }
            } else if let Some(rest) = body.strip_prefix("HOVER ") {
                let p = numbers(rest, 2);
                let (_, left, top) = origin();
                std::thread::spawn(move || real_move(left + p[0], top + p[1]));
            } else if let Some(rest) = body.strip_prefix("POINT ") {
                let p = numbers(rest, 2);
                let (_, left, top) = origin();
                std::thread::spawn(move || real_click(left + p[0], top + p[1]));
            } else if let Some(rest) = body.strip_prefix("DRAG ") {
                let p = numbers(rest, 4);
                let (_, left, top) = origin();
                std::thread::spawn(move || {
                    real_drag(left + p[0], top + p[1], left + p[2], top + p[3])
                });
            } else if let Some(text) = body.strip_prefix("TYPE ") {
                let text = text.to_owned();
                std::thread::spawn(move || real_type_text(&text));
            } else if let Some(chord) = body.strip_prefix("KEY ") {
                let chord = chord.to_owned();
                std::thread::spawn(move || real_key(&chord));
            } else if let Some(rest) = body.strip_prefix("RESIZE ") {
                let p = numbers(rest, 2);
                resize_window.resize(p[0], p[1]);
            } else if let Some(id) = body.strip_prefix("NOTOOLTIP ") {
                let shown = gtk::Window::list_toplevels()
                    .into_iter()
                    .filter_map(|w| w.downcast::<gtk::Window>().ok())
                    .filter(|w| {
                        w.is_visible() && w.type_hint() == gtk::gdk::WindowTypeHint::Tooltip
                    })
                    .count();
                if shown > 0 {
                    append(
                        &steps,
                        &json!({"kind":"tooltip","id":id,"windows":shown}).to_string(),
                    );
                }
            } else if let Some(name) = body.strip_prefix("FRAME ") {
                if !name.is_empty()
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && let Some(window) = frame_window.window()
                    && let Some(pixels) = window.pixbuf(0, 0, window.width(), window.height())
                {
                    pixels
                        .savev(frames.join(format!("{name}.png")), "png", &[])
                        .expect("save a frame");
                }
            } else {
                response.replace(Some(request.into_body()));
                gtk::main_quit();
            }
        })
        .build_gtk(&container)
        .unwrap();
    window.show_all();
    // The harness answers the native folder chooser that Browse opens, with the demo project.
    let project_for_picker = project.clone();
    gtk::glib::timeout_add_local(Duration::from_millis(150), move || {
        for window in gtk::Window::list_toplevels() {
            if let Ok(chooser) = window.downcast::<gtk::FileChooserDialog>()
                && chooser.action() == gtk::FileChooserAction::SelectFolder
            {
                if chooser.filename().as_deref() == Some(project_for_picker.as_path()) {
                    chooser.response(gtk::ResponseType::Accept);
                } else {
                    chooser.set_filename(&project_for_picker);
                }
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    let limit: u64 = std::env::var("TOUR_TIMEOUT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1800);
    gtk::glib::timeout_add_local_once(Duration::from_secs(limit), gtk::main_quit);
    gtk::main();
    window.close();
    drop(view);
    while gtk::events_pending() {
        gtk::main_iteration_do(false);
    }
    let ended = result.take();
    append(&steps_at_end, &json!({"kind":"end","result":ended.clone().unwrap_or_else(|| format!("timed out after {limit}s"))}).to_string());
    drop(runner);
    assert_eq!(
        ended.as_deref(),
        Some("PASS"),
        "the tour did not finish; see {}",
        steps_at_end.display()
    );
}

/// A lane keeps one session across tasks. Its second assignment must finish the second task, by that task's id: the 3 Dec
/// tour showed both demo backlog tasks "blocked" because the fixture saw the first task's team_finish and skipped its own.
fn fixture_self_check() {
    let assign = |id: &str| json!({"role":"user","content":format!("Work on the approved team task. {{\"taskId\":\"{id}\"}}")});
    let call = |name: &str| json!({"role":"assistant","content":"","tool_calls":[{"id":"c","type":"function","function":{"name":name,"arguments":"{}"}}]});
    let tool = || json!({"role":"tool","tool_call_id":"c","content":"ok"});
    let mut messages = vec![
        assign("task-a"),
        call("read"),
        tool(),
        call("write"),
        tool(),
        call("team_finish"),
        tool(),
        json!({"role":"assistant","content":"Finished the demo lane task."}),
        assign("task-b"),
        call("read"),
        tool(),
        call("write"),
        tool(),
    ];
    let (next, _, _) = tour_reply(&messages);
    let (name, args) = next.expect("the second assignment calls a tool after read and write");
    assert_eq!(
        name, "team_finish",
        "the second task must be finished, not left blocked"
    );
    assert_eq!(
        args["taskId"], "task-b",
        "team_finish must name the second task"
    );
    messages.extend([call("team_finish"), tool()]);
    assert!(
        tour_reply(&messages).0.is_none(),
        "after its own team_finish the lane only answers"
    );
    // The engine's real assignment carries the task as escaped JSON inside the message (run 4 frame 153: team_finish failed
    // with no taskId, so the engine left the task Blocked). The id must be read from that shape too.
    let real = json!({"role":"user","content":"Assigned project task. {\"from\":\"m\",\"message\":\"Work on the approved team task. Use team_finish to report.\n{\\\"checkpoint\\\":null,\\\"taskId\\\":\\\"28230ff6-0f0b-459a-a69c-5a080d5ca811\\\"}\"}"});
    let escaped = vec![real, call("read"), tool(), call("write"), tool()];
    let (next, _, _) = tour_reply(&escaped);
    assert_eq!(
        next.expect("team_finish after read and write").1["taskId"],
        "28230ff6-0f0b-459a-a69c-5a080d5ca811",
        "team_finish must name the task from the engine's escaped assignment"
    );
    // Each lane task reports its own work (Manager, run 6 frame 201: every lane task read "Wrote the demo CHANGELOG entry").
    let titled = |title: &str| json!({"role":"user","content":format!("Assigned project task. {{\"message\":\"Work on the approved team task.\n{{\\\"task\\\":\\\"{title}\\\",\\\"taskId\\\":\\\"t\\\"}}\"}}")});
    let summaries: Vec<String> = [
        "Write the demo CHANGELOG entry",
        "Check the README links",
        "Review the helper names",
    ]
    .iter()
    .map(|t| {
        let (next, _, _) = tour_reply(&[titled(t), call("read"), tool(), call("write"), tool()]);
        next.expect("team_finish after read and write").1["summary"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    })
    .collect();
    let mut unique = summaries.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(
        unique.len(),
        3,
        "each lane task needs its own summary, got {summaries:?}"
    );
    println!(
        "fixture self-check: a lane's second assignment finishes task-b, the escaped assignment names its task, and each lane task has its own summary"
    );
}

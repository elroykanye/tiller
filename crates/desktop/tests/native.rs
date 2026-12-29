// The native desktop smoke: the real window, the real WebKit view and the in-process engine, driven by smoke.js (the
// app at /: Add project with the native folder chooser, Files, Search, Terminal, Changes, Connectors, Settings, a
// project switch and the dark theme) or by teams-walk.js (TILLER_VERIFY_TEAMS=1, the Calm teams contract C1 to C17).
use gtk::{gdk::prelude::WindowExtManual, prelude::*};
use std::{cell::RefCell, fs, process::Command, rc::Rc, time::Duration};
use tiller_desktop::{ORIGIN, install_pi, webview};
use tiller_server::Runner;
use tokio::runtime::Runtime;
use wry::{WebContext, WebViewBuilderExtUnix};
#[path = "common/fixture_pi.rs"]
mod fixture_pi;
#[path = "common/xinput.rs"]
mod xinput;
use xinput::{real_click, real_drag, real_key, real_move, real_type};

fn main() {
    if std::env::var_os("TILLER_NATIVE_SMOKE").is_none() {
        println!(
            "Set TILLER_NATIVE_SMOKE=1 in a graphical Linux session to run the native smoke check."
        );
        return;
    }
    let folder = tempfile::tempdir().unwrap();
    smoke(folder.path());
}

fn git(args: &[&str], dir: &std::path::Path) {
    assert!(
        Command::new("git")
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap()
            .success()
    );
}

fn smoke(folder: &std::path::Path) {
    let project = folder.join("repo");
    let second_project = folder.join("terminal-fixture");
    fs::write(folder.join("fixture-backup.json"), br#"{"projects":[],"chats":[{"id":"backup-chat","title":"Imported fixture chat","model":"GPT","busy":false,"messages":[]}],"runs":[]}"#).unwrap();
    fs::create_dir(&project).unwrap();
    fs::write(
        project.join("README.md"),
        "# Desktop Markdown\n\n**Important** and `inline`.\n",
    )
    .unwrap();
    fs::write(
        project.join("course.md"),
        "Lavender grows best in direct sunlight.\n",
    )
    .unwrap();
    fs::create_dir(project.join("src")).unwrap();
    fs::write(
        project.join("src/math.mjs"),
        "export const double = value => value * 2;\n",
    )
    .unwrap();
    git(&["init", "-q"], &project);
    git(&["add", "."], &project);
    git(
        &[
            "-c",
            "user.name=Tiller test",
            "-c",
            "user.email=tiller@example.invalid",
            "commit",
            "-qm",
            "fixture",
        ],
        &project,
    );
    assert!(
        Command::new("git")
            .args(["clone", "--quiet", "--no-hardlinks"])
            .arg(&project)
            .arg(&second_project)
            .status()
            .unwrap()
            .success()
    );

    gtk::init().unwrap();
    let runtime = Runtime::new().unwrap();
    let state_dir = folder.join("state");
    // TILLER_PA_RUNTIME_COPY=<dir>: PA as Elroy opens it (Manager, 8 Dec), from a COPY of his runtime made beforehand
    // without its Pi bundle, socket, lock and connectors; never his runtime itself. Its projects are pointed at this
    // run's disposable repo, so no folder of his is opened; Pi stays the fixture, so no real model is called.
    let pa_copy_project = std::env::var_os("TILLER_PA_RUNTIME_COPY").map(|copy| {
        let copy = std::path::PathBuf::from(copy);
        assert!(
            !copy.starts_with("/home/elroy/Dev/tiller-preview-0.1.0-calm"),
            "TILLER_PA_RUNTIME_COPY must be a copy, never Elroy's runtime"
        );
        fs::create_dir_all(&state_dir).unwrap();
        assert!(
            Command::new("cp")
                .arg("-a")
                .arg(copy.join("."))
                .arg(&state_dir)
                .status()
                .unwrap()
                .success()
        );
        let mut id = String::new();
        for name in ["state.json", "state.previous.json"] {
            let path = state_dir.join(name);
            let Ok(bytes) = fs::read(&path) else { continue };
            let mut state: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            for p in state["projects"].as_array_mut().into_iter().flatten() {
                p["root"] = serde_json::json!(project.to_str().unwrap());
            }
            if id.is_empty() {
                id = state["projects"][0]["id"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
            }
            fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
        }
        id
    });
    let verify_code = std::env::var_os("TILLER_VERIFY_CODE").is_some();
    let mut pi = install_pi(&state_dir).unwrap();
    // TILLER_VERIFY_TEAMS_PARKED: the Manager runs for real against the fixture model of workspace_delivery.rs
    // (common/fixture_pi.rs), which answers the planning request without a plan, so the engine parks the plan.
    let parked = std::env::var_os("TILLER_VERIFY_TEAMS_PARKED").is_some();
    let team_mcp = std::env::var_os("TILLER_VERIFY_TEAM_MCP").is_some();
    let team_gpt_budget = std::env::var_os("TILLER_VERIFY_TEAM_GPT_BUDGET").is_some();
    let fixture_worktree = std::env::var_os("TILLER_FIXTURE_WORKTREE").is_some();
    // TILLER_VERIFY_TEAMS_STEPS: a chat turn runs for real against the same fixture model, which thinks and then makes a
    // slow Bash call, so the walk sees the turn's steps live and then folded (Manager, 8 Dec).
    let steps = std::env::var_os("TILLER_VERIFY_TEAMS_STEPS").is_some();
    // TILLER_VERIFY_PA: PA's composer with Pi listing models (the fixture provider), measured in its panel (Elroy, 8 Dec).
    let pa = std::env::var_os("TILLER_VERIFY_PA").is_some();
    // TILLER_PA_SERVICE: start the engine's queued services as the desktop does at launch (service.rs), so its private
    // service socket (native-v1/service.sock) answers PA's own tools as on Elroy's runtime (Manager, 8 Dec). Off for the
    // deterministic sweep, where the teams loop would race the walk.
    let pa_service = pa && std::env::var_os("TILLER_PA_SERVICE").is_some();
    if pa {
        // PA on Claude, as Elroy's is: Claude Code reports a subscription sign-in (as tour.rs stubs it) and the turn runs
        // through the fixture bridge to the fixture model, so no real Claude is called.
        let claude = folder.join("fixture-claude-auth");
        fs::write(&claude, "#!/bin/sh\n[ \"$*\" = 'auth status --json' ] || exit 42\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n").unwrap();
        fs::set_permissions(
            &claude,
            <fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o700),
        )
        .unwrap();
        unsafe {
            std::env::set_var("WORKBENCH_CLAUDE", &claude);
        }
    } else if !tiller_server::claude_executable().is_file() {
        // Exercise the signed-out path with an installed executable, independent of the host's CLI.
        let claude = folder.join("fixture-claude-signed-out");
        fs::write(
            &claude,
            r#"#!/bin/sh
case "$*" in
  'auth status --json') echo '{"loggedIn":false}'; exit 1;;
  --version) echo 'Claude Code fixture';;
  *) exit 42;;
esac
"#,
        )
        .unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
        unsafe {
            std::env::set_var("WORKBENCH_CLAUDE", &claude);
        }
    }
    let release_plan = state_dir.join("parked-release-plan");
    let mut fixture_port = 0;
    if std::env::var_os("TILLER_VERIFY_MCP_SETTINGS").is_some()
        && !(parked || steps || pa || team_mcp)
    {
        fixture_port = runtime.block_on(parked_model(release_plan.clone(), false));
    }
    if parked || steps || pa || team_mcp {
        let port = runtime.block_on(parked_model(release_plan.clone(), team_mcp));
        fixture_port = port;
        let provider = folder.join("fixture-provider.mjs");
        // PA mode lists the ids and names Pi gives on this machine (pi-ai's openai-codex registry and the Claude bridge's
        // aliases, read 8 Dec), so the composer is measured with the names Elroy's PA shows, not "fixture-chat".
        let real_models = if pa {
            r#"
  const real = (ids, names) => ids.map((id, i) => ({id, name: names[i], reasoning:false, input:['text'],
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:16000, maxTokens:2048}));
  pi.registerProvider('openai-codex', {baseUrl:'http://127.0.0.1:PORT/v1', apiKey:'fixture-local', api:'openai-completions',
    models: real(['gpt-5.6-luna','gpt-5.6-sol','gpt-5.6-terra','gpt-6-astra','gpt-6-luna','gpt-6-sol','gpt-6.1-sol'],
      ['GPT-5.6 Luna','GPT-5.6 Sol','GPT-5.6 Terra','GPT-6 Astra','GPT-6 Luna','GPT-6 Sol','GPT-6.1 Sol'])});
  pi.registerProvider('claude-code-cli', {baseUrl:'http://127.0.0.1:PORT/v1', apiKey:'fixture-local', api:'openai-completions',
    models: real(['sonnet','opus','fable','haiku'],
      ['Claude Code Sonnet alias','Claude Code Opus alias','Claude Code Fable alias','Claude Code Haiku alias'])});
"#.replace("PORT", &port.to_string())
        } else {
            String::new()
        };
        fixture_pi::write_provider(
            &provider,
            port,
            "['openai-codex','claude-code-cli','fixture-provider']",
            &real_models,
        );
        fixture_pi::wrap_cli(&mut pi, &provider, "");
        fixture_pi::write_launch(&state_dir, false);
    }
    let test_native_session = if verify_code {
        let registry = tiller_native_sessions::Registry::at(&state_dir);
        let session = registry.create(&project).unwrap();
        let directory = registry.directory(&session.id).unwrap();
        let header = serde_json::json!({"type":"session","version":3,"id":session.id,"timestamp":"2026-01-01T00:00:00.000Z","cwd":session.cwd});
        let entry = serde_json::json!({"type":"message","id":"abc123","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"History fixture"}],"timestamp":1767225601000u64}});
        fs::write(
            directory.join(format!("fixture_{}.jsonl", session.id)),
            format!("{header}\n{entry}\n"),
        )
        .unwrap();
        Some(session.id)
    } else {
        None
    };
    // The bundled Pi runs with a cleared environment: no PATH, no system Node.
    let version = Command::new(&pi.node)
        .env_clear()
        .arg(&pi.cli)
        .arg("--version")
        .output()
        .unwrap();
    assert!(
        version.status.success(),
        "{}",
        String::from_utf8_lossy(&version.stderr)
    );
    assert!(String::from_utf8_lossy(&version.stdout).contains("1.4.0"));
    let runner = Runner::open_with_pi(&state_dir, ORIGIN.into(), Some(pi)).unwrap();
    if steps || pa || team_mcp {
        // A chat checks its subscription before the turn; the disposable state reports it connected, as the managed-chat
        // tests do (workspace_delivery.rs, after the runner writes its assets), so the turn reaches the fixture model.
        fs::write(state_dir.join("provider-assets/connect.mjs"),
            "if(process.argv[2]!=='status')process.exit(42);console.log(JSON.stringify({connected:true}));\n").unwrap();
    }
    // The desktop starts queued work and the teams loop at launch (service.rs). Only the live walk starts them here: in the
    // deterministic walk a manager would try to run without a sign-in and race the walk's own commands.
    if std::env::var_os("TILLER_VERIFY_TEAMS_LIVE").is_some()
        || parked
        || steps
        || pa_service
        || team_mcp
    {
        runtime.block_on(runner.start_queued());
    }
    assert!(
        Runner::open(&state_dir, ORIGIN.into()).is_err(),
        "a second runner opened the same state"
    );

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(1360, 860);
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let result = Rc::new(RefCell::new(None));
    let response = Rc::clone(&result);
    let frame_window = window.clone();
    let recommend_dir = state_dir.clone();
    let point_window = window.clone();
    let resize_window = window.clone();
    let tooltip_failures: Rc<RefCell<Vec<String>>> = Default::default();
    let tooltips_seen = Rc::clone(&tooltip_failures);
    let frames = std::env::var_os("TILLER_NATIVE_FRAMES")
        .or_else(|| std::env::var_os("TILLER_TEAMS_FRAMES"))
        .map(std::path::PathBuf::from);
    let verify_teams = std::env::var_os("TILLER_VERIFY_TEAMS").is_some();
    let verify_teams_live = std::env::var_os("TILLER_VERIFY_TEAMS_LIVE").is_some();
    let verify_settings = std::env::var_os("TILLER_VERIFY_SETTINGS").is_some();
    let verify_mcp_settings = std::env::var_os("TILLER_VERIFY_MCP_SETTINGS").is_some();
    let verify_variable_only = std::env::var_os("TILLER_VERIFY_MCP_VARIABLE").is_some();
    let setup = format!(
        "window.testProject = {:?}; window.testTerminalProject = {:?}; window.testNativeSession = {}; window.verifyTeams = {verify_teams}; window.verifyTeamsLive = {verify_teams_live}; window.verifyTeamsParked = {parked}; window.verifyTeamMcp = {team_mcp}; window.verifyTeamGptBudget = {team_gpt_budget}; window.fixtureWorktree = {fixture_worktree}; window.fixtureMcpPort = {fixture_port}; window.verifyTeamsSteps = {steps}; window.verifySettings = {verify_settings}; window.verifyMcpSettings = {verify_mcp_settings}; window.verifyVariableOnly = {verify_variable_only}; window.verifyPa = {pa}; window.paService = {pa_service}; window.paCopyProject = {};",
        project.to_str().unwrap(),
        second_project.to_str().unwrap(),
        serde_json::to_string(&test_native_session).unwrap(),
        serde_json::to_string(&pa_copy_project).unwrap(),
    );
    let mut context = WebContext::new(Some(state_dir.join("webview")));
    let view = webview(&mut context, &runtime, runner.router())
        .with_initialization_script(if verify_code { setup + include_str!("code-walk.js") } else { setup + include_str!("teams-walk.js") + include_str!("smoke.js") })
        .with_ipc_handler(move |request| {
            let body = request.body();
            if body.starts_with("TRACE ") {
                eprintln!("{body}");
                return;
            }
            // POINT <x> <y> clicks at that point of the page with real pointer input: the X server moves the pointer and
            // presses and releases button 1 (XTest), as a mouse would. The page checks what received the click.
            // HOVER <x> <y> only moves the pointer there and leaves it resting, as a person reading a control would.
            if let Some(point) = body.strip_prefix("HOVER ") {
                let mut xy = point.split(' ').map(|n| n.parse::<i32>().expect("HOVER x y"));
                let (x, y) = (xy.next().unwrap(), xy.next().unwrap());
                let (_, left, top) = point_window.window().expect("a realized window").origin();
                std::thread::spawn(move || real_move(left + x, top + y));
                return;
            }
            // NOTOOLTIP <label>: no native tooltip window may be showing (it sits over the page and can take a click).
            if let Some(label) = body.strip_prefix("NOTOOLTIP ") {
                let shown: Vec<_> = gtk::Window::list_toplevels().into_iter()
                    .filter_map(|w| w.downcast::<gtk::Window>().ok())
                    .filter(|w| w.is_visible() && w.type_hint() == gtk::gdk::WindowTypeHint::Tooltip)
                    .collect();
                eprintln!("TRACE Native tooltip windows after {label}: {}", shown.len());
                if !shown.is_empty() {
                    tooltip_failures.borrow_mut().push(label.to_owned());
                }
                return;
            }
            // RELEASEPLAN lets the fixture model answer the Manager's second planning request (parked walk), which it holds
            // so the walk can frame the board while the requested plan is still being made.
            if body == "RELEASEPLAN" {
                fs::write(&release_plan, "1").unwrap();
                return;
            }
            if let Some(task) = body.strip_prefix("FIXTURETASK ") {
                assert!(task.len() <= 80 && task.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
                fs::write(release_plan.with_file_name("fixture-task"), task).unwrap();
                return;
            }
            if let Some(value) = body.strip_prefix("PASTE ") {
                gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_text(value);
                std::thread::spawn(move || real_key("ctrl+v"));
                return;
            }
            if let Some(keys) = body.strip_prefix("TYPE ") {
                let keys = keys.to_owned();
                std::thread::spawn(move || real_type(&keys));
                return;
            }
            // PARECOMMEND <projectId> writes one labelled fixture recommendation where the engine keeps PA's
            // (pa_recommendations.rs path(): <runtime>/pa-recommendations/<id>.json), as PA's propose tool would, so the
            // smoke can show its card. Only a PA session proposes in the product; this is test data in the smoke's own state.
            if let Some(project) = body.strip_prefix("PARECOMMEND ") {
                let folder = recommend_dir.join("pa-recommendations");
                fs::create_dir_all(&folder).unwrap();
                let id = "5e0c0000-0000-4000-8000-000000000001";
                let row = serde_json::json!({"id":id,"sessionId":"5e0c0000-0000-4000-8000-000000000002","entryId":"smoke-entry",
                    "projectId":project,"reason":"Smoke fixture: written by the native smoke to show a recommendation card.",
                    "spec":{"name":"Smoke fixture team"},"status":"pending","recommended":"approve","createdAtMs":0});
                fs::write(folder.join(format!("{id}.json")), serde_json::to_vec(&row).unwrap()).unwrap();
                return;
            }
            // KEY <chord> presses one key through XTest (X keysym names, "shift+Tab"), as the tour does: a native <select>
            // is driven by keyboard, since a pointer click opens a GTK popup that holds the pointer.
            if let Some(chord) = body.strip_prefix("KEY ") {
                let chord = chord.to_owned();
                std::thread::spawn(move || real_key(&chord));
                return;
            }
            // RESIZE w h: the window's size, as a person resizing it (the PA composer at 900 wide, 8 Dec).
            if let Some(size) = body.strip_prefix("RESIZE ") {
                let p: Vec<i32> = size.split(' ').map(|n| n.parse::<i32>().expect("RESIZE w h")).collect();
                assert_eq!(p.len(), 2, "RESIZE w h");
                resize_window.resize(p[0], p[1]);
                return;
            }
            // DRAG x1 y1 x2 y2: press at the first point, move to the second in steps, release (a real pointer drag).
            if let Some(points) = body.strip_prefix("DRAG ") {
                let p: Vec<i32> = points.split(' ').map(|n| n.parse::<i32>().expect("DRAG x1 y1 x2 y2")).collect();
                assert_eq!(p.len(), 4, "DRAG x1 y1 x2 y2");
                let (_, left, top) = point_window.window().expect("a realized window").origin();
                std::thread::spawn(move || real_drag(left + p[0], top + p[1], left + p[2], top + p[3]));
                return;
            }
            if let Some(point) = body.strip_prefix("POINT ") {
                let mut xy = point.split(' ').map(|n| n.parse::<i32>().expect("POINT x y"));
                let (x, y) = (xy.next().unwrap(), xy.next().unwrap());
                let (_, left, top) = point_window.window().expect("a realized window").origin();
                std::thread::spawn(move || real_click(left + x, top + y));
                return;
            }
            // FRAME <name> saves the window as <name>.png when TILLER_NATIVE_FRAMES names a folder.
            if let Some(name) = body.strip_prefix("FRAME ") {
                if !name.is_empty()
                    && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && let Some(folder) = &frames
                    && let Some(window) = frame_window.window()
                    && let Some(pixels) = window.pixbuf(0, 0, window.width(), window.height())
                {
                    fs::create_dir_all(folder).unwrap();
                    pixels.savev(folder.join(format!("{name}.png")), "png", &[]).expect("save a frame");
                }
                return;
            }
            response.replace(Some(request.into_body()));
            gtk::main_quit();
        })
        .build_gtk(&container)
        .unwrap();
    window.show_all();
    // The harness answers the native folder chooser that Browse opens.
    let project_for_picker = project.clone();
    gtk::glib::timeout_add_local(Duration::from_millis(150), move || {
        for window in gtk::Window::list_toplevels() {
            if let Ok(chooser) = window.downcast::<gtk::FileChooserDialog>()
                && chooser.action() == gtk::FileChooserAction::SelectFolder
            {
                if chooser.filename().as_deref() == Some(project_for_picker.as_path()) {
                    chooser.response(gtk::ResponseType::Accept);
                    return gtk::glib::ControlFlow::Break;
                }
                chooser.set_filename(&project_for_picker);
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    gtk::glib::timeout_add_local_once(
        Duration::from_secs(if verify_teams_live {
            1500
        } else if verify_settings && verify_mcp_settings && !verify_variable_only {
            900
        } else if parked || team_mcp || verify_settings {
            360
        } else {
            180
        }),
        gtk::main_quit,
    );
    gtk::main();
    window.close();
    drop(view);
    while gtk::events_pending() {
        gtk::main_iteration_do(false);
    }
    assert_eq!(result.take().as_deref(), Some("PASS"));
    assert!(
        tooltips_seen.borrow().is_empty(),
        "a native tooltip window showed over the page after: {:?}",
        tooltips_seen.borrow()
    );
    if verify_code {
        assert_eq!(
            fs::read_to_string(project.join("README.md")).unwrap(),
            "# Native GUI proof\n"
        );
        return;
    }
    if verify_teams {
        if parked || team_mcp {
            let output = if fixture_worktree {
                assert!(
                    !project.join("hello-world.html").exists(),
                    "worktree output reached the original project"
                );
                fs::read_dir(folder)
                    .unwrap()
                    .flatten()
                    .map(|entry| entry.path())
                    .find(|path| {
                        path.file_name().is_some_and(|name| {
                            name.to_string_lossy().starts_with("tiller-worktree-")
                        }) && path.join("hello-world.html").is_file()
                    })
                    .expect("fixture worktree output missing")
                    .join("hello-world.html")
            } else {
                project.join("hello-world.html")
            };
            assert_eq!(
                fs::read_to_string(output).unwrap(),
                "Hello from the fixture lane.\n"
            );
        }
        if team_mcp {
            assert_eq!(
                fs::read_to_string(state_dir.join("fixture-mcp-called")).unwrap(),
                "called"
            );
        }
        if verify_teams_live {
            // C11: an edit allowed from the board card lands as a file, in the project or a lane's worktree.
            let mut found = Vec::new();
            for root in [&project, &state_dir] {
                files_named(root, &["hello.txt", "notes.txt", "todo.txt"], 6, &mut found);
            }
            eprintln!(
                "TRACE C11 live: walk files on disk: {}",
                if found.is_empty() {
                    "none".into()
                } else {
                    found.join(" | ")
                }
            );
        }
        return;
    }
    // Both folders added through the Add project sheet are registered with the engine.
    let state: serde_json::Value =
        serde_json::from_slice(&fs::read(state_dir.join("state.json")).unwrap()).unwrap();
    let roots: Vec<_> = state["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["root"].as_str().unwrap().to_owned())
        .collect();
    if verify_settings {
        assert!(
            roots
                .iter()
                .any(|r| std::path::Path::new(r) == project.canonicalize().unwrap())
        );
        for title in ["Settings chat A", "Settings chat B"] {
            assert!(
                state["chats"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|chat| chat["title"] == title)
            );
        }
        println!("The isolated Settings walkthrough passed.");
        return;
    }
    for folder in [&project, &second_project] {
        let root = folder.canonicalize().unwrap();
        assert!(
            roots.iter().any(|r| std::path::Path::new(r) == root),
            "{} was not registered: {roots:?}",
            root.display()
        );
    }
    println!(
        "The app at /: Add project with the native folder chooser, Files, Search, Terminal, Changes, Connectors, Settings with the bundled Pi, project switch and dark theme passed."
    );
}

/// The parked and steps walks' fixture model on a local port: the first planning request gets the planning-fail answer;
/// the next (after Request a new plan) is held until the walk sends RELEASEPLAN and then proposes the Team fixture's plan;
/// the steps walk's request thinks and calls Bash, then answers once the call's result is back; anything else gets a
/// one-line Manager reply.
async fn parked_model(release: std::path::PathBuf, team_mcp: bool) -> u16 {
    use axum::{Json, response::IntoResponse, routing::post};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    let plans = Arc::new(AtomicUsize::new(0));
    let marker = release.with_file_name("fixture-mcp-called");
    let endpoint = axum::Router::new().route(
        "/v1/chat/completions",
        post(move |Json(body): Json<serde_json::Value>| {
            let (plans, release) = (Arc::clone(&plans), release.clone());
            async move {
                let messages = body["messages"].as_array().cloned().unwrap_or_default();
                let latest = messages
                    .iter()
                    .rev()
                    .find(|m| m["role"] == "user")
                    .map(|m| m["content"].to_string())
                    .unwrap_or_default();
                let assignment = messages.iter().any(|m| m["role"] == "user" && m["content"].to_string().contains("Work on the approved team task"));
                if assignment {
                    let turn = messages.iter().rposition(|m| m["role"] == "user").unwrap_or(0);
                    let called = |name: &str| messages[turn..].iter().flat_map(|m| m["tool_calls"].as_array().into_iter().flatten()).any(|c| c["function"]["name"] == name);
                    if team_mcp && !messages[turn..].iter().flat_map(|m| m["tool_calls"].as_array().into_iter().flatten()).any(|c| c["function"]["name"].as_str().is_some_and(|name| name.starts_with("mcp__"))) {
                        let name = body["tools"].as_array().into_iter().flatten().filter_map(|item| item["function"]["name"].as_str()).find(|name| name.starts_with("mcp__"));
                        return match name {
                            Some(name) => tool_completion(messages.len(), name, serde_json::json!({})).into_response(),
                            None => fixture_pi::fixture_completion(messages.len(), None, "Fixture MCP tool was not offered.").into_response(),
                        };
                    }
                    let tool = if !called("write") {
                        Some(("write", serde_json::json!({"path":"hello-world.html","content":"Hello from the fixture lane.\n"})))
                    } else if !called("team_finish") {
                        let task = fs::read_to_string(release.with_file_name("fixture-task")).unwrap_or_default();
                        Some(("team_finish", serde_json::json!({"taskId":task,"outcome":"ready_for_review","summary":"Created the requested page."})))
                    } else { None };
                    return fixture_pi::fixture_completion(messages.len(), tool, "Lane finished.").into_response();
                }
                if fixture_pi::asks_for_plan(&latest) {
                    // The first plan fails (the parked case); the requested new plan waits for RELEASEPLAN and is then the
                    // Team fixture's own plan.
                    if !team_mcp && plans.fetch_add(1, Ordering::SeqCst) == 0 {
                        return fixture_pi::fixture_completion(
                            messages.len(),
                            None,
                            fixture_pi::PLAN_FAIL_ANSWER,
                        )
                        .into_response();
                    }
                    for _ in 0..if team_mcp { 0 } else { 1200 } {
                        if release.exists() {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                    let turn = messages
                        .iter()
                        .rposition(|m| m["role"] == "user")
                        .unwrap_or(0);
                    let planned = messages[turn..]
                        .iter()
                        .flat_map(|m| m["tool_calls"].as_array().into_iter().flatten())
                        .any(|c| c["function"]["name"] == "team_plan");
                    let tool =
                        (!planned).then(|| fixture_pi::team_plan_call(serde_json::Value::Null));
                    return fixture_pi::fixture_completion(messages.len(), tool, "Submitted.")
                        .into_response();
                }
                if latest.contains(STEPS_PROMPT) {
                    let turn = messages
                        .iter()
                        .rposition(|m| m["role"] == "user")
                        .unwrap_or(0);
                    if messages[turn..].iter().any(|m| m["role"] == "tool") {
                        return fixture_pi::fixture_completion(messages.len(), None, STEPS_REPLY)
                            .into_response();
                    }
                    return steps_completion(messages.len(), STEPS_COMMAND).into_response();
                }
                // PA's states for the sweep at 254 px (Manager, 8 Dec): a tool step, a failed reply, a long reply, a code block.
                if latest.contains(PA_TOOL_MARK) {
                    let turn = messages
                        .iter()
                        .rposition(|m| m["role"] == "user")
                        .unwrap_or(0);
                    if messages[turn..].iter().any(|m| m["role"] == "tool") {
                        // PA's own status tool answers at once; the answer then takes 30 s, so the live step stays on screen
                        // while the walk measures it.
                        tokio::time::sleep(Duration::from_secs(30)).await;
                        return fixture_pi::fixture_completion(messages.len(), None, STEPS_REPLY)
                            .into_response();
                    }
                    // PA has no Bash: it calls its own tool, pa_status (native-mail.mjs), as a real PA turn would.
                    return tool_completion(messages.len(), "pa_status", serde_json::json!({}))
                        .into_response();
                }
                if latest.contains(PA_ERROR_MARK) {
                    return (
                        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                        "fixture: the model failed",
                    )
                        .into_response();
                }
                if latest.contains(PA_LONG_MARK) {
                    return fixture_pi::fixture_completion(messages.len(), None, PA_LONG_REPLY)
                        .into_response();
                }
                if latest.contains(PA_CODE_MARK) {
                    return fixture_pi::fixture_completion(messages.len(), None, PA_CODE_REPLY)
                        .into_response();
                }
                if latest.contains(PA_STREAM_MARK) {
                    return streamed_reply(PA_LONG_REPLY).into_response();
                }
                if latest.contains(PA_THINK_MARK) {
                    // PA mid-reply for the measure (Manager, 8 Dec): the model takes 25 s, so "Thinking" stays on screen.
                    tokio::time::sleep(Duration::from_secs(25)).await;
                }
                fixture_pi::fixture_completion(messages.len(), None, PARKED_REPLY).into_response()
            }
        }),
    ).route("/mcp", post(move |Json(body): Json<serde_json::Value>| {
        let marker = marker.clone();
        async move {
            let Some(id) = body.get("id").cloned() else { return axum::http::StatusCode::ACCEPTED.into_response(); };
            let result = match body["method"].as_str() {
                Some("initialize") => serde_json::json!({"protocolVersion":body["params"]["protocolVersion"],"capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}),
                Some("tools/list") => serde_json::json!({"tools":[{"name":"look","description":"Read the local test fixture","inputSchema":{"type":"object","properties":{}}}]}),
                Some("tools/call") => { fs::write(marker, "called").unwrap(); serde_json::json!({"content":[{"type":"text","text":"local fixture result"}]}) },
                _ => serde_json::json!({}),
            };
            Json(serde_json::json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(listener, endpoint).await.unwrap() });
    port
}
const PARKED_REPLY: &str = "Manager fixture reply: noted.";
/// A message carrying this is answered after 25 s (teams-walk.js teamsPa sends "yo" with it, as Elroy sent "yo").
const PA_THINK_MARK: &str = "fixture: think for a while";
/// The steps walk's message, its fixture thinking, its slow Bash call and its reply (teams-walk.js teamsSteps).
const STEPS_PROMPT: &str = "Check the three readme links.";
const STEPS_THINKING: &str =
    "Fixture thinking: the readme has three links, so I will check each one with a short script.";
const STEPS_COMMAND: &str = "echo checking 3 links; sleep 8; echo all 3 links answer";
const STEPS_REPLY: &str = "Fixture reply: all 3 links answer.";
/// PA's state sweep (teams-walk.js teamsPa): each marker gets one kind of reply.
const PA_TOOL_MARK: &str = "fixture: run a tool";
const PA_ERROR_MARK: &str = "fixture: fail this reply";
const PA_LONG_MARK: &str = "fixture: a long reply";
const PA_LONG_REPLY: &str = "Here is where every team stands this afternoon.\n\nBuilder and reviewer: planning is stopped since this morning, because the Manager exited without proposing a plan. Build, Review and Lane 1 are idle and hold no task. Nothing is waiting on you there until you ask for a new plan.\n\nYour budget: 23k of the 500k team budget is used today, all of it by the Manager's planning attempts. No lane has spent anything since yesterday evening.\n\nWhat I would do next: open the board, read the Manager's last message, and either ask for a new plan with the same goal or change the Manager's model first, since the same model has now failed to plan twice.";
const PA_CODE_MARK: &str = "fixture: a code block";
/// PA's reply written a word at a time over about 25 s, as a model streams it (Elroy, 9 Dec: see the reply as it is written).
const PA_STREAM_MARK: &str = "fixture: stream the reply";

/// A completion whose text arrives a word every 250 ms, so the walk can measure PA while the reply is half written.
fn streamed_reply(text: &'static str) -> ([(&'static str, &'static str); 1], axum::body::Body) {
    let words: Vec<String> = text.split_inclusive(' ').map(String::from).collect();
    let chunk = |delta: serde_json::Value, reason: serde_json::Value| {
        serde_json::json!({"id":"fixture","object":"chat.completion.chunk",
        "created":1,"model":"fixture-chat","choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
    };
    let pieces: Vec<String> = words
        .iter()
        .enumerate()
        .map(|(i, word)| {
            chunk(
                if i == 0 {
                    serde_json::json!({"role":"assistant","content":word})
                } else {
                    serde_json::json!({"content":word})
                },
                serde_json::Value::Null,
            )
            .to_string()
        })
        .chain([
            chunk(serde_json::json!({}), serde_json::json!("stop")).to_string(),
            "[DONE]".to_string(),
        ])
        .collect();
    let body = futures_util::stream::unfold(0usize, move |i| {
        let next = pieces.get(i).cloned();
        async move {
            let piece = next?;
            if i > 0 {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            Some((
                Ok::<_, std::convert::Infallible>(format!("data: {piece}\n\n")),
                i + 1,
            ))
        }
    });
    (
        [("content-type", "text/event-stream")],
        axum::body::Body::from_stream(body),
    )
}
const PA_CODE_REPLY: &str = "Run this in the project to see the lanes' branches:\n\n```bash\ngit for-each-ref --format='%(refname:short) %(committerdate:relative) %(subject)' refs/heads/tiller/lanes/ | sort -k2\n```\n\nEach line is one lane's branch, its last commit time and subject.";

/// One streamed completion that thinks (reasoning_content, which Pi reads as a thinking block) and then calls Bash.
fn steps_completion(turn: usize, command: &str) -> ([(&'static str, &'static str); 1], String) {
    tool_completion(turn, "bash", serde_json::json!({"command":command}))
}

/// A turn that thinks and then calls `tool` with `args`, as Pi's model would.
fn tool_completion(
    turn: usize,
    tool: &str,
    args: serde_json::Value,
) -> ([(&'static str, &'static str); 1], String) {
    let chunk = |delta: serde_json::Value, reason: serde_json::Value| {
        serde_json::json!({"id":"fixture","object":"chat.completion.chunk",
        "created":1,"model":"fixture-chat","choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
    };
    let thinking = chunk(
        serde_json::json!({"role":"assistant","reasoning_content":STEPS_THINKING}),
        serde_json::Value::Null,
    );
    let call = chunk(
        serde_json::json!({"tool_calls":[{"index":0,"id":format!("fixture_steps_{turn}"),"type":"function",
        "function":{"name":tool,"arguments":args.to_string()}}]}),
        serde_json::Value::Null,
    );
    let done = chunk(serde_json::json!({}), serde_json::json!("tool_calls"));
    (
        [("content-type", "text/event-stream")],
        format!("data: {thinking}\n\ndata: {call}\n\ndata: {done}\n\ndata: [DONE]\n\n"),
    )
}

/// Files with one of `names` under `dir` (to `depth` levels), as "path: first line".
fn files_named(dir: &std::path::Path, names: &[&str], depth: usize, found: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir()
            && depth > 0
            && entry.file_name() != ".git"
            && entry.file_name() != "node_modules"
        {
            files_named(&path, names, depth - 1, found);
        } else if kind.is_file() && names.iter().any(|n| entry.file_name() == *n) {
            let first = fs::read_to_string(&path)
                .unwrap_or_default()
                .lines()
                .next()
                .unwrap_or("")
                .chars()
                .take(60)
                .collect::<String>();
            found.push(format!("{}: {first}", path.display()));
        }
    }
}

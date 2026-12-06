use gtk::{gdk::prelude::WindowExtManual, prelude::*};
use std::{
    cell::RefCell,
    fs,
    process::Command,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tiller_desktop::{ORIGIN, install_pi, webview};
use tiller_server::Runner;
use tokio::runtime::Runtime;
use wry::{WebContext, WebViewBuilderExtUnix};

fn main() {
    if std::env::var_os("TILLER_NATIVE_SMOKE").is_none() {
        println!(
            "Set TILLER_NATIVE_SMOKE=1 in a graphical Linux session to run the native smoke check."
        );
        return;
    }
    const PROFILE: &str = "TILLER_NATIVE_GITHUB_CHILD_PROFILE";
    if let Some(profile) = std::env::var_os(PROFILE) {
        smoke(std::path::Path::new(&profile));
        return;
    }
    let folder = tempfile::tempdir().unwrap();
    let guide = std::env::var_os("TILLER_GUIDE_DIR").is_some() && std::env::var_os("TILLER_VERIFY_VIEWS").is_none();
    if std::env::var_os("TILLER_VERIFY_GITHUB").is_some() || guide {
        // The desktop and its native webview must exit before reopening this same profile.
        let status = Command::new(std::env::current_exe().unwrap())
            .env(PROFILE, folder.path())
            .status()
            .unwrap();
        assert!(status.success(), "Desktop verification process failed");
        let runtime = Runtime::new().unwrap();
        let state = folder.path().join("state");
        if guide { runtime.block_on(verify_study_restart(&state)); }
        else { runtime.block_on(verify_github_restart(&state)); }
    } else {
        smoke(folder.path());
    }
}

fn smoke(folder: &std::path::Path) {
    let project = folder.join("repo");
    let export_file = folder.join("exported-run.json");
    let backup_file = folder.join("workspace-backup.json");
    let terminal_project = folder.join("terminal-fixture");
    fs::create_dir(&project).unwrap();
    assert!(Command::new("/usr/bin/python3")
        .args(["-I", "-S", "-c", "import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute('CREATE TABLE courses (name TEXT)'); db.execute('INSERT INTO courses VALUES (?)', ('Linear Algebra',)); db.commit(); db.close()"])
        .arg(project.join("sample.db")).status().unwrap().success());
    fs::write(project.join("sample-api.json"),r#"{"openapi":"3.1.0","paths":{"/students":{"get":{"summary":"Student directory"}}}}"#).unwrap();
    fs::write(project.join("course.md"), "Lavender grows best in direct sunlight.\n").unwrap();
    fs::create_dir_all(project.join("images/examples")).unwrap();
    fs::write(project.join("images/examples/diagram test.svg"), r#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8" fill="green"/></svg>"#).unwrap();
    fs::write(project.join("README.md"), "# Desktop Markdown\n\n**Important** and `inline`.\n\n| Name | Result |\n|---|---|\n| Tiller | Ready |\n\n- [x] Verified\n\n![Local diagram](images/examples/diagram%20test.svg)\n\n[Next document](next.md)\n").unwrap();
    fs::write(project.join("next.md"), "# Second Document\n").unwrap();
    fs::create_dir_all(project.join(".pi/skills/tiller-composer")).unwrap();
    fs::write(project.join(".pi/skills/tiller-composer/SKILL.md"),
        "---\nname: tiller-composer\ndescription: Composer preview fixture.\n---\nVerified skill preview body.").unwrap();
    fs::write(
        project.join("reference.png"),
        [
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 2,
            8, 2, 0, 0, 0, 253, 212, 154, 115, 0, 0, 0, 16, 73, 68, 65, 84, 120, 156, 99, 56, 163,
            228, 2, 68, 12, 16, 10, 0, 35, 166, 4, 201, 35, 209, 84, 154, 0, 0, 0, 0, 73, 69, 78,
            68, 174, 66, 96, 130,
        ],
    )
    .unwrap();
    let stream = "BT /F1 12 Tf 48 720 Td (Reviewed PDF fixture explains orbital motion.) Tj ET";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut xref = String::from("xref\n0 6\n0000000000 65535 f \n");
    for (index, object) in objects.iter().enumerate() {
        xref.push_str(&format!("{:010} 00000 n \n", pdf.len()));
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
    }
    let offset = pdf.len();
    pdf.push_str(&format!(
        "{xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n"
    ));
    fs::write(project.join("review.pdf"), pdf).unwrap();
    fs::create_dir(project.join("vendor")).unwrap();
    fs::write(
        project.join("vendor/tiller_fixture_dependency.py"),
        "STATUS = 'prepared'\n",
    )
    .unwrap();
    fs::create_dir(project.join("more")).unwrap();
    for index in 0..70 {
        fs::write(project.join(format!("more/file-{index:02}.md")), "A file\n").unwrap();
    }
    fs::write(
        project.join("long.md"),
        format!("# Long document\n\n{}", "One paragraph.\n\n".repeat(100)),
    )
    .unwrap();
    fs::write(project.join("wide.txt"), format!("{}\n", "a".repeat(1_000))).unwrap();
    fs::write(
        project.join("math.mjs"),
        "export const double = value => value;\n",
    )
    .unwrap();
    fs::write(project.join("math.test.mjs"), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {double} from './math.mjs';\ntest('double', () => assert.equal(double(3), 6));\n").unwrap();
    for args in [
        &["init", "-q"][..],
        &["add", "."][..],
        &[
            "-c",
            "user.name=Tiller test",
            "-c",
            "user.email=tiller@example.invalid",
            "commit",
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
    assert!(
        Command::new("git")
            .args(["clone", "--quiet", "--no-hardlinks"])
            .arg(&project)
            .arg(&terminal_project)
            .status()
            .unwrap()
            .success()
    );
    let verify_github = std::env::var_os("TILLER_VERIFY_GITHUB").is_some();
    if verify_github {
        assert!(
            Command::new("git")
                .args([
                    "remote",
                    "add",
                    "origin",
                    "https://github.com/octocat/Hello-World.git"
                ])
                .current_dir(&project)
                .status()
                .unwrap()
                .success()
        );
    }
    let verify_routing = std::env::var_os("TILLER_VERIFY_ROUTING").is_some();
    let routing_node = folder.join("routing-provider");
    if verify_routing {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&routing_node, include_str!("routing-provider.sh")).unwrap();
        fs::set_permissions(&routing_node, fs::Permissions::from_mode(0o700)).unwrap();
        let claude = folder.join("routing-auth");
        fs::write(
            &claude,
            "#!/bin/sh\nprintf '%s\\n' '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'\n",
        )
        .unwrap();
        fs::set_permissions(&claude, fs::Permissions::from_mode(0o700)).unwrap();
        // In this standalone test, no worker threads have been started yet.
        unsafe {
            std::env::set_var("WORKBENCH_CLAUDE", claude);
        }
    }
    gtk::init().unwrap();
    let runtime = Runtime::new().unwrap();
    let state_dir = folder.join("state");
    let mut pi = install_pi(&state_dir).unwrap();
    fs::create_dir_all(state_dir.join("runs/sample-plan")).unwrap();
    let html_output = state_dir.join("runs/sample-html");
    fs::create_dir_all(html_output.parent().unwrap()).unwrap();
    assert!(
        Command::new("git")
            .args(["clone", "--quiet", "--no-hardlinks"])
            .arg(&project)
            .arg(&html_output)
            .status()
            .unwrap()
            .success()
    );
    let sample_html = r#"<!doctype html><title>Rendered Hello</title>
        <meta http-equiv="refresh" content="0;url=/api/state">
        <style>h1 { background-image: url("/api/state?html-preview-resource"); }</style>
        <h1 style="color: rgb(12, 34, 56)" onclick="document.body.textContent='Clicked'">Hello, World!</h1>
        <a href="/api/state">Example link</a><img src="/api/state">
        <iframe src="/api/state"></iframe><base href="/"><form action="/api/state"></form>
        <script>document.body.textContent = 'Untrusted script executed';</script>"#;
    fs::write(html_output.join("rendered-hello.html"), sample_html).unwrap();
    fs::write(project.join("rendered-hello.html"), sample_html).unwrap();
    let earlier_capture = "68d3af4b-769c-49fd-9a08-739f5764e6fb";
    let later_capture = "fcb09fd6-44d9-4103-905c-450bc81646c2";
    let captures = state_dir.join("pi-context");
    fs::create_dir_all(&captures).unwrap();
    for (id, model, text) in [
        (
            earlier_capture,
            "gpt-fixture",
            "Original project instruction.",
        ),
        (
            later_capture,
            "claude-fixture",
            "Updated project instruction.",
        ),
    ] {
        let request = serde_json::json!([{
            "request":1,"model":model,"messages":[{"role":"system","text":text,"truncated":false}],
            "omitted_messages":0,"observations":{
                "rule_paths":["AGENTS.md"],"rule_text":[{"path":"AGENTS.md","text":text,"digest":id,"truncated":false}],
                "advertised_skills":[],"read_skills":[],"active_tools":[],"completed_tools":[],"declared_tools":[],"called_tools":[],"failed_tools":[]
            }
        }]);
        fs::write(
            captures.join(format!("{id}.json")),
            serde_json::to_vec(&request).unwrap(),
        )
        .unwrap();
    }
    let state = serde_json::json!({
        "projects": [{"id":"sample-project","name":"repo","root":project.canonicalize().unwrap(),"check":""}],
        "chats": [{
            "id":"sample-chat","project_id":"sample-project","title":"Message layout fixture","model":"Claude","busy":false,
            "messages":[
                {"speaker":"You","text":"Can you check the project layout?"},
                {"speaker":"Claude","text":"The project has a **README** and two nested folders."},
                {"speaker":"You","text":"Original-only follow-up."}
            ]
        },{
            "id":"sample-context","project_id":"sample-project","title":"Context comparison fixture","model":"Claude","busy":false,
            "messages":[
                {"speaker":"GPT","text":"The original rule was loaded.","context_usage":{"model":"gpt-fixture","capture_id":earlier_capture}},
                {"speaker":"Claude","text":"The updated rule was loaded.","context_usage":{"model":"claude-fixture","capture_id":later_capture}},
                {"speaker":"Tiller","text":"Asked Browser output fixture","related_chat":"sample-html-chat","exchange":{
                    "id":"sample-inbox-exchange","incoming":false,"status":"replied","reply":"The page has a heading.",
                    "question":"What is on the delivered page?","peer_title":"Browser output fixture","peer_model":"GPT","sent_at_ms":1796212800000u64
                }}
            ]
        },{
            "id":"sample-html-chat","project_id":"sample-project","title":"Browser output fixture","model":"GPT","busy":false,
            "messages":[{"speaker":"Tiller","text":"Delivered the HTML page.","run_id":"sample-html"},
                {"speaker":"Tiller","text":"Question from Context comparison fixture","related_chat":"sample-context","exchange":{
                    "id":"sample-inbox-exchange","incoming":true,"status":"replied","reply":"The page has a heading.",
                    "question":"What is on the delivered page?","peer_title":"Context comparison fixture","peer_model":"Claude","sent_at_ms":1796212800000u64
                }}]
        }],
        "runs": [{
            "id":"sample-plan","chat_id":"sample-chat","project_id":"sample-project","mode":"Plan","model":"GPT","status":"Completed",
            "goal":"Fix double(value) in math.mjs so it returns twice the input. Leave the tests unchanged.",
            "plan":"Update only math.mjs so double(value) correctly returns twice the input. Keep the named export and leave tests unchanged.",
            "events":["Pi tool: read"],"checks":"","before":"","after":"",
            "tool_activity":{"0":{"tool":"read","model":"GPT","path":"math.mjs","offset":1,"limit":8,"started_at_ms":1796212800000u64,"duration_ms":19,"failed":false}}
        },{
            "id":"sample-html","chat_id":"sample-html-chat","project_id":"sample-project","mode":"Build","model":"GPT","status":"Completed",
            "goal":"Create a rendered Hello World page.","events":[],"checks":"","before":"","after":"",
            "verified_files":["rendered-hello.html"]
        }]
    });
    fs::write(
        state_dir.join("state.json"),
        serde_json::to_vec(&state).unwrap(),
    )
    .unwrap();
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
    let mcp_fixture = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/mcp-fixture.mjs");
    let mcp_receipts = state_dir.join("connectors/stdio/fixture/mcp-receipts.jsonl");
    let private = state_dir.join("connectors/catalog.json");
    let mcp_args = serde_json::to_string(&[
        mcp_fixture,
        "/tmp/tiller-mcp/mcp-receipts.jsonl",
        private.to_str().unwrap(),
    ])
    .unwrap();
    let mcp_node = serde_json::to_string(&pi.node).unwrap();
    let mcp_model = std::env::var("TILLER_VERIFY_MCP_MODEL").ok();
    let model_setting = serde_json::to_string(&mcp_model).unwrap();
    if verify_routing {
        std::os::unix::fs::symlink(&pi.node, folder.join("routing-node")).unwrap();
        pi.node = routing_node;
    }
    if std::env::var_os("TILLER_GUIDE_DIR").is_some() {
        let mut ledger = std::io::BufWriter::new(fs::File::create(state_dir.join("activity.jsonl")).unwrap());
        use std::io::Write;
        for n in 0..2000 {
            writeln!(ledger, "{}", serde_json::json!({"at":1_800_000_000_000_u64 + n as u64,"entity":"fixture","action":"Ledger layout fixture","id":format!("layout-{n}"),"project":"sample-project"})).unwrap();
        }
        ledger.flush().unwrap();
    }
    let runner = Runner::open_with_pi(&state_dir, ORIGIN.into(), Some(pi)).unwrap();
    let managed_mcp = std::env::var_os("TILLER_VERIFY_MANAGED_MCP").is_some();
    if managed_mcp { runtime.block_on(runner.start_queued()); }
    assert!(Runner::open(&state_dir, ORIGIN.into()).is_err());
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(1280, 800);
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let result = Rc::new(RefCell::new(None));
    let response = Rc::clone(&result);
    let screenshot_path = std::env::var_os("TILLER_NATIVE_SCREENSHOT");
    let screenshot_window = window.clone();
    let guide_dir = std::env::var_os("TILLER_GUIDE_DIR").map(std::path::PathBuf::from);
    let guide = guide_dir.is_some();
    let verify_plan_build = std::env::var_os("TILLER_VERIFY_PLAN_BUILD").is_some();
    let verify_skip_checks = std::env::var_os("TILLER_VERIFY_SKIP_CHECKS").is_some();
    let verify_stream = std::env::var_os("TILLER_VERIFY_STREAM").is_some();
    let verify_delivery = std::env::var_os("TILLER_VERIFY_DELIVERY").is_some();
    let verify_context_delivery = std::env::var_os("TILLER_VERIFY_CONTEXT_DELIVERY").is_some();
    let verify_run_inputs = std::env::var_os("TILLER_VERIFY_RUN_INPUTS").is_some();
    let verify_terminal = std::env::var_os("TILLER_VERIFY_TERMINAL").is_some();
    let verify_teams = std::env::var_os("TILLER_VERIFY_TEAMS").is_some();
    let teams_frames = std::env::var_os("TILLER_TEAMS_FRAMES").map(std::path::PathBuf::from);
    let zoom = if std::env::var_os("TILLER_NATIVE_ZOOM_125").is_some() {
        1.25
    } else {
        1.0
    };
    let verify_views = std::env::var_os("TILLER_VERIFY_VIEWS").is_some();
    let verify_background = std::env::var_os("TILLER_VERIFY_BACKGROUND").is_some();
    let setup = format!(
        "window.managedMcp = {managed_mcp}; window.verifyViews = {verify_views}; window.captureGuide = {guide}; window.verifyBackground = {verify_background}; window.testZoom = {zoom}; window.mcpNode = {mcp_node}; window.mcpArgs = {mcp_args}; window.mcpModel = {model_setting}; window.testProject = {:?}; window.testTerminalProject = {:?}; window.verifyGitHub = {verify_github}; window.verifyPlanBuild = {verify_plan_build}; window.verifySkipChecks = {verify_skip_checks}; window.verifyStream = {verify_stream}; window.verifyDelivery = {verify_delivery}; window.verifyContextDelivery = {verify_context_delivery}; window.verifyRunInputs = {verify_run_inputs}; window.verifyTerminal = {verify_terminal}; window.verifyRouting = {verify_routing}; window.verifyTeams = {verify_teams};",
        project.to_str().unwrap(),
        terminal_project.to_str().unwrap(),
    );
    let mut context = WebContext::new(Some(state_dir.join("webview")));
    let preview_resource_requested = Arc::new(AtomicBool::new(false));
    let observed_request = preview_resource_requested.clone();
    let routes = runner.router().layer(axum::middleware::from_fn(
        move |request: axum::extract::Request, next: axum::middleware::Next| {
            if request.uri().query() == Some("html-preview-resource") {
                observed_request.store(true, Ordering::Relaxed);
            }
            next.run(request)
        },
    ));
    let decision_fixture = state_dir.join("decisions.json");
    let image_fixture = project.join("reference.png");
    let web_focus = Rc::new(RefCell::new(std::rc::Weak::<wry::WebView>::new()));
    let focus_request = web_focus.clone();
    let view = webview(&mut context, &runtime, routes)
        .with_initialization_script(setup + include_str!("teams-walk.js") + include_str!("smoke.js"))
        .with_ipc_handler(move |request| {
            if request.body() == "FOCUS_WEBVIEW" {
                if let Some(web) = focus_request.borrow().upgrade() {
                    web.focus().expect("return keyboard focus to the test webview");
                }
                return;
            }
            if verify_views && let Some(chat)=request.body().strip_prefix("SAMPLE DECISION ")
                && chat.len()==36 && chat.bytes().all(|b|b.is_ascii_hexdigit() || b==b'-') {
                let record=serde_json::json!([{"id":"15d2dece-4889-432b-b556-aa16bdd3f83a","chat":chat,"created":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis(),"questions":[{"header":"Portfolio layout","question":"How should the project gallery arrange your portfolio pieces?","options":["Responsive grid","Vertical list"],"preview":"Grid shows two columns on desktop and one on mobile.","multiple":false}],"answered":null,"answers":null,"delivered":false}]);
                fs::write(&decision_fixture,serde_json::to_vec(&record).unwrap()).unwrap();
                return;
            }
            if request.body() == "MUTATE_IMAGE_FIXTURE" {
                let mut bytes = fs::read(&image_fixture).unwrap();
                bytes.push(0);
                fs::write(&image_fixture, bytes).unwrap();
                return;
            }
            if request.body().starts_with("TRACE ") {
                eprintln!("{}", request.body());
                return;
            }
            if (guide || verify_views)
                && let Some(width) = request
                    .body()
                    .strip_prefix("WIDTH ")
                    .and_then(|w| w.parse::<i32>().ok())
                && [390, 720, 1440].contains(&width)
            {
                screenshot_window.resize(width, 800);
                return;
            }
            if let Some(role) = request.body().strip_prefix("GUIDE ")
                && ["developer", "student", "researcher","command-center","decisions"].contains(&role)
                && let Some(folder) = &guide_dir
                && let Some(window) = screenshot_window.window()
                && let Some(pixels) = window.pixbuf(0, 0, window.width(), window.height())
            {
                fs::create_dir_all(folder).unwrap();
                pixels
                    .savev(folder.join(format!("{role}.png")), "png", &[])
                    .expect("capture native guide image");
                return;
            }
            // The Calm teams walk saves a frame per contract row (TILLER_TEAMS_FRAMES).
            if let Some(name) = request.body().strip_prefix("FRAME ")
                && !name.is_empty()
                && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                && let Some(folder) = &teams_frames
                && let Some(window) = screenshot_window.window()
                && let Some(pixels) = window.pixbuf(0, 0, window.width(), window.height())
            {
                fs::create_dir_all(folder).unwrap();
                pixels.savev(folder.join(format!("{name}.png")), "png", &[]).expect("save teams walk frame");
                return;
            }
            if request.body() == "SNAPSHOT" {
                if let Some(path) = &screenshot_path
                    && let Some(window) = screenshot_window.window()
                    && let Some(pixels) = window.pixbuf(0, 0, window.width(), window.height())
                {
                    pixels
                        .savev(path, "png", &[])
                        .expect("save test window screenshot");
                }
                return;
            }
            response.replace(Some(request.into_body()));
            gtk::main_quit();
        })
        .build_gtk(&container)
        .unwrap();
    let view=Rc::new(view);
    *web_focus.borrow_mut()=Rc::downgrade(&view);
    if zoom != 1.0 {
        view.zoom(zoom).expect("set native webview zoom to 125%");
    }
    window.show_all();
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
    let requested_export = export_file.clone();
    gtk::glib::timeout_add_local(Duration::from_millis(100), move || {
        for window in gtk::Window::list_toplevels() {
            if let Ok(chooser) = window.downcast::<gtk::FileChooserDialog>()
                && chooser.title().as_deref() == Some("Save run evidence")
            {
                if chooser.filename().as_deref() == Some(requested_export.as_path()) {
                    chooser.response(gtk::ResponseType::Accept);
                    return gtk::glib::ControlFlow::Break;
                }
                chooser.set_current_folder(requested_export.parent().unwrap());
                chooser.set_current_name("exported-run.json");
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    let report_path = folder.join("research-report.md");
    let requested_report = report_path.clone();
    gtk::glib::timeout_add_local(Duration::from_millis(100), move || {
        for window in gtk::Window::list_toplevels() {
            if let Ok(dialog) = window.downcast::<gtk::FileChooserDialog>()
                && dialog.title().as_deref() == Some("Save research notebook")
            {
                if dialog.filename().as_deref() == Some(requested_report.as_path()) {
                    dialog.response(gtk::ResponseType::Accept);
                    return gtk::glib::ControlFlow::Break;
                }
                dialog.set_current_folder(requested_report.parent().unwrap());
                dialog.set_current_name("research-report.md");
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    let selected_backup = backup_file.clone();
    gtk::glib::timeout_add_local(Duration::from_millis(100), move || {
        for window in gtk::Window::list_toplevels() {
            let Ok(chooser) = window.downcast::<gtk::FileChooserDialog>() else {
                continue;
            };
            match chooser.title().as_deref() {
                Some("Save workspace backup") => {
                    if chooser.filename().as_deref() == Some(selected_backup.as_path()) {
                        chooser.response(gtk::ResponseType::Accept);
                    } else {
                        chooser.set_current_folder(selected_backup.parent().unwrap());
                        chooser.set_current_name("workspace-backup.json");
                    }
                }
                Some("Open workspace backup") => {
                    if chooser.filename().as_deref() == Some(selected_backup.as_path()) {
                        chooser.response(gtk::ResponseType::Accept);
                        return gtk::glib::ControlFlow::Break;
                    }
                    chooser.set_filename(&selected_backup);
                }
                _ => {}
            }
        }
        gtk::glib::ControlFlow::Continue
    });
    gtk::glib::timeout_add_local_once(
        Duration::from_secs(
            if verify_routing
                || verify_delivery
                || verify_context_delivery
                || verify_run_inputs
                || mcp_model.as_deref() == Some("GPT")
            {
                240
            } else if guide || verify_plan_build || verify_stream || mcp_model.is_some() {
                180
            } else {
                65
            },
        ),
        gtk::main_quit,
    );
    gtk::main();
    window.close();
    drop(view);
    while gtk::events_pending() {
        gtk::main_iteration_do(false);
    }
    let result = result.take();
    if verify_routing && result.as_deref() != Some("PASS") {
        eprintln!(
            "Routing fixture launches:\n{}",
            fs::read_to_string(folder.join("routing-audit")).unwrap_or_default()
        );
    }
    assert_eq!(result.as_deref(), Some("PASS"));
    if verify_teams {
        return;
    }
    if managed_mcp {
        let log=fs::read_to_string(mcp_receipts).unwrap();
        let calls:Vec<serde_json::Value>=log.lines().map(|line|serde_json::from_str(line).unwrap()).collect();
        assert_eq!(calls.len(),1);
        assert_eq!(calls[0]["arguments"]["message"],"approved-garden");
        return;
    }
    if guide && !verify_views {
        let report = fs::read_to_string(report_path).unwrap();
        assert!(report.contains("supported") && report.contains("Lavender needs sunlight"));
        for i in 1..=5 { assert!(report.contains(&format!("Orbital study {i}"))); }
        return;
    }
    if verify_views || verify_background {
        return;
    }
    let backup: serde_json::Value =
        serde_json::from_slice(&fs::read(backup_file).unwrap()).unwrap();
    assert_eq!(backup["format"], "tiller-workspace");
    assert_eq!(backup["version"], 1);
    assert!(
        backup["workspace"]["chats"]
            .as_array()
            .unwrap()
            .iter()
            .any(|chat| chat["id"] == "sample-chat")
    );
    assert!(
        backup["workspace"]["projects"]
            .as_array()
            .unwrap()
            .iter()
            .all(|project| project["check"] == "")
    );

    for name in ["runs", "preserved-runs", "checkout-cleanup"] {
        assert!(!state_dir.join(name).join("sample-html").exists());
    }
    assert_eq!(
        fs::read_to_string(project.join("rendered-hello.html")).unwrap(),
        sample_html,
    );
    assert!(
        !preview_resource_requested.load(Ordering::Relaxed),
        "The static HTML preview reached the API through a CSS URL."
    );
    let exported: serde_json::Value =
        serde_json::from_slice(&fs::read(export_file).unwrap()).unwrap();
    assert_eq!(exported["schema_version"], 1);
    assert_eq!(exported["run_id"], "sample-plan");
    assert_eq!(exported["tool_activity"]["0"]["path"], "math.mjs");
    if verify_routing {
        let cancelled = fs::read_to_string(folder.join("cancelled-mcp-children")).unwrap();
        let graceful = fs::read_to_string(folder.join("mcp-children-exited")).unwrap();
        assert_eq!(cancelled, graceful);
        let pids: Vec<u32> = cancelled
            .lines()
            .map(|line| line.parse().unwrap())
            .collect();
        assert_eq!(pids.len(), 2);
        assert_ne!(pids[0], pids[1]);
        assert!(
            pids.iter()
                .all(|pid| !std::path::Path::new("/proc").join(pid.to_string()).exists())
        );
    }
    if verify_run_inputs {
        let state: serde_json::Value =
            serde_json::from_slice(&fs::read(state_dir.join("state.json")).unwrap()).unwrap();
        let run = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|run| {
                run["goal"]
                    .as_str()
                    .is_some_and(|goal| goal.starts_with("Create input-preview.html"))
            })
            .expect("reviewed run persisted");
        let id = run["id"].as_str().unwrap();
        let artifact: serde_json::Value = serde_json::from_slice(
            &fs::read(state_dir.join("run-inputs").join(format!("{id}.json"))).unwrap(),
        )
        .unwrap();
        let suffix = format!("_{id}.jsonl");
        let session = fs::read_dir(state_dir.join("pi-sessions"))
            .unwrap()
            .filter_map(Result::ok)
            .find(|entry| entry.file_name().to_string_lossy().ends_with(&suffix))
            .expect("reviewed run has a Pi session");
        let log = fs::read_to_string(session.path()).unwrap();
        let user = log
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .find(|event| event["type"] == "message" && event["message"]["role"] == "user")
            .expect("Pi recorded the initial user message");
        let content = &user["message"]["content"];
        let text = content.as_str().map(str::to_owned).unwrap_or_else(|| {
            content
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|item| item["text"].as_str())
                .collect()
        });
        assert_eq!(Some(text.as_str()), artifact[0]["text"].as_str());
    }
    if mcp_model.is_some() {
        let file = fs::read_to_string(mcp_receipts).unwrap();
        let receipts: Vec<serde_json::Value> = file
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            receipts.len(),
            if mcp_model.as_deref() == Some("GPT") {
                2
            } else {
                1
            }
        );
        assert_eq!(receipts[0]["name"], "send_message");
        assert_eq!(receipts[0]["arguments"]["message"], "tiller-allowed");
        if mcp_model.as_deref() == Some("GPT") {
            assert_eq!(receipts[1]["name"], "send_message");
            assert_eq!(receipts[1]["arguments"]["message"], "tiller-run");
        }
    }
    println!(
        "Native folder selection, bundled Pi without PATH, GFM image preview, Source toggle, and integrations navigation passed."
    );
}

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn call(router: &Router, path: &str, data: Option<Value>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(path).header("origin", ORIGIN);
    if data.is_some() {
        request = request
            .method("POST")
            .header("content-type", "application/json");
    }
    let response = router
        .clone()
        .oneshot(
            request
                .body(data.map_or_else(Body::empty, |body| Body::from(body.to_string())))
                .unwrap(),
        )
        .await
        .unwrap();
    let code = response.status();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    (
        code,
        serde_json::from_slice(&bytes).unwrap_or_else(|e| panic!("{path} returned {code}: {e}")),
    )
}

async fn verify_study_restart(state_dir: &std::path::Path) {
    let runner = Runner::open_with_pi(
        state_dir,
        ORIGIN.into(),
        Some(install_pi(state_dir).unwrap()),
    )
    .unwrap();
    let router = runner.router();
    let (status, book) = call(
        &router,
        "/api/projects/sample-project/notebook",
        Some(json!({"action":"list"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(book["practice_history"].as_array().unwrap().len(), 2);
    assert_eq!(book["review_cards"].as_object().unwrap().len(), 2);
    let (_, state) = call(&router, "/api/state", None).await;
    let mut reminders = 0;
    for chat in state["chats"].as_array().unwrap() {
        let (_, schedule) = call(
            &router,
            &format!("/api/chats/{}/schedules", chat["id"].as_str().unwrap()),
            None,
        )
        .await;
        for job in schedule["jobs"].as_array().into_iter().flatten() {
            if job["prompt"] == "Study reminder: Orbital motion" {
                assert_eq!(job["recurring"], false);
                reminders += 1;
            }
        }
    }
    assert_eq!(reminders, 1, "expected one restored study reminder");
    for format in ["tex", "pdf", "docx", "bib", "ris", "csl"] {
        let path = format!("/api/projects/sample-project/research-report?format={format}");
        let response = router
            .clone()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "export {format}");
        let bytes = to_bytes(response.into_body(), 4 * 1024 * 1024)
            .await
            .unwrap();
        let output = state_dir.join(format!("report.{format}"));
        fs::write(&output, &bytes).unwrap();
        let text = match format {
            "pdf" | "docx" => {
                let extracted = if format == "pdf" {
                    Command::new("pdftotext")
                        .arg(&output)
                        .arg("-")
                        .output()
                        .unwrap()
                } else {
                    Command::new("unzip")
                        .arg("-p")
                        .arg(&output)
                        .arg("word/document.xml")
                        .output()
                        .unwrap()
                };
                assert!(extracted.status.success());
                String::from_utf8(extracted.stdout).unwrap()
            }
            _ => String::from_utf8(bytes.to_vec()).unwrap(),
        };
        assert!(
            text.contains("Orbital study 5"),
            "{format} is missing paper 5"
        );
        if matches!(format, "pdf" | "docx" | "tex") {
            assert!(
                text.contains("supported") && text.contains("These five papers"),
                "{format} omitted the claim assessment or synthesis"
            );
        }
    }
}

async fn verify_github_restart(state_dir: &std::path::Path) {
    let choice = state_dir.join("github-connection");
    assert_eq!(fs::read_to_string(&choice).unwrap(), "external\n");
    let restarted = Runner::open(state_dir, ORIGIN.into()).expect("reopen verified GitHub profile");
    let routes = restarted.router();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        let (code, status) = call(&routes, "/api/integrations", None).await;
        assert_eq!(code, StatusCode::OK);
        if status["github"]["connected"] == true {
            break;
        }
        assert!(
            status["github"]["restoring"] == true && tokio::time::Instant::now() < deadline,
            "the reopened workspace did not restore its selected GitHub sign-in"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let query = json!({"action":"list","project_id":"sample-project"});
    let (code, results) = call(&routes, "/api/integrations/github", Some(query.clone())).await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(results["repository"], "octocat/Hello-World");
    assert!(!results["entries"].as_array().unwrap().is_empty());
    let (code, status) = call(
        &routes,
        "/api/integrations/github",
        Some(json!({"action":"disconnect"})),
    )
    .await;
    assert_eq!(code, StatusCode::OK);
    assert_eq!(status["status"]["connected"], false);
    assert!(!choice.exists());
    drop(routes);
    drop(restarted);

    let restarted = Runner::open(state_dir, ORIGIN.into()).expect("reopen verified GitHub profile");
    let routes = restarted.router();
    let (_, status) = call(&routes, "/api/integrations", None).await;
    assert_eq!(status["github"]["connected"], false);
    assert_eq!(status["github"]["pending"], false);
    let (_, blocked) = call(&routes, "/api/integrations/github", Some(query)).await;
    assert_eq!(blocked["error"], "Sign in to GitHub first.");
    println!(
        "GitHub: explicit sign-in restored after workspace restart, read live public repository, disconnect persisted."
    );
}

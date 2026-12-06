// The native desktop smoke: the real window, the real WebKit view and the in-process engine, driven by smoke.js (the
// app at /: Add project with the native folder chooser, Files, Search, Terminal, Changes, Integrations, Settings, a
// project switch and the dark theme) or by teams-walk.js (TILLER_VERIFY_TEAMS=1, the Calm teams contract C1 to C17).
use gtk::{gdk::prelude::WindowExtManual, prelude::*};
use std::{cell::RefCell, fs, process::Command, rc::Rc, time::Duration};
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
    let folder = tempfile::tempdir().unwrap();
    smoke(folder.path());
}

fn git(args: &[&str], dir: &std::path::Path) {
    assert!(Command::new("git").args(args).current_dir(dir).status().unwrap().success());
}

fn smoke(folder: &std::path::Path) {
    let project = folder.join("repo");
    let second_project = folder.join("terminal-fixture");
    fs::create_dir(&project).unwrap();
    fs::write(project.join("README.md"), "# Desktop Markdown\n\n**Important** and `inline`.\n").unwrap();
    fs::write(project.join("course.md"), "Lavender grows best in direct sunlight.\n").unwrap();
    fs::create_dir(project.join("src")).unwrap();
    fs::write(project.join("src/math.mjs"), "export const double = value => value * 2;\n").unwrap();
    git(&["init", "-q"], &project);
    git(&["add", "."], &project);
    git(&["-c", "user.name=Tiller test", "-c", "user.email=tiller@example.invalid", "commit", "-qm", "fixture"], &project);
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
    let pi = install_pi(&state_dir).unwrap();
    // The bundled Pi runs with a cleared environment: no PATH, no system Node.
    let version = Command::new(&pi.node).env_clear().arg(&pi.cli).arg("--version").output().unwrap();
    assert!(version.status.success(), "{}", String::from_utf8_lossy(&version.stderr));
    assert!(String::from_utf8_lossy(&version.stdout).contains("1.4.0"));
    let runner = Runner::open_with_pi(&state_dir, ORIGIN.into(), Some(pi)).unwrap();
    // The desktop starts queued work and the teams loop at launch (service.rs). Only the live walk starts them here: in the
    // deterministic walk a manager would try to run without a sign-in and race the walk's own commands.
    if std::env::var_os("TILLER_VERIFY_TEAMS_LIVE").is_some() {
        runtime.block_on(runner.start_queued());
    }
    assert!(Runner::open(&state_dir, ORIGIN.into()).is_err(), "a second runner opened the same state");

    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_default_size(1280, 800);
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let result = Rc::new(RefCell::new(None));
    let response = Rc::clone(&result);
    let frame_window = window.clone();
    let frames = std::env::var_os("TILLER_NATIVE_FRAMES")
        .or_else(|| std::env::var_os("TILLER_TEAMS_FRAMES"))
        .map(std::path::PathBuf::from);
    let verify_teams = std::env::var_os("TILLER_VERIFY_TEAMS").is_some();
    let verify_teams_live = std::env::var_os("TILLER_VERIFY_TEAMS_LIVE").is_some();
    let setup = format!(
        "window.testProject = {:?}; window.testTerminalProject = {:?}; window.verifyTeams = {verify_teams}; window.verifyTeamsLive = {verify_teams_live};",
        project.to_str().unwrap(),
        second_project.to_str().unwrap(),
    );
    let mut context = WebContext::new(Some(state_dir.join("webview")));
    let view = webview(&mut context, &runtime, runner.router())
        .with_initialization_script(setup + include_str!("teams-walk.js") + include_str!("smoke.js"))
        .with_ipc_handler(move |request| {
            let body = request.body();
            if body.starts_with("TRACE ") {
                eprintln!("{body}");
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
        Duration::from_secs(if verify_teams_live { 900 } else { 180 }),
        gtk::main_quit,
    );
    gtk::main();
    window.close();
    drop(view);
    while gtk::events_pending() {
        gtk::main_iteration_do(false);
    }
    assert_eq!(result.take().as_deref(), Some("PASS"));
    if verify_teams {
        return;
    }
    // Both folders added through the Add project sheet are registered with the engine.
    let state: serde_json::Value = serde_json::from_slice(&fs::read(state_dir.join("state.json")).unwrap()).unwrap();
    let roots: Vec<_> = state["projects"].as_array().unwrap().iter().map(|p| p["root"].as_str().unwrap().to_owned()).collect();
    for folder in [&project, &second_project] {
        let root = folder.canonicalize().unwrap();
        assert!(roots.iter().any(|r| std::path::Path::new(r) == root), "{} was not registered: {roots:?}", root.display());
    }
    println!("The app at /: Add project with the native folder chooser, Files, Search, Terminal, Changes, Integrations, Settings with the bundled Pi, project switch and dark theme passed.");
}

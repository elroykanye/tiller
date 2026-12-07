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
    let verify_code = std::env::var_os("TILLER_VERIFY_CODE").is_some();
    let pi = install_pi(&state_dir).unwrap();
    let test_native_session = if verify_code {
        let registry = tiller_native_sessions::Registry::at(&state_dir);
        let session = registry.create(&project).unwrap();
        let directory = registry.directory(&session.id).unwrap();
        let header = serde_json::json!({"type":"session","version":3,"id":session.id,"timestamp":"2026-01-01T00:00:00.000Z","cwd":session.cwd});
        let entry = serde_json::json!({"type":"message","id":"abc123","parentId":null,"timestamp":"2026-01-01T00:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"History fixture"}],"timestamp":1767225601000u64}});
        fs::write(directory.join(format!("fixture_{}.jsonl", session.id)), format!("{header}\n{entry}\n")).unwrap();
        Some(session.id)
    } else { None };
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
    window.set_default_size(1360, 860);
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let result = Rc::new(RefCell::new(None));
    let response = Rc::clone(&result);
    let frame_window = window.clone();
    let point_window = window.clone();
    let tooltip_failures: Rc<RefCell<Vec<String>>> = Default::default();
    let tooltips_seen = Rc::clone(&tooltip_failures);
    let frames = std::env::var_os("TILLER_NATIVE_FRAMES")
        .or_else(|| std::env::var_os("TILLER_TEAMS_FRAMES"))
        .map(std::path::PathBuf::from);
    let verify_teams = std::env::var_os("TILLER_VERIFY_TEAMS").is_some();
    let verify_teams_live = std::env::var_os("TILLER_VERIFY_TEAMS_LIVE").is_some();
    let setup = format!(
        "window.testProject = {:?}; window.testTerminalProject = {:?}; window.testNativeSession = {}; window.verifyTeams = {verify_teams}; window.verifyTeamsLive = {verify_teams_live};",
        project.to_str().unwrap(),
        second_project.to_str().unwrap(),
        serde_json::to_string(&test_native_session).unwrap(),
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
            if let Some(keys) = body.strip_prefix("TYPE ") {
                let keys = keys.to_owned();
                std::thread::spawn(move || real_type(&keys));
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
        Duration::from_secs(if verify_teams_live { 1500 } else { 180 }),
        gtk::main_quit,
    );
    gtk::main();
    window.close();
    drop(view);
    while gtk::events_pending() {
        gtk::main_iteration_do(false);
    }
    assert_eq!(result.take().as_deref(), Some("PASS"));
    assert!(tooltips_seen.borrow().is_empty(), "a native tooltip window showed over the page after: {:?}", tooltips_seen.borrow());
    if verify_code {
        assert_eq!(fs::read_to_string(project.join("README.md")).unwrap(), "# Native GUI proof\n");
        return;
    }
    if verify_teams {
        if verify_teams_live {
            // C11: an edit allowed from the board card lands as a file, in the project or a lane's worktree.
            let mut found = Vec::new();
            for root in [&project, &state_dir] {
                files_named(root, &["hello.txt", "notes.txt", "todo.txt"], 6, &mut found);
            }
            eprintln!("TRACE C11 live: walk files on disk: {}", if found.is_empty() { "none".into() } else { found.join(" | ") });
        }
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

/// Moves the pointer to a root-window point through XTest and leaves it there.
fn real_move(x: i32, y: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(!display.is_null(), "real pointer input needs an X11 display");
        (xtst.XTestFakeMotionEvent)(display, -1, x, y, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// Type simple ASCII and Enter through XTest on the private test display.
fn real_type(text: &str) {
    use std::ffi::CString;
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real keyboard input");
    let xtst = Xf86vmode::open().expect("libXtst for real keyboard input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(!display.is_null(), "real keyboard input needs an X11 display");
        for ch in text.chars().chain(std::iter::once('\n')) {
            let name = match ch { '\n' => "Return".to_owned(), ' ' => "space".to_owned(), c if c.is_ascii_lowercase() => c.to_string(), _ => panic!("unsupported test key") };
            let keysym = (xlib.XStringToKeysym)(CString::new(name).unwrap().as_ptr());
            let keycode = (xlib.XKeysymToKeycode)(display, keysym);
            assert_ne!(keycode, 0, "test key is unavailable");
            (xtst.XTestFakeKeyEvent)(display, keycode as u32, 1, 0);
            (xtst.XTestFakeKeyEvent)(display, keycode as u32, 0, 0);
            (xlib.XFlush)(display);
            std::thread::sleep(Duration::from_millis(15));
        }
        (xlib.XCloseDisplay)(display);
    }
}

/// One left click at a root-window point through XTest, the way the X server injects a real mouse: move, press, release.
fn real_click(x: i32, y: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(!display.is_null(), "real pointer input needs an X11 display");
        (xtst.XTestFakeMotionEvent)(display, -1, x, y, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(150));
        (xtst.XTestFakeButtonEvent)(display, 1, 1, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(60));
        (xtst.XTestFakeButtonEvent)(display, 1, 0, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// One left-button drag between two root-window points through XTest: move, press, move in steps, release.
fn real_drag(x1: i32, y1: i32, x2: i32, y2: i32) {
    use x11_dl::{xlib::Xlib, xtest::Xf86vmode};
    let xlib = Xlib::open().expect("libX11 for real pointer input");
    let xtst = Xf86vmode::open().expect("libXtst for real pointer input");
    unsafe {
        let display = (xlib.XOpenDisplay)(std::ptr::null());
        assert!(!display.is_null(), "real pointer input needs an X11 display");
        (xtst.XTestFakeMotionEvent)(display, -1, x1, y1, 0);
        (xlib.XFlush)(display);
        std::thread::sleep(Duration::from_millis(150));
        (xtst.XTestFakeButtonEvent)(display, 1, 1, 0);
        (xlib.XFlush)(display);
        for step in 1..=10 {
            std::thread::sleep(Duration::from_millis(30));
            (xtst.XTestFakeMotionEvent)(display, -1, x1 + (x2 - x1) * step / 10, y1 + (y2 - y1) * step / 10, 0);
            (xlib.XFlush)(display);
        }
        std::thread::sleep(Duration::from_millis(60));
        (xtst.XTestFakeButtonEvent)(display, 1, 0, 0);
        (xlib.XFlush)(display);
        (xlib.XCloseDisplay)(display);
    }
}

/// Files with one of `names` under `dir` (to `depth` levels), as "path: first line".
fn files_named(dir: &std::path::Path, names: &[&str], depth: usize, found: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() && depth > 0 && entry.file_name() != ".git" && entry.file_name() != "node_modules" {
            files_named(&path, names, depth - 1, found);
        } else if kind.is_file() && names.iter().any(|n| entry.file_name() == *n) {
            let first = fs::read_to_string(&path).unwrap_or_default().lines().next().unwrap_or("").chars().take(60).collect::<String>();
            found.push(format!("{}: {first}", path.display()));
        }
    }
}

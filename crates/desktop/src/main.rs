mod runtime_paths;
use gtk::prelude::*;
use std::{
    env,
    ffi::OsStr,
    io::{self, Write},
    path::PathBuf,
};
use tiller_desktop::{PI_ARCHIVE, install_pi, webview};

use tokio::runtime::Runtime;
use wry::{WebContext, WebView, WebViewBuilderExtUnix};

fn runtime_path() -> Result<PathBuf, &'static str> {
    if let Some(path) = env::var_os("WORKBENCH_RUNTIME") {
        return Ok(PathBuf::from(path));
    }
    if let Ok(executable) = env::current_exe()
        && let Some(target) = executable.parent().and_then(std::path::Path::parent)
        && target.file_name().is_some_and(|name| name == "target")
        && let Some(checkout) = target.parent()
        && checkout.join("crates/desktop/Cargo.toml").is_file()
        && checkout.join("runtime").is_dir()
    {
        return Ok(checkout.join("runtime"));
    }
    runtime_paths::default_profile()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let argument = env::args_os().nth(1);
    #[cfg(windows)]
    if argument.as_deref() == Some(OsStr::new("--internal-terminal-helper")) {
        let mut args = env::args_os().skip(2);
        let history = args.next().ok_or("Missing terminal history path")?;
        if args.next().is_some() {
            return Err("Invalid terminal helper arguments".into());
        }
        std::process::exit(tiller_terminal::run_windows_terminal_helper(&history)?);
    }
    if argument.as_deref() == Some(OsStr::new("--internal-attempt-supervisor")) {
        let args = env::args_os().skip(2).collect::<Vec<_>>();
        let code = tiller_providers::attempt_supervisor::run(&args)?;
        std::process::exit(code);
    }
    if argument.as_deref() == Some(OsStr::new("--version")) {
        println!("Tiller {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if argument.as_deref() == Some(OsStr::new("--print-pi-archive")) {
        io::stdout().lock().write_all(PI_ARCHIVE)?;
        return Ok(());
    }
    if argument.as_deref() == Some(OsStr::new("channel")) {
        tiller_channel::cli(
            &env::current_dir()?.canonicalize()?,
            &env::args().skip(2).collect::<Vec<_>>(),
        )?;
        return Ok(());
    }
    if argument.as_deref() == Some(OsStr::new("--local-service")) {
        return Runtime::new()?.block_on(tiller_desktop::service::serve(&runtime_path()?));
    }
    if argument.as_deref() == Some(OsStr::new("pi")) {
        return managed_pi();
    }
    if let Some((name, value)) =
        tiller_desktop::webkit_render_env(env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER"))
    {
        // SAFETY: set before GTK and WebKit start, while this process has one thread.
        unsafe { env::set_var(name, value) };
    }
    gtk::init()?;
    let result = show_window();
    if let Err(error) = &result {
        let dialog = gtk::MessageDialog::new(
            gtk::Window::NONE,
            gtk::DialogFlags::MODAL,
            gtk::MessageType::Error,
            gtk::ButtonsType::Close,
            "Tiller could not start",
        );
        dialog.format_secondary_text(Some(&error.to_string()));
        dialog.run();
        dialog.close();
    }
    result
}

fn show_window() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = std::rc::Rc::new(Runtime::new()?);
    let state_dir = runtime_path()?;
    gtk::glib::set_application_name("Tiller");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    let icon = include_bytes!("../../../packaging/tiller.png");
    if let Ok(icon) = gtk::gdk_pixbuf::Pixbuf::from_read(std::io::Cursor::new(icon)) {
        window.set_icon(Some(&icon));
    }
    window.set_title("Tiller");
    window.set_default_size(1360, 860);
    window.set_position(gtk::WindowPosition::Center);
    window.connect_destroy(|_| gtk::main_quit());
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    // The window opens at once and says so while the local service starts; a fresh profile can take a minute.
    let starting = gtk::Label::new(Some("Starting Tiller…"));
    starting.set_vexpand(true);
    container.add(&starting);
    window.show_all();

    let (sender, attached) = std::sync::mpsc::channel();
    let profile = state_dir.clone();
    runtime.spawn(async move {
        let _ = sender.send(tiller_desktop::service::attach(&profile).await);
    });
    // The web context must outlive the view built from it; both live until the main loop ends.
    let shown: std::rc::Rc<std::cell::RefCell<Option<(WebView, WebContext)>>> = Default::default();
    let failure: std::rc::Rc<std::cell::RefCell<Option<Box<dyn std::error::Error>>>> =
        Default::default();
    {
        let (shown, failure, runtime, window) = (
            shown.clone(),
            failure.clone(),
            runtime.clone(),
            window.clone(),
        );
        gtk::glib::timeout_add_local(std::time::Duration::from_millis(100), move || {
            let result = match attached.try_recv() {
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    return gtk::glib::ControlFlow::Continue;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    Err(io::Error::other("The Tiller service stopped while starting.").into())
                }
                Ok(Err(e)) => Err(e.into()),
                Ok(Ok(router)) => {
                    let mut context = WebContext::new(Some(state_dir.join("webview")));
                    webview(&mut context, &runtime, router)
                        .build_gtk(&container)
                        .map(|view| (view, context))
                        .map_err(Into::into)
                }
            };
            match result {
                Ok(view) => {
                    container.remove(&starting);
                    *shown.borrow_mut() = Some(view);
                    container.show_all();
                }
                Err(error) => {
                    *failure.borrow_mut() = Some(error);
                    window.close();
                }
            }
            gtk::glib::ControlFlow::Break
        });
    }

    gtk::main();
    drop(shown.borrow_mut().take());
    match failure.borrow_mut().take() {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

fn managed_pi() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::process::ExitStatusExt;
    let profile = runtime_path()?;
    #[cfg(windows)]
    let _profile_guards =
        tiller_native_sessions::windows_private_dir::ensure_tree(&std::path::absolute(&profile)?)?;
    #[cfg(not(windows))]
    std::fs::create_dir_all(&profile)?;
    let profile = profile.canonicalize()?;
    let cwd = env::current_dir()?.canonicalize()?;
    let registry = tiller_native_sessions::Registry::at(&profile);
    let args: Vec<String> = env::args().skip(2).collect();
    if args.first().map(String::as_str) == Some("list") {
        for session in registry.list(&cwd)? {
            println!(
                "{}  {}",
                session.id,
                if registry.owner(&session.id)?.is_some() {
                    "in use"
                } else {
                    "available"
                }
            );
        }
        return Ok(());
    }
    let mut resume = None;
    let mut provider = "GPT";
    let mut edits = false;
    let mut takeover = false;
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--session" => resume = Some(iter.next().ok_or("Expected a Pi session ID")?),
            "--provider" => provider = iter.next().ok_or("Choose GPT or Claude")?,
            "--allow-edits" => edits = true,
            "--take-over" => takeover = true,
            _ => return Err(
                "Usage: tiller pi [list | --session ID] [--provider GPT|Claude] [--allow-edits] [--take-over]"
                    .into(),
            ),
        }
    }
    let session = match resume {
        Some(id) => registry.get(id)?,
        None => registry.create(&cwd)?,
    };
    if session.cwd != cwd {
        return Err("Open the project directory before resuming this session.".into());
    }
    if let Some(owner) = registry.owner(&session.id)? {
        if takeover {
            let epoch = owner["epoch"]
                .as_str()
                .ok_or("The other writer is starting. Try again shortly.")?;
            registry.request_release(&session.id, epoch, "terminal")?;
            eprintln!(
                "Waiting for the current Pi turn to settle before taking ownership. Ctrl-C cancels waiting."
            );
            while let Some(current) = registry.owner(&session.id)? {
                if current["epoch"] != epoch {
                    return Err("Another client took ownership.".into());
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
        } else {
            eprintln!(
                "Read-only · another client owns this session. Ctrl-C exits. Use --take-over to request ownership."
            );
            let mut seen = std::collections::HashSet::new();
            loop {
                for entry in registry.entries(&session.id)? {
                    let Some(key) = entry["id"].as_str() else {
                        continue;
                    };
                    if !seen.insert(key.to_owned()) {
                        continue;
                    }
                    let message = &entry["message"];
                    let role = message["role"].as_str().unwrap_or("Event");
                    let content = if entry["type"] == "custom_message" {
                        &entry["content"]
                    } else {
                        &message["content"]
                    };
                    if let Some(text) = content.as_str() {
                        println!("{role}: {text}");
                    }
                    if let Some(blocks) = content.as_array() {
                        for block in blocks {
                            if let Some(text) = block["text"].as_str() {
                                println!("{role}: {text}");
                            }
                        }
                    }
                }
                if registry.owner(&session.id)?.is_none() {
                    eprintln!("The writer has released this session.");
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(750));
            }
        }
    }
    let runtime = Runtime::new()?;
    let router = runtime.block_on(tiller_desktop::service::attach(&profile))?;
    use tower::ServiceExt;
    let registration = axum::http::Request::post("/api/projects")
        .header("origin", tiller_desktop::ORIGIN)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({"path":cwd}).to_string(),
        ))?;
    let response = runtime.block_on(router.clone().oneshot(registration))?;
    if !response.status().is_success() {
        return Err("Could not open this project in the Tiller service".into());
    }
    let project: serde_json::Value = serde_json::from_slice(
        &runtime.block_on(axum::body::to_bytes(response.into_body(), 4096))?,
    )?;
    let project = project["id"].as_str().ok_or("Missing project identity")?;
    let attach = axum::http::Request::post("/api/chats")
        .header("origin", tiller_desktop::ORIGIN)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({"project_id":project,"native_session":session.id,"model":provider})
                .to_string(),
        ))?;
    if !runtime
        .block_on(router.oneshot(attach))?
        .status()
        .is_success()
    {
        return Err("Could not register this Pi session".into());
    }
    let store = tiller_connectors::Store::attach(profile.join("connectors"))?;
    let grants = store.load()?.session_config(project);
    let connector = if grants.is_empty() {
        None
    } else {
        Some(store.session(&grants, project, &session.id, "chat")?)
    };
    let pi = install_pi(&profile)?;
    let engine = tiller_providers::Engine::new(
        profile,
        tiller_server::claude_executable(),
        pi.claude_bridge.clone(),
    )?
    .with_pi(pi);
    let mcp = connector.as_ref().map(|dir| tiller_providers::McpSession {
        home: store.root(),
        operation: dir.path(),
        // Only the running app hands over saved keys. With no handoff, mcp-discovery.mjs leaves out just the servers that
        // need one, and mcp-session.mjs names them in the terminal when the session starts.
        key_socket: None,
        key_nonce: None,
        pi_root: Some(cwd.as_path()),
        pi_trusted: engine.project_trust(&cwd) == tiller_providers::ProjectTrust::Allow,
    });
    let command = runtime.block_on(engine.terminal_session_resolved(
        &cwd,
        &session.id,
        provider,
        edits,
        mcp,
    ))?;
    drop(runtime);
    eprintln!("Tiller Pi session {}", session.id);
    let status = command.into_std().status()?;
    drop(connector);
    if !status.success() {
        std::process::exit(status.code().unwrap_or(128 + status.signal().unwrap_or(1)))
    }
    Ok(())
}

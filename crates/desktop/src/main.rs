#[cfg(all(feature = "legacy-shell", target_os = "linux"))]
#[path = "linux_window.rs"]
mod desktop_window;
#[cfg(all(
    feature = "legacy-shell",
    any(target_os = "windows", target_os = "macos")
))]
#[path = "portable_window.rs"]
mod desktop_window;
mod runtime_paths;
#[cfg(feature = "tauri-proof")]
mod tauri_proof;
use std::{
    env,
    ffi::OsStr,
    io::{self, Write},
    path::PathBuf,
};
use tiller_desktop::{PI_ARCHIVE, install_pi};

use tokio::runtime::Runtime;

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
    #[cfg(target_os = "linux")]
    if argument.as_deref() == Some(OsStr::new("--internal-vince-path")) {
        if env::args_os().nth(2).is_some() {
            return Err("Invalid managed Vince request".into());
        }
        println!(
            "{}",
            tiller_desktop::managed_vince_path(&runtime_path()?)?.display()
        );
        return Ok(());
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    if argument.as_deref() == Some(OsStr::new("--internal-file-watch")) {
        let args = env::args_os().skip(2).collect::<Vec<_>>();
        std::process::exit(tiller_server::run_internal_file_watch(&args)?);
    }
    #[cfg(windows)]
    if argument.as_deref() == Some(OsStr::new("--internal-verify-native-server")) {
        use std::{ffi::c_void, os::windows::io::BorrowedHandle};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetStdHandle(which: u32) -> *mut c_void;
        }
        if env::args_os().nth(2).is_some() {
            return Err("Invalid native pipe verification request".into());
        }
        const STD_INPUT_HANDLE: u32 = -10i32 as u32;
        // SAFETY: GetStdHandle returns this process's borrowed standard input handle.
        let raw = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
        if raw.is_null() || raw as isize == -1 {
            return Err("Native pipe handle is unavailable".into());
        }
        // SAFETY: the handle remains live while the verifier inspects its server.
        let handle = unsafe { BorrowedHandle::borrow_raw(raw) };
        let _server = tiller_native_sessions::windows_pipe::authenticate_server_handle(handle)?
            .ok_or("Native pipe server is not Tiller")?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    if argument.as_deref() == Some(OsStr::new("--internal-native-writer-lock")) {
        if env::args_os().nth(2).is_some() {
            return Err("Invalid native writer lock request".into());
        }
        tiller_native_sessions::writer_lock_macos::lock_inherited()?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    if argument.as_deref() == Some(OsStr::new("--internal-background-supervisor")) {
        let args = env::args_os().skip(2).collect::<Vec<_>>();
        std::process::exit(tiller_background_tasks::run_linux_supervisor(&args)?);
    }
    if argument.as_deref() == Some(OsStr::new("--internal-process-identity")) {
        let mut args = env::args_os().skip(2);
        let pid = args
            .next()
            .and_then(|value| value.to_str().and_then(|value| value.parse::<u32>().ok()))
            .filter(|pid| *pid > 0)
            .ok_or("Invalid process identity request")?;
        if args.next().is_some() {
            return Err("Invalid process identity request".into());
        }
        println!("{}", tiller_native_sessions::process_identity::start(pid)?);
        return Ok(());
    }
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
    if argument.as_deref() == Some(OsStr::new("--build-id")) {
        println!("{}", option_env!("TILLER_BUILD_ID").unwrap_or(""));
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
    #[cfg(feature = "tauri-proof")]
    if argument.as_deref() == Some(OsStr::new("--tauri-proof")) {
        return tauri_proof::run(false, false);
    }
    #[cfg(feature = "tauri-proof")]
    if argument.as_deref() == Some(OsStr::new("--tauri-persistent-proof")) {
        return tauri_proof::run(true, false);
    }
    #[cfg(all(
        feature = "tauri-proof",
        any(target_os = "linux", target_os = "windows", target_os = "macos")
    ))]
    if argument.as_deref() == Some(OsStr::new("--tauri")) {
        return tauri_proof::run(true, true);
    }
    if argument.as_deref() == Some(OsStr::new("pi")) {
        return managed_pi();
    }
    #[cfg(all(
        feature = "tauri-desktop",
        any(target_os = "linux", target_os = "windows", target_os = "macos")
    ))]
    if argument.is_none() {
        return tauri_proof::run(true, true);
    }
    #[cfg(all(
        feature = "tauri-desktop",
        feature = "legacy-shell",
        any(target_os = "linux", target_os = "windows", target_os = "macos")
    ))]
    if argument.as_deref() == Some(OsStr::new("--legacy-desktop")) {
        return desktop_window::run();
    }
    #[cfg(feature = "legacy-shell")]
    {
        desktop_window::run()
    }
    #[cfg(not(feature = "legacy-shell"))]
    {
        Err("This build has no legacy desktop. Start Tiller without arguments.".into())
    }
}

fn managed_pi() -> Result<(), Box<dyn std::error::Error>> {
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
        std::process::exit(process_exit_code(status))
    }
    Ok(())
}

fn process_exit_code(status: std::process::ExitStatus) -> i32 {
    if let Some(code) = status.code() {
        return code;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        128 + status.signal().unwrap_or(1)
    }
    #[cfg(not(unix))]
    {
        1
    }
}

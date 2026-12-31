//! Tauri desktop window and private service transport.
//! The optional proof modes use a separate marked disposable profile.
use std::{
    env, fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tokio::runtime::Runtime;

struct ProofService(Option<Child>);

struct StartupDone(Arc<AtomicBool>);
impl Drop for StartupDone {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

const PROOF_MARKER: &[u8] = b"Tiller disposable Tauri proof v1\n";

fn initial_window_size(work_area: Option<(u32, u32, f64)>) -> (f64, f64) {
    const DEFAULT: (f64, f64) = (1360.0, 860.0);
    let Some((width, height, scale)) = work_area else {
        return DEFAULT;
    };
    if width == 0 || height == 0 || !scale.is_finite() || scale <= 0.0 {
        return DEFAULT;
    }
    // Tauri accepts logical dimensions; the monitor reports physical pixels.
    // Leave space for the window manager's borders and title bar.
    (
        DEFAULT.0.min((f64::from(width) / scale - 32.0).max(1.0)),
        DEFAULT.1.min((f64::from(height) / scale - 64.0).max(1.0)),
    )
}

fn lock_proof_profile(profile: &Path) -> io::Result<fs::File> {
    let marker = profile.join(".tiller-tauri-proof");
    if !marker.exists() && fs::read_dir(profile)?.next().is_some() {
        return Err(io::Error::other(
            "The Tauri proof requires an empty folder or its own marked profile",
        ));
    }
    let mut file = match fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&marker)
    {
        Ok(mut file) => {
            if fs::read_dir(profile)?.count() != 1 {
                // A newly created marker must not turn an existing profile into a proof profile.
                return Err(io::Error::other(
                    "The Tauri proof requires an empty folder or its own marked profile",
                ));
            }
            file.write_all(PROOF_MARKER)?;
            file.sync_all()?;
            file
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if !fs::symlink_metadata(&marker)?.file_type().is_file() {
                return Err(io::Error::other("Invalid Tauri proof marker"));
            }
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&marker)?
        }
        Err(error) => return Err(error),
    };
    file.try_lock()
        .map_err(|_| io::Error::other("This Tauri proof profile is already in use"))?;
    let mut contents = Vec::new();
    file.seek(SeekFrom::Start(0))?;
    (&mut file)
        .take((PROOF_MARKER.len() + 1) as u64)
        .read_to_end(&mut contents)?;
    if contents != PROOF_MARKER {
        return Err(io::Error::other("Invalid Tauri proof marker"));
    }
    Ok(file)
}

impl ProofService {
    fn stop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ProofService {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(target_os = "linux")]
fn start_service(profile: &Path, closed: &AtomicBool) -> io::Result<ProofService> {
    use std::os::unix::process::CommandExt;
    let mut command = Command::new(env::current_exe()?);
    command
        .arg("--local-service")
        .env("WORKBENCH_RUNTIME", profile)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let parent = std::process::id() as libc::pid_t;
    // SAFETY: only async-signal-safe system calls run in the forked child.
    // The worker that spawns this child remains alive until the window closes.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() != parent {
                return Err(io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let output = Arc::new(Mutex::new(Vec::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let output = output.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 1024];
            while let Ok(count) = stderr.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                if let Ok(mut saved) = output.lock() {
                    saved.extend_from_slice(&buffer[..count]);
                    if saved.len() > 4096 {
                        let excess = saved.len() - 4096;
                        saved.drain(..excess);
                    }
                }
            }
        });
    }
    let mut service = ProofService(Some(child));
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if closed.load(Ordering::Acquire) {
            return Err(io::Error::other(
                "The Tauri proof was closed during startup",
            ));
        }
        if std::os::unix::net::UnixStream::connect(profile.join("desktop-v1.sock")).is_ok() {
            return Ok(service);
        }
        if let Some(status) = service
            .0
            .as_mut()
            .expect("proof service is owned")
            .try_wait()?
        {
            service.0.take();
            // Give the pipe reader a short chance to collect the final error.
            std::thread::sleep(Duration::from_millis(50));
            let detail = output
                .lock()
                .map(|value| String::from_utf8_lossy(&value).into_owned())
                .unwrap_or_default();
            return Err(io::Error::other(startup_error_message(
                &detail,
                &status.to_string(),
            )));
        }
        if Instant::now() >= deadline {
            return Err(io::Error::other("The proof service did not start"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn startup_error_message(output: &str, status: &str) -> String {
    let lower = output.to_ascii_lowercase();
    let explanation = if lower.contains("is a directory") {
        "A workspace file path is a directory. Check the workspace folder."
    } else if lower.contains("permission denied") {
        "Tiller cannot access its workspace folder. Check its permissions."
    } else if lower.contains("no space left") {
        "There is not enough free storage to open the workspace."
    } else if lower.contains("workspace is already open") || lower.contains("would block") {
        "This workspace is already open in another Tiller process."
    } else {
        "The local service stopped during startup. Check the workspace and try again."
    };
    format!("{explanation} ({status})")
}

fn attach_error_message(error: &io::Error) -> String {
    if error.to_string()
        == "A different Tiller build owns this profile. Close its service before switching builds."
    {
        "Another Tiller version is using this workspace. Finish its work, close its windows and background service, then open this version again.".into()
    } else {
        error.to_string()
    }
}

#[cfg(not(target_os = "linux"))]
fn start_service(_profile: &Path, _closed: &AtomicBool) -> io::Result<ProofService> {
    Err(io::Error::other(
        "The Tauri proof currently supports Linux only",
    ))
}

pub(super) fn run(
    persistent_service: bool,
    normal_profile: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "linux")]
    if let Some((name, value)) =
        tiller_desktop::webkit_render_env(env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER"))
    {
        // SAFETY: this runs before creating the runtime, GTK, or any worker threads.
        unsafe { env::set_var(name, value) };
    }
    #[cfg(windows)]
    let _profile_guards = if normal_profile {
        Some(tiller_native_sessions::windows_private_dir::ensure_tree(
            &std::path::absolute(super::runtime_path()?)?,
        )?)
    } else {
        None
    };
    let (profile, _proof_lock) = if normal_profile {
        let path = super::runtime_path()?;
        fs::create_dir_all(&path)?;
        (path.canonicalize()?, None)
    } else {
        let requested = env::var_os("TILLER_TAURI_PROOF_PROFILE")
        .map(PathBuf::from)
        .ok_or("Set TILLER_TAURI_PROOF_PROFILE to a disposable folder under the system temporary directory")?;
        let temp = env::temp_dir().canonicalize()?;
        // Require an existing directory so that validating it cannot create data
        // outside the disposable area through an unexpected path or link.
        let profile = requested.canonicalize()?;
        if profile == temp || !profile.starts_with(&temp) || !fs::metadata(&profile)?.is_dir() {
            return Err("The Tauri proof requires an existing disposable profile under the system temporary directory".into());
        }
        let lock = lock_proof_profile(&profile)?;
        (profile, Some(lock))
    };
    let service: Arc<Mutex<Option<ProofService>>> = Arc::new(Mutex::new(None));
    let closed = Arc::new(AtomicBool::new(false));
    let startup_done = Arc::new(AtomicBool::new(false));
    let close_service = service.clone();
    let close_flag = closed.clone();
    let close_done = startup_done.clone();
    let runtime = Arc::new(Runtime::new()?);
    let startup: Arc<Mutex<Result<Option<axum::Router>, String>>> = Arc::new(Mutex::new(Ok(None)));
    let (worker_service, worker_closed, worker_runtime, worker_state, worker_profile) = (
        service.clone(),
        closed.clone(),
        runtime.clone(),
        startup.clone(),
        profile.clone(),
    );
    let worker_done = startup_done.clone();
    let worker_slot: Arc<Mutex<Option<std::thread::JoinHandle<()>>>> = Arc::new(Mutex::new(None));
    let setup_worker_slot = worker_slot.clone();
    let handle = runtime.handle().clone();

    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(move |window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if close_flag.swap(true, Ordering::AcqRel) { return; }
                // Do not keep a visible window open while a slow service attach finishes.
                // The shared service may already be serving another window, so leave it alone.
                let _ = window.hide();
                if let Ok(mut service) = close_service.lock() {
                    if let Some(mut child) = service.take() { child.stop(); }
                }
                let done = close_done.clone();
                let window = window.clone();
                std::thread::spawn(move || {
                    while !done.load(Ordering::Acquire) { std::thread::sleep(Duration::from_millis(20)); }
                    let _ = window.destroy();
                });
            }
        })
        .register_asynchronous_uri_scheme_protocol("tiller", move |context, request, responder| {
            if matches!(request.uri().path(), "/__tiller_starting" | "/__tiller_startup_status") {
                if !tiller_desktop::trusted_app_get(&request) {
                    responder.respond(axum::http::Response::builder().status(axum::http::StatusCode::FORBIDDEN).body(Vec::new()).expect("static response"));
                    return;
                }
                if request.uri().path() == "/__tiller_starting" {
                    responder.respond(axum::http::Response::builder().header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
                        .header(axum::http::header::CACHE_CONTROL, "no-store")
                        .body(STARTING_PAGE.as_bytes().to_vec()).expect("static response"));
                } else {
                    let value = match startup.lock() {
                        Ok(state) => match &*state { Ok(Some(_)) => serde_json::json!({"state":"ready"}), Ok(None) => serde_json::json!({"state":"starting"}), Err(error) => serde_json::json!({"state":"error","message":error}) },
                        Err(_) => serde_json::json!({"state":"error","message":"Startup state is unavailable."}),
                    };
                    responder.respond(json_reply(axum::http::StatusCode::OK, value.to_string().as_bytes()));
                }
                return;
            }
            let routes = match startup.lock() {
                Ok(state) => match &*state { Ok(Some(routes)) => routes.clone(), _ => {
                    responder.respond(axum::http::Response::builder().status(axum::http::StatusCode::SERVICE_UNAVAILABLE).body(Vec::new()).expect("static response")); return;
                }},
                Err(_) => { responder.respond(axum::http::Response::builder().status(axum::http::StatusCode::SERVICE_UNAVAILABLE).body(Vec::new()).expect("static response")); return; }
            };
            if matches!(request.uri().path(), "/api/desktop/announce-connector-approval" | "/api/desktop/announce-chat-archive") {
                // GTK accessibility objects must be accessed on the UI thread.
                let responder = Arc::new(Mutex::new(Some(responder)));
                let ui_responder = responder.clone();
                if context.app_handle().run_on_main_thread(move || {
                    let reply = tiller_desktop::desktop_announcement(&request).expect("matched announcement route");
                    if let Ok(mut responder) = ui_responder.lock() {
                        if let Some(responder) = responder.take() { responder.respond(reply); }
                    }
                }).is_err() {
                    if let Ok(mut responder) = responder.lock() {
                        if let Some(responder) = responder.take() {
                            responder.respond(axum::http::Response::builder().status(axum::http::StatusCode::SERVICE_UNAVAILABLE).body(Vec::new()).expect("static response"));
                        }
                    }
                }
                return;
            }
            if request.uri().path() == "/api/desktop/open-terminal" {
                if !tiller_desktop::trusted_terminal_request(&request) {
                    responder.respond(axum::http::Response::builder()
                        .status(axum::http::StatusCode::FORBIDDEN)
                        .body(Vec::new()).expect("static response"));
                    return;
                }
                let routes = routes.clone();
                handle.spawn(async move {
                    let reply = tiller_desktop::dispatch(request, routes).await;
                    let reply = tokio::task::spawn_blocking(move || tiller_desktop::launch_terminal(reply))
                        .await.unwrap_or_else(|_| axum::http::Response::builder()
                            .status(axum::http::StatusCode::SERVICE_UNAVAILABLE)
                            .body(Vec::new()).expect("static response"));
                    responder.respond(reply);
                });
                return;
            }
            if request.uri().path() == "/api/desktop/import-workspace" {
                if !tiller_desktop::trusted_workspace_import(&request) {
                    responder.respond(axum::http::Response::builder()
                        .status(axum::http::StatusCode::FORBIDDEN)
                        .body(Vec::new()).expect("static response"));
                    return;
                }
                let routes = routes.clone();
                let preview_handle = handle.clone();
                let mut dialog = context.app_handle().dialog().file().set_title("Open workspace backup");
                if let Some(parent) = context.app_handle().get_webview_window(context.webview_label()) {
                    dialog = dialog.set_parent(&parent);
                }
                dialog.pick_file(move |selection| {
                        let Some(selection) = selection else {
                            responder.respond(json_reply(axum::http::StatusCode::OK, br#"{"cancelled":true}"#));
                            return;
                        };
                        let Ok(path) = selection.into_path() else {
                            responder.respond(json_reply(axum::http::StatusCode::BAD_REQUEST, br#"{"error":"Could not use the selected path."}"#));
                            return;
                        };
                        preview_handle.spawn(async move {
                            responder.respond(tiller_desktop::preview_workspace_backup(path, routes).await);
                        });
                    });
                return;
            }
            if let Some(prepared) = tiller_desktop::prepare_desktop_export(&request) {
                let prepared = match prepared {
                    Ok(prepared) => prepared,
                    Err(reply) => { responder.respond(reply); return; }
                };
                let routes = routes.clone();
                let app = context.app_handle().clone();
                let parent = app.get_webview_window(context.webview_label());
                let save_handle = handle.clone();
                handle.spawn(async move {
                    let backup = tiller_desktop::dispatch(prepared.request, routes).await;
                    if !backup.status().is_success() {
                        responder.respond(backup);
                        return;
                    }
                    let content = backup.into_body();
                    let mut dialog = app.dialog().file().set_title(prepared.title)
                        .set_file_name(&prepared.filename);
                    if let Some(parent) = parent.as_ref() {
                        dialog = dialog.set_parent(parent);
                    }
                    dialog.save_file(move |selection| {
                            let Some(selection) = selection else {
                                responder.respond(json_reply(axum::http::StatusCode::OK, br#"{"saved":false}"#));
                                return;
                            };
                            let Ok(path) = selection.into_path() else {
                                responder.respond(json_reply(axum::http::StatusCode::BAD_REQUEST, br#"{"error":"Could not use the selected path."}"#));
                                return;
                            };
                            let writer = save_handle.spawn_blocking(move || tiller_desktop::write_evidence(&path, &content));
                            save_handle.spawn(async move {
                                let (status, body): (_, &[u8]) = match writer.await {
                                    Ok(Ok(())) => (axum::http::StatusCode::OK, br#"{"saved":true}"#),
                                    Ok(Err(error)) if error.kind() == io::ErrorKind::AlreadyExists => (axum::http::StatusCode::CONFLICT, br#"{"error":"Choose a new filename. The existing file was preserved."}"#),
                                    _ => (axum::http::StatusCode::INTERNAL_SERVER_ERROR, br#"{"error":"Could not save the file."}"#),
                                };
                                responder.respond(json_reply(status, body));
                            });
                        });
                });
                return;
            }
            if request.uri().path() == "/api/desktop/open-sign-in" {
                responder.respond(tiller_desktop::desktop_sign_in(&request));
                return;
            }
            if request.uri().path() == "/api/desktop/shell" {
                if !tiller_desktop::trusted_shell_request(&request) {
                    responder.respond(
                        axum::http::Response::builder()
                            .status(axum::http::StatusCode::FORBIDDEN)
                            .body(Vec::new())
                            .expect("static response"),
                    );
                    return;
                }
                let routes = routes.clone();
                handle.spawn(async move {
                    responder.respond(tiller_desktop::dispatch(request, routes).await);
                });
                return;
            }
            if request.uri().path() == "/api/desktop/pick-folder" {
                if !tiller_desktop::trusted_folder_request(&request) {
                    responder.respond(
                        axum::http::Response::builder()
                            .status(axum::http::StatusCode::FORBIDDEN)
                            .body(Vec::new())
                            .expect("static response"),
                    );
                    return;
                }
                let mut dialog = context.app_handle().dialog().file().set_title("Choose a project folder");
                if let Some(parent) = context.app_handle().get_webview_window(context.webview_label()) {
                    dialog = dialog.set_parent(&parent);
                }
                dialog.pick_folder(move |path| {
                        responder.respond(folder_selection_response(
                            path.map(|path| path.into_path().map_err(|_| ())),
                        ));
                    });
                return;
            }
            // The production webview applies additional checks and native
            // handling to these routes. Do not bypass them in the prototype.
            if request.uri().path().starts_with("/api/desktop/") {
                responder.respond(
                    axum::http::Response::builder()
                        .status(axum::http::StatusCode::NOT_IMPLEMENTED)
                        .body(b"Desktop actions are unavailable in the Tauri proof".to_vec())
                        .expect("static response"),
                );
                return;
            }
            let routes = routes.clone();
            handle.spawn(async move {
                responder.respond(tiller_desktop::dispatch(request, routes).await);
            });
        })
        .setup(move |app| {
            let origin = if cfg!(windows) {
                "tiller://localhost/__tiller_starting"
            } else {
                "tiller://app/__tiller_starting"
            };
            let size = initial_window_size(app.primary_monitor().ok().flatten().map(|monitor| {
                let area = monitor.work_area();
                (area.size.width, area.size.height, monitor.scale_factor())
            }));
            let builder = WebviewWindowBuilder::new(app, "proof", WebviewUrl::CustomProtocol(origin.parse()?))
                .title(if normal_profile { "Tiller" } else { "Tiller — Tauri proof" })
                .inner_size(size.0, size.1)
                .data_directory(profile.join("webview"));
            #[cfg(windows)]
            let builder = builder.initialization_script("Object.defineProperty(window, '__TILLER_NATIVE__', { value: true });");
            builder.on_navigation(|url| tiller_desktop::trusted_navigation_url(url.as_str()))
                .on_new_window(|url, _features| {
                    tiller_desktop::open_external_web_url(url.as_str());
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            let worker = std::thread::spawn(move || {
        let _finished = StartupDone(worker_done.clone());
        let result = (|| -> Result<axum::Router, String> {
            if !persistent_service {
                let child =
                    start_service(&worker_profile, &worker_closed).map_err(|e| e.to_string())?;
                {
                    let mut slot = worker_service
                        .lock()
                        .map_err(|_| "Service state is unavailable".to_owned())?;
                    if worker_closed.load(Ordering::Acquire) {
                        return Err("The window closed during startup".into());
                    }
                    *slot = Some(child);
                }
            }
            worker_runtime
                .block_on(tiller_desktop::service::attach(&worker_profile))
                .map_err(|e| attach_error_message(&e))
        })();
        let running = result.is_ok();
        if let Ok(mut state) = worker_state.lock() { *state = result.map(Some); }
        if running {
            worker_done.store(true, Ordering::Release);
            while !worker_closed.load(Ordering::Acquire) { std::thread::sleep(Duration::from_millis(50)); }
        } else if let Ok(mut slot) = worker_service.lock() {
            if let Some(mut child) = slot.take() { child.stop(); }
        }
    });
            *setup_worker_slot.lock().map_err(|_| io::Error::other("Startup worker state is unavailable"))? = Some(worker);
            Ok(())
        })
        .run(tauri::generate_context!("tauri-proof/tauri.conf.json"))
        .map_err(io::Error::other);
    closed.store(true, Ordering::Release);
    if let Ok(mut service) = service.lock() {
        if let Some(mut child) = service.take() {
            child.stop();
        }
    }
    if let Ok(mut slot) = worker_slot.lock() {
        if let Some(worker) = slot.take() {
            let _ = worker.join();
        }
    }
    drop(runtime);
    result?;
    Ok(())
}

const STARTING_PAGE: &str = r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Starting Tiller</title><style>body{margin:0;background:#f8f7f4;color:#2e3533;font:15px system-ui;display:grid;place-items:center;min-height:100vh}main{max-width:30rem;padding:2rem}h1{font-size:20px}p{line-height:1.5;color:#48564d}#error{white-space:pre-wrap}</style><main><h1>Tiller</h1><p id="status" role="status">Starting Tiller…</p><p id="error" role="alert"></p></main><script>async function check(){try{const r=await fetch('/__tiller_startup_status',{cache:'no-store'});if(!r.ok)throw Error('Could not read startup status.');const s=await r.json();if(s.state==='ready'){location.replace('/');return}if(s.state==='error'){document.querySelector('#status').textContent='Tiller could not start.';document.querySelector('#error').textContent=s.message;return}}catch(e){document.querySelector('#status').textContent='Waiting for Tiller…'}setTimeout(check,300)}check()</script></html>"#;

fn folder_selection_response(
    selection: Option<Result<std::path::PathBuf, ()>>,
) -> axum::http::Response<Vec<u8>> {
    let path = match selection {
        None => None,
        Some(Ok(path)) => match path.into_os_string().into_string() {
            Ok(path) => Some(path),
            Err(_) => return json_reply(
                axum::http::StatusCode::BAD_REQUEST,
                br#"{"error":"Tiller cannot use this folder name. Choose a folder with a supported name."}"#,
            ),
        },
        Some(Err(())) => return json_reply(
            axum::http::StatusCode::BAD_REQUEST,
            br#"{"error":"Tiller could not use the selected folder. Choose a local folder and try again."}"#,
        ),
    };
    json_reply(
        axum::http::StatusCode::OK,
        serde_json::json!({"path": path}).to_string().as_bytes(),
    )
}

fn json_reply(status: axum::http::StatusCode, body: &[u8]) -> axum::http::Response<Vec<u8>> {
    axum::http::Response::builder()
        .status(status)
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(body.to_vec())
        .expect("static response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_size_fits_the_work_area_and_respects_display_scale() {
        assert_eq!(initial_window_size(None), (1360.0, 860.0));
        assert_eq!(initial_window_size(Some((1920, 1080, 1.0))), (1360.0, 860.0));
        assert_eq!(initial_window_size(Some((1024, 768, 1.0))), (992.0, 704.0));
        assert_eq!(initial_window_size(Some((2560, 1600, 2.0))), (1248.0, 736.0));
        assert_eq!(initial_window_size(Some((0, 0, 1.0))), (1360.0, 860.0));
    }

    #[test]
    fn folder_picker_distinguishes_cancellation_from_invalid_selection() {
        let cancelled = folder_selection_response(None);
        assert_eq!(cancelled.status(), axum::http::StatusCode::OK);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(cancelled.body()).unwrap()["path"],
            serde_json::Value::Null
        );
        let chosen = folder_selection_response(Some(Ok(std::path::PathBuf::from("project"))));
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(chosen.body()).unwrap()["path"],
            "project"
        );
        assert_eq!(
            folder_selection_response(Some(Err(()))).status(),
            axum::http::StatusCode::BAD_REQUEST
        );
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStringExt;
            let invalid = std::ffi::OsString::from_vec(vec![0xff]);
            assert_eq!(
                folder_selection_response(Some(Ok(invalid.into()))).status(),
                axum::http::StatusCode::BAD_REQUEST
            );
        }
    }

    #[test]
    fn startup_errors_explain_common_failures_without_exposing_logs() {
        let message = startup_error_message("Error: Is a directory; private detail", "exit 1");
        assert!(message.contains("file path is a directory"));
        assert!(!message.contains("private detail"));
        assert!(startup_error_message("Permission denied", "exit 1").contains("permissions"));
        assert!(startup_error_message("No space left on device", "exit 1").contains("storage"));
        assert!(
            startup_error_message("unknown private detail", "exit 1")
                .contains("local service stopped")
        );
    }

    #[test]
    fn conflicting_service_error_gives_a_concrete_recovery_step() {
        let error = io::Error::other(
            "A different Tiller build owns this profile. Close its service before switching builds.",
        );
        let message = attach_error_message(&error);
        assert!(message.contains("Finish its work"));
        assert!(message.contains("background service"));
        assert!(!message.contains("restart your computer"));
    }

    #[test]
    fn proof_profile_reopens_only_its_own_unlocked_directory() {
        let root = tempfile::tempdir().unwrap();
        let proof = root.path().join("proof");
        fs::create_dir(&proof).unwrap();
        let lock = lock_proof_profile(&proof).unwrap();
        fs::write(proof.join("state.json"), b"fixture").unwrap();
        assert!(lock_proof_profile(&proof).is_err());
        drop(lock);
        assert!(lock_proof_profile(&proof).is_ok());

        let other = root.path().join("other");
        fs::create_dir(&other).unwrap();
        fs::write(other.join("state.json"), b"existing").unwrap();
        assert!(lock_proof_profile(&other).is_err());
        assert_eq!(fs::read(other.join("state.json")).unwrap(), b"existing");
    }
}

mod bundle;
pub mod service;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, Response, StatusCode, Uri, header},
};
pub use bundle::{PI_ARCHIVE, install as install_pi};
use gtk::{gio, prelude::*};
use include_dir::{Dir, include_dir};
use std::{
    io::{self, Read, Write},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::runtime::Runtime;
use tower::ServiceExt;
use wry::{NewWindowResponse, RequestAsyncResponder, WebContext, WebViewBuilder};

pub const ORIGIN: &str = "tiller://app";
#[cfg(not(target_os = "windows"))]
const HOME_URL: &str = "tiller://app/";
// WebView2 maps this custom URL to http://tiller.localhost before loading it.
// localhost is reserved for the local machine; do not use a public domain.
#[cfg(target_os = "windows")]
const HOME_URL: &str = "tiller://localhost/";
const PICK_FOLDER: &str = "/api/desktop/pick-folder";
const OPEN_SIGN_IN: &str = "/api/desktop/open-sign-in";
const OPEN_TERMINAL: &str = "/api/desktop/open-terminal";
const ANNOUNCE_CONNECTOR_APPROVAL: &str = "/api/desktop/announce-connector-approval";
const ANNOUNCE_CHAT_ARCHIVE: &str = "/api/desktop/announce-chat-archive";
const SHELL: &str = "/api/desktop/shell";
const EXPORT_RECEIPT: &str = "/api/desktop/export-receipt";
const EXPORT_RUN: &str = "/api/desktop/export-run";
const EXPORT_PI_DIAGNOSTICS: &str = "/api/desktop/export-pi-diagnostics";
const EXPORT_WORKSPACE: &str = "/api/desktop/export-workspace";
const IMPORT_WORKSPACE: &str = "/api/desktop/import-workspace";
static UI: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../web/out");

fn is_app_url_for(uri: &Uri, windows: bool) -> bool {
    let authority = uri.authority().map(|host| host.as_str());
    if windows {
        (uri.scheme_str() == Some("tiller") && authority == Some("localhost"))
            || (uri.scheme_str() == Some("http") && authority == Some("tiller.localhost"))
    } else {
        uri.scheme_str() == Some("tiller") && authority == Some("app")
    }
}

fn is_app_url(uri: &Uri) -> bool {
    is_app_url_for(uri, cfg!(target_os = "windows"))
}

fn is_app_origin_for(origin: &[u8], windows: bool) -> bool {
    if windows {
        origin == b"http://tiller.localhost" || origin == b"tiller://localhost"
    } else {
        origin == ORIGIN.as_bytes()
    }
}

async fn dispatch(request: Request<Vec<u8>>, router: Router) -> Response<Vec<u8>> {
    let (mut parts, body) = request.into_parts();
    if !is_app_url(&parts.uri) {
        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    }
    let path = parts.uri.path();
    if path.starts_with("/api/") {
        let source = parts
            .headers
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok());
        if source.is_some_and(|source| {
            !is_app_origin_for(source.as_bytes(), cfg!(target_os = "windows"))
        }) {
            return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
        }
        parts
            .headers
            .insert(header::ORIGIN, header::HeaderValue::from_static(ORIGIN));
        let reply = router
            .oneshot(Request::from_parts(parts, Body::from(body)))
            .await
            .expect("the router has no outer error");
        let (parts, body) = reply.into_parts();
        return match to_bytes(body, 16 * 1024 * 1024).await {
            Ok(body) => Response::from_parts(parts, body.to_vec()),
            Err(_) => response(StatusCode::INTERNAL_SERVER_ERROR, "text/plain", Vec::new()),
        };
    }
    if !matches!(parts.method, Method::GET | Method::HEAD) {
        return response(StatusCode::METHOD_NOT_ALLOWED, "text/plain", Vec::new());
    }

    if let Some(file) = ui_asset(path) {
        let mime = mime_guess::from_path(file.path()).first_or_octet_stream();
        let bytes = if parts.method == Method::HEAD {
            Vec::new()
        } else {
            file.contents().to_vec()
        };
        return response(StatusCode::OK, mime.essence_str(), bytes);
    }
    response(StatusCode::NOT_FOUND, "text/plain", Vec::new())
}

/// The exported UI file for a path: the app's one page at `/`, and its assets.
fn ui_asset(path: &str) -> Option<&'static include_dir::File<'static>> {
    let asset = if path == "/" {
        "index.html"
    } else {
        path.trim_start_matches('/')
    };
    if asset.split('/').any(|part| part == ".." || part.is_empty()) {
        return None;
    }
    UI.get_file(asset)
}

fn response(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .body(body)
        .expect("response headers are static MIME values")
}

fn trusted_desktop_request(request: &Request<Vec<u8>>, action: &str) -> bool {
    request.method() == Method::POST
        && request
            .headers()
            .get(header::ORIGIN)
            .is_none_or(|value| is_app_origin_for(value.as_bytes(), cfg!(target_os = "windows")))
        && request
            .headers()
            .get("x-tiller-desktop")
            .is_some_and(|value| value == action)
}

fn announce_to_active_window(message: &str) -> Response<Vec<u8>> {
    use gtk::glib::subclass::SignalId;

    let Some(accessible) = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active())
        .and_then(|window| window.accessible())
    else {
        return response(StatusCode::CONFLICT, "text/plain", Vec::new());
    };
    if let Some(notification) = SignalId::lookup("notification", accessible.type_()) {
        // ATK_LIVE_POLITE leaves current speech uninterrupted.
        accessible.emit::<()>(notification, &[&message, &1i32]);
    } else if let Some(announcement) = SignalId::lookup("announcement", accessible.type_()) {
        accessible.emit::<()>(announcement, &[&message]);
    } else {
        return response(StatusCode::NOT_IMPLEMENTED, "text/plain", Vec::new());
    }
    response(StatusCode::NO_CONTENT, "text/plain", Vec::new())
}

fn announce_connector_approval(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if !trusted_desktop_request(request, "announce-connector-approval") {
        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    }
    match request.body().as_slice() {
        b"{}" => announce_to_active_window("A connector action is waiting for approval."),
        br#"{"multiple":true}"# => {
            announce_to_active_window("Multiple connector actions are waiting for approval.")
        }
        _ => response(StatusCode::BAD_REQUEST, "text/plain", Vec::new()),
    }
}

fn announce_chat_archive(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if !trusted_desktop_request(request, "announce-chat-archive") {
        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    }
    match request.body().as_slice() {
        b"archive" => announce_to_active_window("Chat archived."),
        b"restore" => announce_to_active_window("Chat restored."),
        _ => response(StatusCode::BAD_REQUEST, "text/plain", Vec::new()),
    }
}

fn terminal_command(program: &str, argument: Option<&str>, cwd: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(argument) = argument {
        command.arg(argument).arg(cwd);
    }
    command
}

fn launch_terminal(reply: Response<Vec<u8>>) -> Response<Vec<u8>> {
    if !reply.status().is_success() {
        return reply;
    }
    let cwd = serde_json::from_slice::<serde_json::Value>(reply.body())
        .ok()
        .and_then(|data| data["cwd"].as_str().map(std::path::PathBuf::from));
    if let Some(cwd) = cwd {
        for (program, argument) in [
            ("gnome-terminal", Some("--working-directory")),
            ("konsole", Some("--workdir")),
            ("xfce4-terminal", Some("--working-directory")),
            ("x-terminal-emulator", None),
            ("xterm", None),
        ] {
            let Ok(mut child) = terminal_command(program, argument, &cwd).spawn() else {
                continue;
            };
            std::thread::sleep(Duration::from_millis(180));
            match child.try_wait() {
                Ok(Some(status)) if !status.success() => continue,
                Ok(None) => {
                    std::thread::spawn(move || {
                        let _ = child.wait();
                    });
                }
                _ => {}
            }
            return reply;
        }
    }
    response(StatusCode::SERVICE_UNAVAILABLE,"application/json",br#"{"error":"Tiller could not launch a desktop terminal. Check that a terminal emulator is installed."}"#.to_vec())
}

fn open_sign_in(body: &[u8]) -> Response<Vec<u8>> {
    let data = if body.len() <= 8192 {
        serde_json::from_slice::<serde_json::Value>(body).ok()
    } else {
        None
    };
    let link = data.as_ref().and_then(|data| data["url"].as_str());
    if let Some(link) = link.filter(|url| is_sign_in_url(url))
        && gio::AppInfo::launch_default_for_uri(link, gio::AppLaunchContext::NONE).is_ok()
    {
        return response(StatusCode::OK, "application/json", b"{}".to_vec());
    }
    response(
        StatusCode::BAD_REQUEST,
        "application/json",
        br#"{"error":"Could not open the provider sign-in page."}"#.to_vec(),
    )
}

fn is_sign_in_url(link: &str) -> bool {
    link.parse::<Uri>().is_ok_and(|uri| {
        uri.scheme_str() == Some("https")
            && matches!(
                (uri.authority().map(|part| part.as_str()), uri.path()),
                (Some("slack.com"), "/oauth/v2/authorize")
                    | (Some("auth.atlassian.com"), "/authorize")
                    | (Some("accounts.google.com"), "/o/oauth2/v2/auth")
                    | (Some("www.figma.com"), "/oauth")
                    | (Some("bitbucket.org"), "/site/oauth2/authorize")
                    | (Some("linear.app"), "/oauth/authorize")
                    | (Some("github.com"), "/login/oauth/authorize")
            )
    })
}

fn pick_folder(responder: RequestAsyncResponder) {
    let parent = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active());
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some("Choose a project folder"),
        parent.as_ref(),
        gtk::FileChooserAction::SelectFolder,
        &[
            ("Cancel", gtk::ResponseType::Cancel),
            ("Select folder", gtk::ResponseType::Accept),
        ],
    );
    dialog.set_modal(true);
    dialog.set_destroy_with_parent(true);
    dialog.set_create_folders(false);
    let responder = std::cell::RefCell::new(Some(responder));
    dialog.connect_response(move |dialog, choice| {
        let pending = responder.borrow_mut().take();
        if let Some(responder) = pending {
            let path = if choice == gtk::ResponseType::Accept {
                dialog
                    .filename()
                    .and_then(|path| path.into_os_string().into_string().ok())
            } else {
                None
            };
            responder.respond(response(
                StatusCode::OK,
                "application/json",
                serde_json::json!({"path":path}).to_string().into_bytes(),
            ));
            dialog.close();
        }
    });
    dialog.show();
}

fn export_run_request(body: &[u8]) -> Option<String> {
    if body.len() > 1024 {
        return None;
    }
    let input: serde_json::Value = serde_json::from_slice(body).ok()?;
    let id = input["run_id"].as_str()?;
    (!id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte)))
    .then(|| id.to_owned())
}

fn write_evidence(path: &Path, content: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Choose an export folder."))?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(content)?;
    file.as_file().sync_all()?;
    let mut published = file.persist_noclobber(path).map_err(|error| error.error)?;
    use std::io::{Read, Seek};
    published.rewind()?;
    let mut actual = Vec::with_capacity(content.len());
    published
        .take(content.len() as u64 + 1)
        .read_to_end(&mut actual)?;
    if actual != content {
        return Err(io::Error::other("Saved content failed verification."));
    }
    let _ = std::fs::File::open(parent).and_then(|folder| folder.sync_all());
    Ok(())
}

fn save_artifact(
    title: &str,
    filename: &str,
    reply: Response<Vec<u8>>,
    responder: RequestAsyncResponder,
    handle: tokio::runtime::Handle,
) {
    if !reply.status().is_success() {
        responder.respond(reply);
        return;
    }
    let parent = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active());
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(title),
        parent.as_ref(),
        gtk::FileChooserAction::Save,
        &[
            ("Cancel", gtk::ResponseType::Cancel),
            ("Save", gtk::ResponseType::Accept),
        ],
    );
    dialog.set_modal(true);
    dialog.set_destroy_with_parent(true);
    dialog.set_current_name(filename);
    let pending = std::cell::RefCell::new(Some((responder, reply.into_body())));
    dialog.connect_response(move |dialog, choice| {
        let Some((responder, content)) = pending.borrow_mut().take() else {
            return;
        };
        let path = (choice == gtk::ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        dialog.close();
        let Some(path) = path else {
            responder.respond(response(
                StatusCode::OK,
                "application/json",
                br#"{"saved":false}"#.to_vec(),
            ));
            return;
        };
        let writer = handle.spawn_blocking(move || write_evidence(&path, &content));
        gtk::glib::MainContext::default().spawn_local(async move {
            let reply = match writer.await {
                Ok(Ok(())) => response(
                    StatusCode::OK,
                    "application/json",
                    br#"{"saved":true}"#.to_vec(),
                ),
                Ok(Err(error)) if error.kind() == io::ErrorKind::AlreadyExists => response(
                    StatusCode::CONFLICT,
                    "application/json",
                    br#"{"error":"Choose a new filename. The existing file was preserved."}"#
                        .to_vec(),
                ),
                _ => response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "application/json",
                    br#"{"error":"Could not save the file."}"#.to_vec(),
                ),
            };
            responder.respond(reply);
        });
    });
    dialog.show();
}

fn choose_backup(responder: RequestAsyncResponder, handle: tokio::runtime::Handle, routes: Router) {
    let parent = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active());
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some("Open workspace backup"),
        parent.as_ref(),
        gtk::FileChooserAction::Open,
        &[
            ("Cancel", gtk::ResponseType::Cancel),
            ("Open", gtk::ResponseType::Accept),
        ],
    );
    dialog.set_modal(true);
    dialog.set_destroy_with_parent(true);
    let pending = std::cell::RefCell::new(Some(responder));
    dialog.connect_response(move |dialog, choice| {
        let Some(responder) = pending.borrow_mut().take() else {
            return;
        };
        let path = (choice == gtk::ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        dialog.close();
        let Some(path) = path else {
            responder.respond(response(
                StatusCode::OK,
                "application/json",
                br#"{"cancelled":true}"#.to_vec(),
            ));
            return;
        };
        let file_name = path.file_name().map(|name| name.to_string_lossy().into_owned());
        let routes = routes.clone();
        let read = handle.spawn_blocking(move || read_backup(&path));
        let worker = handle.spawn(async move {
            let bytes = match read.await {
                Ok(Ok(bytes)) => bytes,
                outcome => {
                    let detail = match outcome { Ok(Err(error)) => error.to_string(), Err(error) => format!("File reader failed: {error}"), Ok(Ok(_)) => unreachable!() };
                    return response(StatusCode::BAD_REQUEST, "application/json", serde_json::to_vec(&serde_json::json!({"error":format!("Could not read the selected backup: {detail}")})).unwrap());
                }
            };
            let request = Request::post(format!("{ORIGIN}/api/workspace/backup/preview"))
                .body(bytes)
                .expect("valid workspace backup request");
            name_backup_preview(dispatch(request, routes).await, file_name.as_deref())
        });
        gtk::glib::MainContext::default().spawn_local(async move {
            let reply = worker.await.unwrap_or_else(|_| {
                response(StatusCode::SERVICE_UNAVAILABLE, "text/plain", Vec::new())
            });
            responder.respond(reply);
        });
    });
    dialog.show();
}

fn name_backup_preview(reply: Response<Vec<u8>>, file_name: Option<&str>) -> Response<Vec<u8>> {
    if !reply.status().is_success() || file_name.is_none() {
        return reply;
    }
    let (mut parts, body) = reply.into_parts();
    let Ok(mut payload) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return Response::from_parts(parts, body);
    };
    let Some(object) = payload.as_object_mut() else {
        return Response::from_parts(parts, body);
    };
    object.insert("fileName".into(), serde_json::json!(file_name));
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(
        parts,
        serde_json::to_vec(&payload).expect("JSON value serializes"),
    )
}

fn read_backup(path: &Path) -> io::Result<Vec<u8>> {
    let limit = tiller_server::MAX_BACKUP_BYTES;
    let metadata = path.metadata()?;
    if !metadata.is_file() || metadata.len() > limit as u64 {
        return Err(io::Error::other(
            "Choose a regular backup file within the size limit.",
        ));
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("Backup file exceeds the size limit."));
    }
    Ok(bytes)
}

pub fn webview<'a>(
    context: &'a mut WebContext,
    runtime: &Runtime,
    routes: Router,
) -> WebViewBuilder<'a> {
    let handle = runtime.handle().clone();
    let builder = WebViewBuilder::new_with_web_context(context);
    #[cfg(target_os = "windows")]
    let builder = builder.with_initialization_script(
        "Object.defineProperty(window, '__TILLER_NATIVE__', { value: true });",
    );
    builder
        .with_url(HOME_URL)
        .with_asynchronous_custom_protocol("tiller".into(), move |_, request, responder| {
            if is_app_url(request.uri()) && request.uri().path() == ANNOUNCE_CONNECTOR_APPROVAL {
                responder.respond(announce_connector_approval(&request));
                return;
            }
            if is_app_url(request.uri()) && request.uri().path() == ANNOUNCE_CHAT_ARCHIVE {
                responder.respond(announce_chat_archive(&request));
                return;
            }
            if is_app_url(request.uri())
                && request.uri().path() == SHELL
                && !trusted_desktop_request(&request, "shell")
            {
                responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                return;
            }
            if is_app_url(request.uri()) && request.uri().path() == PICK_FOLDER {
                if trusted_desktop_request(&request, "pick-folder") {
                    pick_folder(responder);
                } else {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                }
                return;
            }
            if is_app_url(request.uri()) && request.uri().path() == OPEN_SIGN_IN {
                let reply = if trusted_desktop_request(&request, "open-sign-in") {
                    open_sign_in(request.body())
                } else {
                    response(StatusCode::FORBIDDEN, "text/plain", Vec::new())
                };
                responder.respond(reply);
                return;
            }
            if is_app_url(request.uri()) && request.uri().path() == IMPORT_WORKSPACE {
                if trusted_desktop_request(&request, "import-workspace") {
                    choose_backup(responder, handle.clone(), routes.clone());
                } else {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                }
                return;
            }
            let mut export = None;
            let request = if is_app_url(request.uri())
                && matches!(request.uri().path(), EXPORT_RUN | EXPORT_RECEIPT)
            {
                let receipt = request.uri().path() == EXPORT_RECEIPT;
                if !trusted_desktop_request(
                    &request,
                    if receipt {
                        "export-receipt"
                    } else {
                        "export-run"
                    },
                ) {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                    return;
                }
                let Some(id) = export_run_request(request.body()) else {
                    responder.respond(response(
                        StatusCode::BAD_REQUEST,
                        "application/json",
                        br#"{"error":"Choose a run to export."}"#.to_vec(),
                    ));
                    return;
                };
                let resource = if receipt { "receipt" } else { "evidence" };
                let evidence = Request::builder()
                    .uri(format!("{ORIGIN}/api/runs/{id}/{resource}"))
                    .body(Vec::new())
                    .expect("validated run evidence request");
                export = Some(if receipt {
                    ("Save run receipt", format!("tiller-run-{id}.md"))
                } else {
                    ("Save run evidence", format!("tiller-run-{id}.json"))
                });
                evidence
            } else if is_app_url(request.uri())
                && request.uri().path() == "/api/desktop/export-research"
            {
                if !trusted_desktop_request(&request, "export-research") {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", vec![]));
                    return;
                }
                let input: serde_json::Value =
                    serde_json::from_slice(request.body()).unwrap_or_default();
                let Some(project) = input["project"].as_str().filter(|s| {
                    !s.is_empty()
                        && s.len() <= 64
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                }) else {
                    responder.respond(response(StatusCode::BAD_REQUEST, "text/plain", vec![]));
                    return;
                };
                let format = input["format"].as_str().unwrap_or("md");
                if !matches!(
                    format,
                    "md" | "tex" | "bib" | "ris" | "docx" | "pdf" | "csl"
                ) {
                    responder.respond(response(StatusCode::BAD_REQUEST, "text/plain", vec![]));
                    return;
                }
                export = Some((
                    "Save research notebook",
                    format!(
                        "research-notebook.{}",
                        if format == "csl" { "json" } else { format }
                    ),
                ));
                Request::get(format!(
                    "{ORIGIN}/api/projects/{project}/research-report?format={format}"
                ))
                .body(Vec::new())
                .expect("validated project")
            } else if is_app_url(request.uri()) && request.uri().path() == EXPORT_PI_DIAGNOSTICS {
                if !trusted_desktop_request(&request, "export-pi-diagnostics") {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                    return;
                }
                export = Some((
                    "Save redacted Pi diagnostics",
                    "tiller-pi-diagnostics.json".into(),
                ));
                Request::get(format!("{ORIGIN}/api/settings/pi/diagnostics"))
                    .body(Vec::new())
                    .expect("valid Pi diagnostics request")
            } else if is_app_url(request.uri()) && request.uri().path() == EXPORT_WORKSPACE {
                if !trusted_desktop_request(&request, "export-workspace") {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                    return;
                }
                export = Some(("Save workspace backup", "tiller-workspace.json".into()));
                Request::get(format!("{ORIGIN}/api/workspace/backup"))
                    .body(Vec::new())
                    .expect("valid workspace backup request")
            } else {
                request
            };
            let terminal = is_app_url(request.uri()) && request.uri().path() == OPEN_TERMINAL;
            if terminal && !trusted_desktop_request(&request, "open-terminal") {
                responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                return;
            }
            let router = routes.clone();
            let reply = handle.spawn(async move {
                let reply = dispatch(request, router).await;
                if terminal {
                    tokio::task::spawn_blocking(move || launch_terminal(reply))
                        .await
                        .unwrap_or_else(|_| {
                            response(StatusCode::SERVICE_UNAVAILABLE, "text/plain", Vec::new())
                        })
                } else {
                    reply
                }
            });
            let export_handle = handle.clone();
            // WebKit must release its request objects on the GTK thread, including at shutdown.
            gtk::glib::MainContext::default().spawn_local(async move {
                let reply = reply.await.unwrap_or_else(|_| {
                    response(StatusCode::SERVICE_UNAVAILABLE, "text/plain", Vec::new())
                });
                if let Some((title, filename)) = export {
                    save_artifact(title, &filename, reply, responder, export_handle);
                } else {
                    responder.respond(reply);
                }
            });
        })
        .with_navigation_handler(|url| url.parse().is_ok_and(|uri| is_app_url(&uri)))
        .with_new_window_req_handler(|url, _| {
            if url.parse::<Uri>().is_ok_and(|uri| {
                matches!(uri.scheme_str(), Some("https" | "http")) && uri.host().is_some()
            }) && let Err(error) =
                gio::AppInfo::launch_default_for_uri(&url, gio::AppLaunchContext::NONE)
            {
                eprintln!("Unable to open external link: {error}");
            }
            NewWindowResponse::Deny
        })
}

/// The WebKit setting the window starts with. WebKitGTK's DMA-BUF renderer glitches on NVIDIA under X11 while a reply
/// streams in (Elroy, 15 Dec), so it is off unless the person set WEBKIT_DISABLE_DMABUF_RENDERER themselves.
pub fn webkit_render_env(
    current: Option<std::ffi::OsString>,
) -> Option<(&'static str, &'static str)> {
    current
        .is_none()
        .then_some(("WEBKIT_DISABLE_DMABUF_RENDERER", "1"))
}

#[cfg(test)]
mod tests {
    #[test]
    fn turns_off_the_dmabuf_renderer_unless_the_person_chose() {
        // WebKitGTK's DMA-BUF renderer glitches on NVIDIA under X11 while a reply streams (Elroy, 15 Dec).
        assert_eq!(
            super::webkit_render_env(None),
            Some(("WEBKIT_DISABLE_DMABUF_RENDERER", "1"))
        );
        assert_eq!(super::webkit_render_env(Some("0".into())), None);
        assert_eq!(super::webkit_render_env(Some("1".into())), None);
    }

    use super::*;

    #[test]
    fn native_app_origins_are_exact_and_platform_specific() {
        let url = |s: &str| s.parse::<Uri>().unwrap();
        assert!(is_app_url_for(&url("tiller://app/"), false));
        assert!(!is_app_url_for(&url("http://tiller.localhost/"), false));
        assert!(is_app_url_for(&url("tiller://localhost/"), true));
        assert!(is_app_url_for(
            &url("http://tiller.localhost/api/chats"),
            true
        ));
        for foreign in [
            "http://tiller.localhost.evil/",
            "http://tiller.localhost:1234/",
            "https://tiller.localhost/",
            "tiller://app/",
        ] {
            assert!(!is_app_url_for(&url(foreign), true), "{foreign}");
        }
        assert!(is_app_origin_for(b"http://tiller.localhost", true));
        assert!(!is_app_origin_for(b"http://tiller.localhost.evil", true));
        assert!(!is_app_origin_for(b"http://tiller.localhost:1234", true));
        assert!(!is_app_origin_for(b"http://tiller.localhost", false));
        assert!(is_app_origin_for(b"tiller://app", false));
    }

    #[test]
    fn backup_preview_names_the_file_without_changing_error_responses() {
        let preview = response(
            StatusCode::OK,
            "application/json",
            br#"{"token":"review","chats":1}"#.to_vec(),
        );
        let named = name_backup_preview(preview, Some("fixture.json"));
        let data: serde_json::Value = serde_json::from_slice(named.body()).unwrap();
        assert_eq!(data["token"], "review");
        assert_eq!(data["fileName"], "fixture.json");
        let failure = response(
            StatusCode::BAD_REQUEST,
            "application/json",
            br#"{"error":"invalid"}"#.to_vec(),
        );
        let unchanged = name_backup_preview(failure, Some("fixture.json"));
        assert_eq!(unchanged.body(), br#"{"error":"invalid"}"#);
    }

    #[test]
    fn the_app_is_served_from_its_one_page() {
        let name =
            |path: &str| ui_asset(path).map(|file| file.path().to_string_lossy().into_owned());
        assert_eq!(name("/").as_deref(), Some("index.html"));
        assert_eq!(name("/index.html").as_deref(), Some("index.html"));
        assert_eq!(name("/no-such-page"), None);
        assert_eq!(name("/../Cargo.toml"), None);
    }

    #[test]
    fn evidence_export_validates_run_id_and_preserves_existing_files() {
        assert!(export_run_request(br#"{"run_id":"../private"}"#).is_none());
        assert_eq!(
            export_run_request(br#"{"run_id":"run-1"}"#).as_deref(),
            Some("run-1")
        );
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("evidence.json");
        write_evidence(&path, b"first").unwrap();
        assert_eq!(
            write_evidence(&path, b"replacement").unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(std::fs::read(path).unwrap(), b"first");
    }

    #[test]
    fn terminal_launch_passes_the_working_directory_as_one_argument() {
        let directory = Path::new("/tmp/project with spaces");
        let command = terminal_command("gnome-terminal", Some("--working-directory"), directory);
        assert_eq!(command.get_current_dir(), Some(directory));
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            ["--working-directory", "/tmp/project with spaces"]
        );
        let blocked = Request::builder()
            .uri("tiller://app/api/desktop/open-terminal")
            .method("POST")
            .body(vec![])
            .unwrap();
        assert!(!trusted_desktop_request(&blocked, "open-terminal"));
    }

    #[test]
    fn integration_sign_in_opens_only_known_provider_pages() {
        assert!(is_sign_in_url(
            "https://github.com/login/oauth/authorize?state=example"
        ));
        assert!(is_sign_in_url(
            "https://accounts.google.com/o/oauth2/v2/auth"
        ));
        assert!(!is_sign_in_url(
            "https://github.com.example.com/login/oauth/authorize"
        ));
        assert!(!is_sign_in_url(
            "https://github.com@invalid.test/login/oauth/authorize"
        ));
        assert!(!is_sign_in_url("https://github.com/settings"));
        assert!(!is_sign_in_url("http://slack.com/oauth/v2/authorize"));
    }

    #[tokio::test]
    async fn standalone_runner_hides_desktop_only_routes() {
        let runtime = tempfile::tempdir().unwrap();
        let origin = "http://127.0.0.1:8790";
        let runner = tiller_server::Runner::open(runtime.path(), origin.into()).unwrap();
        let request = Request::builder()
            .method(Method::POST)
            .uri(SHELL)
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-tiller-desktop", "shell")
            .body(Body::from(
                r#"{"action":"attach","target":{"project_id":"fixture"}}"#,
            ))
            .unwrap();
        assert_eq!(
            runner.router().oneshot(request).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
        let request = Request::builder()
            .method(Method::POST)
            .uri("/api/runs/fixture/inputs")
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        assert_eq!(
            runner.router().oneshot(request).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn standalone_runner_hides_workspace_backup_routes() {
        let runtime = tempfile::tempdir().unwrap();
        let origin = "http://127.0.0.1:8790";
        let runner = tiller_server::Runner::open(runtime.path(), origin.into()).unwrap();
        for (method, path, payload) in [
            (Method::GET, "/api/workspace/backup", ""),
            (
                Method::POST,
                "/api/workspace/backup/preview",
                r#"{"chats":[],"runs":[]}"#,
            ),
            (
                Method::POST,
                "/api/workspace/backup/confirm",
                r#"{"token":"00000000-0000-0000-0000-000000000000"}"#,
            ),
        ] {
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header(header::ORIGIN, origin)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload))
                .unwrap();
            assert_eq!(
                runner.router().oneshot(request).await.unwrap().status(),
                StatusCode::NOT_FOUND
            );
        }
    }

    #[tokio::test]
    async fn standalone_runner_does_not_expose_pi_assembly() {
        let runtime = tempfile::tempdir().unwrap();
        std::fs::create_dir(runtime.path().join("pi-context")).unwrap();
        std::fs::write(
            runtime
                .path()
                .join("pi-context/00000000-0000-0000-0000-000000000000.json"),
            b"[]",
        )
        .unwrap();
        let origin = "http://127.0.0.1:8790";
        let runner = tiller_server::Runner::open(runtime.path(), origin.into()).unwrap();
        let request = Request::builder()
            .method(Method::POST)
            .uri("/api/pi-context/00000000-0000-0000-0000-000000000000")
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        assert_eq!(
            runner.router().oneshot(request).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn embedded_assets_and_origin_are_checked() {
        let routes = Router::new();
        let get = |url: &str| Request::builder().uri(url).body(vec![]).unwrap();
        let page = dispatch(get(HOME_URL), routes.clone()).await;
        assert_eq!(page.status(), StatusCode::OK);
        let html = String::from_utf8(page.into_body()).unwrap();
        let script = html
            .split('"')
            .find(|part| part.starts_with("/_next/") && part.ends_with(".js"))
            .unwrap();
        let chunk = dispatch(get(&format!("{ORIGIN}{script}")), routes.clone()).await;
        assert_eq!(chunk.status(), StatusCode::OK);
        assert!(!chunk.body().is_empty());
        assert_eq!(
            dispatch(get("tiller://other/"), routes.clone())
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        let foreign_origin = Request::builder()
            .uri("tiller://app/api/chats")
            .method("POST")
            .header("origin", "https://example.com")
            .body(vec![])
            .unwrap();
        assert_eq!(
            dispatch(foreign_origin, routes).await.status(),
            StatusCode::FORBIDDEN
        );
    }
}

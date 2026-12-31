//! Legacy Wry shell; shared routes and policies remain in the desktop library.
use super::*;
use tokio::runtime::Runtime;
use wry::{NewWindowResponse, RequestAsyncResponder, WebContext, WebViewBuilder};

fn pick_folder(responder: RequestAsyncResponder) {
    native::choose_path(
        DialogKind::Folder,
        "Choose a project folder",
        None,
        move |path| {
            let path = path.and_then(|path| path.into_os_string().into_string().ok());
            responder.respond(response(
                StatusCode::OK,
                "application/json",
                serde_json::json!({"path":path}).to_string().into_bytes(),
            ));
        },
    );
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
    let content = reply.into_body();
    native::choose_path(DialogKind::Save, title, Some(filename), move |path| {
        let Some(path) = path else {
            responder.respond(response(
                StatusCode::OK,
                "application/json",
                br#"{"saved":false}"#.to_vec(),
            ));
            return;
        };
        let writer = handle.spawn_blocking(move || write_evidence(&path, &content));
        native::spawn_local(async move {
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
}

fn choose_backup(responder: RequestAsyncResponder, handle: tokio::runtime::Handle, routes: Router) {
    native::choose_path(
        DialogKind::Open,
        "Open workspace backup",
        None,
        move |path| {
            let Some(path) = path else {
                responder.respond(response(
                    StatusCode::OK,
                    "application/json",
                    br#"{"cancelled":true}"#.to_vec(),
                ));
                return;
            };
            let routes = routes.clone();
            let worker = handle.spawn(preview_workspace_backup(path, routes));
            native::spawn_local(async move {
                let reply = worker.await.unwrap_or_else(|_| {
                    response(StatusCode::SERVICE_UNAVAILABLE, "text/plain", Vec::new())
                });
                responder.respond(reply);
            });
        },
    );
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
                && !trusted_shell_request(&request)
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
                responder.respond(desktop_sign_in(&request));
                return;
            }
            if is_app_url(request.uri()) && request.uri().path() == IMPORT_WORKSPACE {
                if trusted_workspace_import(&request) {
                    choose_backup(responder, handle.clone(), routes.clone());
                } else {
                    responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
                }
                return;
            }
            let mut export = None;
            let request = match prepare_desktop_export(&request) {
                Some(Ok(prepared)) => {
                    export = Some((prepared.title, prepared.filename));
                    prepared.request
                }
                Some(Err(reply)) => {
                    responder.respond(reply);
                    return;
                }
                None => request,
            };
            let terminal = is_app_url(request.uri()) && request.uri().path() == OPEN_TERMINAL;
            if terminal && !trusted_terminal_request(&request) {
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
            // Release webview request objects on the native UI thread, including at shutdown.
            native::spawn_local(async move {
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
        .with_navigation_handler(|url| trusted_navigation_url(&url))
        .with_new_window_req_handler(|url, _| {
            open_external_web_url(&url);
            NewWindowResponse::Deny
        })
}

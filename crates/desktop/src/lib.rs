mod bundle;
#[cfg(any(windows, test))]
mod bundle_archive;
mod bundle_layout;
#[cfg(target_os = "linux")]
mod managed_vince;
#[cfg(target_os = "linux")]
#[doc(hidden)]
pub fn managed_vince_path(profile: &Path) -> io::Result<std::path::PathBuf> {
    managed_vince::install(profile)
}
#[cfg(feature = "legacy-shell")]
mod legacy_webview;
#[cfg(feature = "legacy-shell")]
pub use legacy_webview::webview;
#[cfg(target_os = "macos")]
mod macos_peer;
#[cfg(target_os = "linux")]
#[path = "linux_native.rs"]
mod native;
#[cfg(any(target_os = "windows", target_os = "macos"))]
#[path = "portable_native.rs"]
mod native;
#[cfg(all(
    feature = "legacy-shell",
    any(target_os = "windows", target_os = "macos")
))]
pub use native::{clear_ui_tasks, initialize_ui_tasks, poll_ui_tasks, set_ui_parent};
mod origin;
pub mod service;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, Response, StatusCode, Uri, header},
};
pub use bundle::{PI_ARCHIVE, install as install_pi};
use include_dir::{Dir, include_dir};
use origin::{is_app_origin_for, is_app_url_for};
use std::{
    io::{self, Read, Write},
    path::Path,
};
use tower::ServiceExt;

pub const ORIGIN: &str = "tiller://app";

// WebView2 maps the custom scheme to a localhost origin; service requests
// must first pass the same platform boundary as the window that made them.
const fn desktop_protocol_origin(windows: bool) -> &'static str {
    if windows {
        "tiller://localhost"
    } else {
        ORIGIN
    }
}
#[cfg(all(any(feature = "legacy-shell", test), not(target_os = "windows")))]
const HOME_URL: &str = "tiller://app/";
// WebView2 maps this custom URL to http://tiller.localhost before loading it.
// localhost is reserved for the local machine; do not use a public domain.
#[cfg(all(any(feature = "legacy-shell", test), target_os = "windows"))]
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

fn is_app_url(uri: &Uri) -> bool {
    is_app_url_for(uri, cfg!(target_os = "windows"))
}

#[doc(hidden)]
pub fn trusted_navigation_url(url: &str) -> bool {
    url.parse().is_ok_and(|uri| is_app_url(&uri))
}

#[doc(hidden)]
pub fn trusted_app_get(request: &Request<Vec<u8>>) -> bool {
    request.method() == Method::GET
        && is_app_url(request.uri())
        && request
            .headers()
            .get(header::ORIGIN)
            .is_none_or(|value| is_app_origin_for(value.as_bytes(), cfg!(target_os = "windows")))
}

#[doc(hidden)]
pub async fn dispatch(request: Request<Vec<u8>>, router: Router) -> Response<Vec<u8>> {
    dispatch_for(request, router, cfg!(target_os = "windows")).await
}

async fn dispatch_for(
    request: Request<Vec<u8>>,
    router: Router,
    windows: bool,
) -> Response<Vec<u8>> {
    let (mut parts, body) = request.into_parts();
    if !is_app_url_for(&parts.uri, windows) {
        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    }
    let path = parts.uri.path();
    if path.starts_with("/api/") {
        let source = parts
            .headers
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok());
        if source.is_some_and(|source| !is_app_origin_for(source.as_bytes(), windows)) {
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
    trusted_desktop_request_for(request, action, cfg!(target_os = "windows"))
}

fn trusted_desktop_request_for(request: &Request<Vec<u8>>, action: &str, windows: bool) -> bool {
    request.method() == Method::POST
        && request
            .headers()
            .get(header::ORIGIN)
            .is_none_or(|value| is_app_origin_for(value.as_bytes(), windows))
        && request
            .headers()
            .get("x-tiller-desktop")
            .is_some_and(|value| value == action)
}

/// Reuse the existing desktop boundary for the optional Tauri proof.
#[doc(hidden)]
pub fn trusted_folder_request(request: &Request<Vec<u8>>) -> bool {
    is_app_url(request.uri())
        && request.uri().path() == PICK_FOLDER
        && trusted_desktop_request(request, "pick-folder")
}

/// Apply the normal desktop boundary before forwarding an embedded shell request.
#[doc(hidden)]
pub fn trusted_shell_request(request: &Request<Vec<u8>>) -> bool {
    is_app_url(request.uri())
        && request.uri().path() == SHELL
        && trusted_desktop_request(request, "shell")
}

#[doc(hidden)]
pub fn trusted_terminal_request(request: &Request<Vec<u8>>) -> bool {
    is_app_url(request.uri())
        && request.uri().path() == OPEN_TERMINAL
        && trusted_desktop_request(request, "open-terminal")
}

#[derive(Debug)]
#[doc(hidden)]
pub struct DesktopExport {
    pub request: Request<Vec<u8>>,
    pub title: &'static str,
    pub filename: String,
}

/// Validate and translate a native export into its read-only service request.
#[doc(hidden)]
pub fn prepare_desktop_export(
    request: &Request<Vec<u8>>,
) -> Option<Result<DesktopExport, Response<Vec<u8>>>> {
    prepare_desktop_export_for(request, cfg!(target_os = "windows"))
}

fn prepare_desktop_export_for(
    request: &Request<Vec<u8>>,
    windows: bool,
) -> Option<Result<DesktopExport, Response<Vec<u8>>>> {
    let (action, path) = match request.uri().path() {
        EXPORT_RUN => ("export-run", EXPORT_RUN),
        EXPORT_RECEIPT => ("export-receipt", EXPORT_RECEIPT),
        "/api/desktop/export-research" => ("export-research", "/api/desktop/export-research"),
        EXPORT_PI_DIAGNOSTICS => ("export-pi-diagnostics", EXPORT_PI_DIAGNOSTICS),
        EXPORT_WORKSPACE => ("export-workspace", EXPORT_WORKSPACE),
        _ => return None,
    };
    let forbidden = || response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    if !is_app_url_for(request.uri(), windows)
        || !trusted_desktop_request_for(request, action, windows)
    {
        return Some(Err(forbidden()));
    }
    let invalid = || response(StatusCode::BAD_REQUEST, "text/plain", Vec::new());
    let desktop_origin = desktop_protocol_origin(windows);
    let (uri, title, filename) = match path {
        EXPORT_RUN | EXPORT_RECEIPT => {
            let Some(id) = export_run_request(request.body()) else {
                return Some(Err(response(
                    StatusCode::BAD_REQUEST,
                    "application/json",
                    br#"{"error":"Choose a run to export."}"#.to_vec(),
                )));
            };
            let receipt = path == EXPORT_RECEIPT;
            (
                format!(
                    "{desktop_origin}/api/runs/{id}/{}",
                    if receipt { "receipt" } else { "evidence" }
                ),
                if receipt {
                    "Save run receipt"
                } else {
                    "Save run evidence"
                },
                format!("tiller-run-{id}.{}", if receipt { "md" } else { "json" }),
            )
        }
        "/api/desktop/export-research" => {
            let input: serde_json::Value =
                serde_json::from_slice(request.body()).unwrap_or_default();
            let Some(project) = input["project"].as_str().filter(|s| {
                !s.is_empty()
                    && s.len() <= 64
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            }) else {
                return Some(Err(invalid()));
            };
            let format = input["format"].as_str().unwrap_or("md");
            if !matches!(
                format,
                "md" | "tex" | "bib" | "ris" | "docx" | "pdf" | "csl"
            ) {
                return Some(Err(invalid()));
            }
            (
                format!("{desktop_origin}/api/projects/{project}/research-report?format={format}"),
                "Save research notebook",
                format!(
                    "research-notebook.{}",
                    if format == "csl" { "json" } else { format }
                ),
            )
        }
        EXPORT_PI_DIAGNOSTICS => (
            format!("{desktop_origin}/api/settings/pi/diagnostics"),
            "Save redacted Pi diagnostics",
            "tiller-pi-diagnostics.json".into(),
        ),
        EXPORT_WORKSPACE => (
            format!("{desktop_origin}/api/workspace/backup"),
            "Save workspace backup",
            "tiller-workspace.json".into(),
        ),
        _ => unreachable!(),
    };
    Some(Ok(DesktopExport {
        request: Request::get(uri)
            .body(Vec::new())
            .expect("validated export request"),
        title,
        filename,
    }))
}

#[doc(hidden)]
pub fn trusted_workspace_import(request: &Request<Vec<u8>>) -> bool {
    is_app_url(request.uri())
        && request.uri().path() == IMPORT_WORKSPACE
        && trusted_desktop_request(request, "import-workspace")
}

enum AnnouncementResult {
    Delivered,
    NoActiveWindow,
    Unsupported,
}

#[cfg(feature = "legacy-shell")]
#[derive(Clone, Copy)]
enum DialogKind {
    Folder,
    Open,
    Save,
}

fn announce_to_active_window(message: &str) -> Response<Vec<u8>> {
    let status = match native::announce(message) {
        AnnouncementResult::Delivered => StatusCode::NO_CONTENT,
        AnnouncementResult::NoActiveWindow => StatusCode::CONFLICT,
        AnnouncementResult::Unsupported => StatusCode::NOT_IMPLEMENTED,
    };
    response(status, "text/plain", Vec::new())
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

/// Dispatch native accessibility announcements on the desktop's UI thread.
#[doc(hidden)]
pub fn desktop_announcement(request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    if !matches!(
        request.uri().path(),
        ANNOUNCE_CONNECTOR_APPROVAL | ANNOUNCE_CHAT_ARCHIVE
    ) {
        return None;
    }
    if !is_app_url(request.uri()) {
        return Some(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
    }
    Some(match request.uri().path() {
        ANNOUNCE_CONNECTOR_APPROVAL => announce_connector_approval(request),
        ANNOUNCE_CHAT_ARCHIVE => announce_chat_archive(request),
        _ => unreachable!(),
    })
}

#[doc(hidden)]
pub fn launch_terminal(reply: Response<Vec<u8>>) -> Response<Vec<u8>> {
    if !reply.status().is_success() {
        return reply;
    }
    let cwd = serde_json::from_slice::<serde_json::Value>(reply.body())
        .ok()
        .and_then(|data| data["cwd"].as_str().map(std::path::PathBuf::from));
    if cwd.as_deref().is_some_and(native::open_terminal) {
        return reply;
    }
    response(StatusCode::SERVICE_UNAVAILABLE, "application/json", br#"{"error":"Tiller could not launch a desktop terminal. Check that a terminal emulator is installed."}"#.to_vec())
}

fn open_sign_in(body: &[u8]) -> Response<Vec<u8>> {
    let data = if body.len() <= 8192 {
        serde_json::from_slice::<serde_json::Value>(body).ok()
    } else {
        None
    };
    let link = data.as_ref().and_then(|data| data["url"].as_str());
    if let Some(link) = link.filter(|url| is_sign_in_url(url))
        && native::open_uri(link).is_ok()
    {
        return response(StatusCode::OK, "application/json", b"{}".to_vec());
    }
    response(
        StatusCode::BAD_REQUEST,
        "application/json",
        br#"{"error":"Could not open the provider sign-in page."}"#.to_vec(),
    )
}

/// Handle sign-in only for an authorized request from the desktop app.
#[doc(hidden)]
pub fn desktop_sign_in(request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    if !is_app_url(request.uri())
        || request.uri().path() != OPEN_SIGN_IN
        || !trusted_desktop_request(request, "open-sign-in")
    {
        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
    }
    open_sign_in(request.body())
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

fn is_external_web_url(link: &str) -> bool {
    link.parse::<Uri>()
        .is_ok_and(|uri| matches!(uri.scheme_str(), Some("https" | "http")) && uri.host().is_some())
}

/// Open an HTTP(S) link outside the app, using the existing desktop policy.
#[doc(hidden)]
pub fn open_external_web_url(link: &str) {
    if is_external_web_url(link)
        && let Err(error) = native::open_uri(link)
    {
        eprintln!("Unable to open external link: {error}");
    }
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

#[doc(hidden)]
pub fn write_evidence(path: &Path, content: &[u8]) -> io::Result<()> {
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

/// Read and preview a selected backup without importing it.
#[doc(hidden)]
pub async fn preview_workspace_backup(
    path: std::path::PathBuf,
    routes: Router,
) -> Response<Vec<u8>> {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned());
    let bytes = match tokio::task::spawn_blocking(move || read_backup(&path)).await {
        Ok(Ok(bytes)) => bytes,
        outcome => {
            let detail = match outcome {
                Ok(Err(error)) => error.to_string(),
                Err(error) => format!("File reader failed: {error}"),
                Ok(Ok(_)) => unreachable!(),
            };
            return response(StatusCode::BAD_REQUEST, "application/json", serde_json::to_vec(&serde_json::json!({"error":format!("Could not read the selected backup: {detail}")})).unwrap());
        }
    };
    let request = backup_preview_request(bytes, cfg!(target_os = "windows"));
    name_backup_preview(dispatch(request, routes).await, file_name.as_deref())
}

fn backup_preview_request(bytes: Vec<u8>, windows: bool) -> Request<Vec<u8>> {
    Request::post(format!(
        "{}/api/workspace/backup/preview",
        desktop_protocol_origin(windows)
    ))
    .body(bytes)
    .expect("valid workspace backup request")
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
        let active_origin = if cfg!(windows) {
            "tiller://localhost/"
        } else {
            "tiller://app/"
        };
        assert!(trusted_navigation_url(active_origin));
        assert!(!trusted_navigation_url("https://example.com/"));
        assert!(!trusted_navigation_url("http://tiller.localhost:1234/"));
    }

    #[test]
    fn announcement_boundary_rejects_untrusted_or_invalid_requests() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            "tiller://app"
        };
        let request = |uri: String, action: &str, body: &'static [u8]| {
            Request::post(uri)
                .header("x-tiller-desktop", action)
                .body(body.to_vec())
                .unwrap()
        };
        let path = "/api/desktop/announce-chat-archive";
        assert_eq!(
            desktop_announcement(&request(
                format!("https://example.com{path}"),
                "announce-chat-archive",
                b"archive"
            ))
            .unwrap()
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            desktop_announcement(&request(
                format!("{origin}{path}"),
                "wrong-action",
                b"archive"
            ))
            .unwrap()
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            desktop_announcement(&request(
                format!("{origin}{path}"),
                "announce-chat-archive",
                b"unknown"
            ))
            .unwrap()
            .status(),
            StatusCode::BAD_REQUEST
        );
        assert!(
            desktop_announcement(&request(
                format!("{origin}/api/desktop/other"),
                "other",
                b""
            ))
            .is_none()
        );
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
        #[cfg(target_os = "linux")]
        {
            let directory = Path::new("/tmp/project with spaces");
            let command =
                native::terminal_command("gnome-terminal", Some("--working-directory"), directory);
            assert_eq!(command.get_current_dir(), Some(directory));
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                ["--working-directory", "/tmp/project with spaces"]
            );
        }
        let blocked = Request::builder()
            .uri("tiller://app/api/desktop/open-terminal")
            .method("POST")
            .body(vec![])
            .unwrap();
        assert!(!trusted_desktop_request(&blocked, "open-terminal"));
    }

    #[test]
    fn external_terminal_requires_authorized_request_and_propagates_failure() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |path: &str, method: &str, action: &str, source: &str| {
            Request::builder()
                .uri(format!("{origin}{path}"))
                .method(method)
                .header("x-tiller-desktop", action)
                .header(header::ORIGIN, source)
                .body(Vec::new())
                .unwrap()
        };
        assert!(trusted_terminal_request(&request(
            OPEN_TERMINAL,
            "POST",
            "open-terminal",
            origin
        )));
        assert!(!trusted_terminal_request(&request(
            OPEN_TERMINAL,
            "GET",
            "open-terminal",
            origin
        )));
        assert!(!trusted_terminal_request(&request(
            OPEN_TERMINAL,
            "POST",
            "shell",
            origin
        )));
        assert!(!trusted_terminal_request(&request(
            OPEN_TERMINAL,
            "POST",
            "open-terminal",
            "https://example.com"
        )));
        assert!(!trusted_terminal_request(&request(
            SHELL,
            "POST",
            "open-terminal",
            origin
        )));
        let failure = response(StatusCode::FORBIDDEN, "text/plain", b"not allowed".to_vec());
        let actual = launch_terminal(failure);
        assert_eq!(actual.status(), StatusCode::FORBIDDEN);
        assert_eq!(actual.body(), b"not allowed");
    }

    #[test]
    fn folder_picker_requires_the_app_origin_and_exact_action() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |url: String, method: &str, header: &str| {
            Request::builder()
                .uri(url)
                .method(method)
                .header("x-tiller-desktop", header)
                .body(Vec::new())
                .unwrap()
        };
        assert!(trusted_folder_request(&request(
            format!("{origin}{PICK_FOLDER}"),
            "POST",
            "pick-folder"
        )));
        assert!(!trusted_folder_request(&request(
            format!("{origin}{PICK_FOLDER}"),
            "GET",
            "pick-folder"
        )));
        assert!(!trusted_folder_request(&request(
            format!("{origin}{PICK_FOLDER}"),
            "POST",
            "other"
        )));
        assert!(!trusted_folder_request(&request(
            format!("{origin}/api/desktop/shell"),
            "POST",
            "pick-folder"
        )));
        assert!(!trusted_folder_request(&request(
            "https://example.com/api/desktop/pick-folder".into(),
            "POST",
            "pick-folder"
        )));
        let foreign_origin = Request::builder()
            .uri(format!("{origin}{PICK_FOLDER}"))
            .method("POST")
            .header("x-tiller-desktop", "pick-folder")
            .header(header::ORIGIN, "https://example.com")
            .body(Vec::new())
            .unwrap();
        assert!(!trusted_folder_request(&foreign_origin));
    }

    #[test]
    fn embedded_shell_requires_the_app_origin_and_exact_action() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |url: String, method: &str, action: &str, source: &str| {
            Request::builder()
                .uri(url)
                .method(method)
                .header("x-tiller-desktop", action)
                .header(header::ORIGIN, source)
                .body(Vec::new())
                .unwrap()
        };
        let url = format!("{origin}{SHELL}");
        assert!(trusted_shell_request(&request(
            url.clone(),
            "POST",
            "shell",
            origin
        )));
        assert!(!trusted_shell_request(&request(
            url.clone(),
            "GET",
            "shell",
            origin
        )));
        assert!(!trusted_shell_request(&request(
            url.clone(),
            "POST",
            "pick-folder",
            origin
        )));
        assert!(!trusted_shell_request(&request(
            url,
            "POST",
            "shell",
            "https://example.com"
        )));
        assert!(!trusted_shell_request(&request(
            format!("{origin}{PICK_FOLDER}"),
            "POST",
            "shell",
            origin
        )));
        assert!(!trusted_shell_request(&request(
            "https://example.com/api/desktop/shell".into(),
            "POST",
            "shell",
            origin
        )));
    }

    #[test]
    fn sign_in_route_rejects_untrusted_requests_and_urls() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |path: &str, method: &str, action: &str, source: &str| {
            Request::builder()
                .uri(format!("{origin}{path}"))
                .method(method)
                .header("x-tiller-desktop", action)
                .header(header::ORIGIN, source)
                .body(br#"{"url":"https://example.com/oauth"}"#.to_vec())
                .unwrap()
        };
        assert_eq!(
            desktop_sign_in(&request(OPEN_SIGN_IN, "POST", "open-sign-in", origin)).status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            desktop_sign_in(&request(OPEN_SIGN_IN, "GET", "open-sign-in", origin)).status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            desktop_sign_in(&request(OPEN_SIGN_IN, "POST", "shell", origin)).status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            desktop_sign_in(&request(
                OPEN_SIGN_IN,
                "POST",
                "open-sign-in",
                "https://example.com"
            ))
            .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            desktop_sign_in(&request(SHELL, "POST", "open-sign-in", origin)).status(),
            StatusCode::FORBIDDEN
        );
    }

    #[tokio::test]
    async fn desktop_exports_forward_with_the_current_platform_origin() {
        use axum::routing::get;
        for windows in [false, true] {
            let origin = if windows {
                "http://tiller.localhost"
            } else {
                ORIGIN
            };
            for (path, action, body) in [
                (EXPORT_WORKSPACE, "export-workspace", b"{}".as_slice()),
                (
                    EXPORT_PI_DIAGNOSTICS,
                    "export-pi-diagnostics",
                    b"{}".as_slice(),
                ),
                (
                    EXPORT_RUN,
                    "export-run",
                    br#"{"run_id":"run-1"}"#.as_slice(),
                ),
                (
                    EXPORT_RECEIPT,
                    "export-receipt",
                    br#"{"run_id":"run-1"}"#.as_slice(),
                ),
                (
                    "/api/desktop/export-research",
                    "export-research",
                    br#"{"project":"project-1","format":"md"}"#.as_slice(),
                ),
            ] {
                let request = Request::post(format!("{origin}{path}"))
                    .header(header::ORIGIN, origin)
                    .header("x-tiller-desktop", action)
                    .body(body.to_vec())
                    .unwrap();
                let rejected = Request::post(format!("{origin}{path}"))
                    .header(header::ORIGIN, "https://example.com")
                    .header("x-tiller-desktop", action)
                    .body(body.to_vec())
                    .unwrap();
                assert_eq!(
                    prepare_desktop_export_for(&rejected, windows)
                        .unwrap()
                        .unwrap_err()
                        .status(),
                    StatusCode::FORBIDDEN
                );
                let prepared = prepare_desktop_export_for(&request, windows)
                    .unwrap()
                    .unwrap();
                let router = Router::new().fallback(get(|| async { "service reached" }));
                let response = dispatch_for(prepared.request, router, windows).await;
                assert_eq!(
                    response.status(),
                    StatusCode::OK,
                    "{action} on windows={windows}"
                );
                assert_eq!(response.body(), b"service reached");
            }
        }
    }

    #[tokio::test]
    async fn backup_preview_forwards_with_the_current_platform_origin() {
        use axum::routing::post;
        for windows in [false, true] {
            let request = backup_preview_request(b"fixture backup".to_vec(), windows);
            let router = Router::new().route(
                "/api/workspace/backup/preview",
                post(|body: axum::body::Bytes| async move { body }),
            );
            let response = dispatch_for(request, router, windows).await;
            assert_eq!(response.status(), StatusCode::OK, "windows={windows}");
            assert_eq!(response.body(), b"fixture backup");
        }
    }

    #[test]
    fn desktop_exports_validate_and_translate_all_supported_actions() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |path: &str, method: &str, action: &str, source: &str, body: &[u8]| {
            Request::builder()
                .uri(format!("{origin}{path}"))
                .method(method)
                .header("x-tiller-desktop", action)
                .header(header::ORIGIN, source)
                .body(body.to_vec())
                .unwrap()
        };
        for (path, action, body, expected, filename) in [
            (
                EXPORT_WORKSPACE,
                "export-workspace",
                b"{}".as_slice(),
                "/api/workspace/backup",
                "tiller-workspace.json",
            ),
            (
                EXPORT_PI_DIAGNOSTICS,
                "export-pi-diagnostics",
                b"{}".as_slice(),
                "/api/settings/pi/diagnostics",
                "tiller-pi-diagnostics.json",
            ),
            (
                EXPORT_RUN,
                "export-run",
                br#"{"run_id":"run-1"}"#.as_slice(),
                "/api/runs/run-1/evidence",
                "tiller-run-run-1.json",
            ),
            (
                EXPORT_RECEIPT,
                "export-receipt",
                br#"{"run_id":"run-1"}"#.as_slice(),
                "/api/runs/run-1/receipt",
                "tiller-run-run-1.md",
            ),
            (
                "/api/desktop/export-research",
                "export-research",
                br#"{"project":"project-1","format":"csl"}"#.as_slice(),
                "/api/projects/project-1/research-report",
                "research-notebook.json",
            ),
        ] {
            let prepared = prepare_desktop_export(&request(path, "POST", action, origin, body))
                .unwrap()
                .unwrap();
            assert_eq!(prepared.request.method(), Method::GET);
            assert_eq!(prepared.request.uri().path(), expected);
            assert_eq!(prepared.filename, filename);
            assert_eq!(
                prepare_desktop_export(&request(path, "GET", action, origin, body))
                    .unwrap()
                    .unwrap_err()
                    .status(),
                StatusCode::FORBIDDEN
            );
            assert_eq!(
                prepare_desktop_export(&request(path, "POST", "other", origin, body))
                    .unwrap()
                    .unwrap_err()
                    .status(),
                StatusCode::FORBIDDEN
            );
            assert_eq!(
                prepare_desktop_export(&request(path, "POST", action, "https://example.com", body))
                    .unwrap()
                    .unwrap_err()
                    .status(),
                StatusCode::FORBIDDEN
            );
        }
        assert!(
            prepare_desktop_export(&request(SHELL, "POST", "export-workspace", origin, b"{}"))
                .is_none()
        );
        assert_eq!(
            prepare_desktop_export(&request(
                EXPORT_RUN,
                "POST",
                "export-run",
                origin,
                br#"{"run_id":"../bad"}"#
            ))
            .unwrap()
            .unwrap_err()
            .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            prepare_desktop_export(&request(
                "/api/desktop/export-research",
                "POST",
                "export-research",
                origin,
                br#"{"project":"../bad","format":"md"}"#
            ))
            .unwrap()
            .unwrap_err()
            .status(),
            StatusCode::BAD_REQUEST
        );
    }

    #[test]
    fn workspace_import_requires_authorized_desktop_request() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |path: &str, method: &str, action: &str, source: &str| {
            Request::builder()
                .uri(format!("{origin}{path}"))
                .method(method)
                .header("x-tiller-desktop", action)
                .header(header::ORIGIN, source)
                .body(Vec::new())
                .unwrap()
        };
        assert!(trusted_workspace_import(&request(
            IMPORT_WORKSPACE,
            "POST",
            "import-workspace",
            origin
        )));
        assert!(!trusted_workspace_import(&request(
            IMPORT_WORKSPACE,
            "GET",
            "import-workspace",
            origin
        )));
        assert!(!trusted_workspace_import(&request(
            IMPORT_WORKSPACE,
            "POST",
            "shell",
            origin
        )));
        assert!(!trusted_workspace_import(&request(
            IMPORT_WORKSPACE,
            "POST",
            "import-workspace",
            "https://example.com"
        )));
        assert!(!trusted_workspace_import(&request(
            EXPORT_WORKSPACE,
            "POST",
            "import-workspace",
            origin
        )));
    }

    #[test]
    fn external_links_accept_only_http_or_https_with_a_host() {
        assert!(is_external_web_url("https://example.com/docs?q=1"));
        assert!(is_external_web_url("http://localhost:8080/"));
        for link in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tiller://app/",
            "https:///missing-host",
            "/relative",
        ] {
            assert!(!is_external_web_url(link), "unexpectedly accepted {link}");
        }
    }

    #[test]
    fn startup_page_requires_an_app_origin_get() {
        let origin = if cfg!(windows) {
            "tiller://localhost"
        } else {
            ORIGIN
        };
        let request = |url: String, method: &str, source: &str| {
            Request::builder()
                .uri(url)
                .method(method)
                .header(header::ORIGIN, source)
                .body(Vec::new())
                .unwrap()
        };
        let path = format!("{origin}/__tiller_starting");
        assert!(trusted_app_get(&request(path.clone(), "GET", origin)));
        assert!(!trusted_app_get(&request(path.clone(), "POST", origin)));
        assert!(!trusted_app_get(&request(
            path,
            "GET",
            "https://example.com"
        )));
        assert!(!trusted_app_get(&request(
            "https://example.com/__tiller_starting".into(),
            "GET",
            origin
        )));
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
        let chunk = dispatch(
            get(&format!(
                "{}{script}",
                desktop_protocol_origin(cfg!(windows))
            )),
            routes.clone(),
        )
        .await;
        assert_eq!(chunk.status(), StatusCode::OK);
        assert!(!chunk.body().is_empty());
        assert_eq!(
            dispatch(get("tiller://other/"), routes.clone())
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        let foreign_origin = Request::builder()
            .uri(format!(
                "{}/api/chats",
                desktop_protocol_origin(cfg!(windows))
            ))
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

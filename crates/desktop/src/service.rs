//! Private desktop transport. Only another process running this exact installed
//! binary may use the human UI API. Pi tools have a separate, scoped endpoint.
use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
    response::IntoResponse,
};
use hyper::{client::conn, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use std::{
    env, fs, io,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::net::{UnixListener, UnixStream};
use tower::ServiceExt;

const SOCKET: &str = "desktop-v1.sock";
fn same_binary(stream: &UnixStream) -> io::Result<bool> {
    let pid = stream
        .peer_cred()?
        .pid()
        .ok_or_else(|| io::Error::other("Missing peer identity"))?;
    let peer = fs::metadata(format!("/proc/{pid}/exe"))?;
    let this = fs::metadata("/proc/self/exe")?;
    Ok(this.dev() == peer.dev() && this.ino() == peer.ino())
}

pub async fn serve(profile: &Path) -> Result<(), Box<dyn std::error::Error>> {
    // Acquire the existing exclusive runner lock before replacing a stale socket.
    let runner = tiller_server::Runner::open_with_pi(
        profile,
        super::ORIGIN.into(),
        Some(super::install_pi(profile)?),
    )?;
    let socket = profile.join(SOCKET);
    if socket.try_exists()? {
        fs::remove_file(&socket)?;
    }
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    runner.start_queued().await;
    loop {
        let (stream, _) = listener.accept().await?;
        if !same_binary(&stream).unwrap_or(false) {
            continue;
        }
        let routes = runner.router();
        tokio::spawn(async move {
            let service = service_fn(move |request: Request<hyper::body::Incoming>| {
                routes.clone().oneshot(request.map(Body::new))
            });
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}

pub async fn attach(profile: &Path) -> io::Result<Router> {
    fs::create_dir_all(profile)?;
    let socket = profile.join(SOCKET);
    let mut child = None;
    for attempt in 0..200 {
        match UnixStream::connect(&socket).await {
            Ok(stream) => {
                if !same_binary(&stream)? {
                    return Err(io::Error::other(
                        "A different Tiller build owns this profile. Close its service before switching builds.",
                    ));
                }
                let (mut sender, connection) = conn::http1::handshake(TokioIo::new(stream))
                    .await
                    .map_err(io::Error::other)?;
                tokio::spawn(connection);
                let reply = sender
                    .send_request(
                        Request::builder()
                            .uri("/api/service-version")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .map_err(io::Error::other)?;
                if !reply.status().is_success() {
                    return Err(io::Error::other("Incompatible Tiller desktop service."));
                }
                let router = Router::new().fallback(move |mut request: Request<Body>| {
                    let path = socket.clone();
                    async move {
                        let result = async {
                            let stream = UnixStream::connect(path).await?;
                            if !same_binary(&stream)? {
                                return Err(io::Error::other("Desktop service changed identity"));
                            }
                            let (mut sender, connection) =
                                conn::http1::handshake(TokioIo::new(stream))
                                    .await
                                    .map_err(io::Error::other)?;
                            tokio::spawn(connection);
                            let uri = request
                                .uri()
                                .path_and_query()
                                .map(|part| part.as_str())
                                .unwrap_or("/")
                                .parse()
                                .map_err(io::Error::other)?;
                            *request.uri_mut() = uri;
                            let reply = sender
                                .send_request(request)
                                .await
                                .map_err(io::Error::other)?;
                            Ok::<_, io::Error>(reply.map(Body::new))
                        }
                        .await;
                        match result {
                            Ok(reply) => reply,
                            Err(_) => (
                                StatusCode::SERVICE_UNAVAILABLE,
                                "Local Tiller service disconnected.",
                            )
                                .into_response(),
                        }
                    }
                });
                return Ok(router);
            }
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) => {}
            Err(e) => return Err(e),
        }
        if attempt == 0 {
            let process = Command::new(env::current_exe()?)
                .arg("--local-service")
                .env("WORKBENCH_RUNTIME", profile)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            child = Some(process);
        }
        if let Some(process) = child.as_mut() {
            let _ = process.try_wait()?;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err(io::Error::other(
        "Could not start the Tiller service. Check whether another process owns this profile.",
    ))
}

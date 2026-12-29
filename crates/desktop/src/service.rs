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
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tower::ServiceExt;

#[cfg(unix)]
#[path = "service_unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "service_windows_transport.rs"]
mod platform;

#[cfg(unix)]
const SOCKET: &str = "desktop-v1.sock";

pub async fn serve(profile: &Path) -> Result<(), Box<dyn std::error::Error>> {
    // Bundled Pi is installed before the runner opens; protect the profile
    // before that first write, and retain the guard while the service lives.
    #[cfg(windows)]
    let _profile_guards =
        tiller_native_sessions::windows_private_dir::ensure_tree(&std::path::absolute(profile)?)?;
    // Acquire the existing exclusive runner lock before replacing a stale socket.
    let runner = tiller_server::Runner::open_with_pi_and_task_supervisor(
        profile,
        super::ORIGIN.into(),
        Some(super::install_pi(profile)?),
        if cfg!(target_os = "linux") {
            Some(env::current_exe()?)
        } else {
            None
        },
    )?;
    let socket = platform::endpoint(profile)?;
    let listener = platform::bind(&socket)?;
    runner.start_queued().await;
    loop {
        let stream = platform::accept(&listener).await?;
        let Some(peer) = platform::authenticate_client(&stream).ok().flatten() else {
            continue;
        };
        let routes = runner.router();
        tokio::spawn(async move {
            let _peer = peer;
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
    #[cfg(windows)]
    let _profile_guards =
        tiller_native_sessions::windows_private_dir::ensure_tree(&std::path::absolute(profile)?)?;
    #[cfg(not(windows))]
    fs::create_dir_all(profile)?;
    let socket = platform::endpoint(profile)?;
    let stream = match platform::connect(&socket).await {
        Ok(stream) => stream,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) =>
        {
            let mut child = Command::new(env::current_exe()?)
                .arg("--local-service")
                .env("WORKBENCH_RUNTIME", profile)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            wait_for_service(&socket, &mut child, STARTUP).await?
        }
        Err(e) => return Err(e),
    };
    let peer = platform::authenticate_server(&stream)?.ok_or_else(|| {
        io::Error::other(
            "A different Tiller build owns this profile. Close its service before switching builds.",
        )
    })?;
    let (mut sender, connection) = conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(io::Error::other)?;
    tokio::spawn(async move {
        let _peer = peer;
        let _ = connection.await;
    });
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
                let stream = platform::connect(&path).await?;
                let peer = platform::authenticate_server(&stream)?
                    .ok_or_else(|| io::Error::other("Desktop service changed identity"))?;
                let (mut sender, connection) = conn::http1::handshake(TokioIo::new(stream))
                    .await
                    .map_err(io::Error::other)?;
                tokio::spawn(async move {
                    let _peer = peer;
                    let _ = connection.await;
                });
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
    Ok(router)
}

/// How long a starting service may take to open its socket while it is still running. A fresh WORKBENCH_RUNTIME
/// bootstrap (unpacking the bundled Pi, creating the stores) takes longer than the old ten-second wait.
const STARTUP: Duration = Duration::from_secs(60);

/// Waits for the service started as `child` to open `socket`: as long as the child runs, up to `cap`. A child that
/// exits fails at once with its exit status; one still silent at the cap is stopped, so no orphan keeps the profile.
async fn wait_for_service(
    socket: &Path,
    child: &mut std::process::Child,
    cap: Duration,
) -> io::Result<platform::ClientStream> {
    let deadline = tokio::time::Instant::now() + cap;
    loop {
        match platform::connect(socket).await {
            Ok(stream) => return Ok(stream),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) => {}
            Err(e) => return Err(e),
        }
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!(
                "The Tiller service stopped while starting ({status}). Check whether another process owns this profile."
            )));
        }
        if tokio::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::other(format!(
                "The Tiller service did not start within {} s.",
                cap.as_secs()
            )));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Instant;
    use tokio::net::UnixListener;

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn alive() -> std::process::Child {
        Command::new("sleep").arg("120").spawn().unwrap()
    }

    // A fresh WORKBENCH_RUNTIME bootstrap can take longer than ten seconds; the desktop must keep waiting while the
    // service it started is still running.
    #[test]
    fn keeps_waiting_while_the_starting_service_is_alive() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join(SOCKET);
        let mut child = alive();
        let result = run(async {
            let path = socket.clone();
            let late = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(11_000)).await;
                UnixListener::bind(path).unwrap()
            });
            let result = wait_for_service(&socket, &mut child, STARTUP).await;
            drop(late.await.unwrap());
            result
        });
        let _ = child.kill();
        let _ = child.wait();
        assert!(
            result.is_ok(),
            "gave up on a service that was still starting: {:?}",
            result.err()
        );
    }

    #[test]
    fn fails_at_once_with_the_exit_status_when_the_service_exits() {
        let dir = tempfile::tempdir().unwrap();
        let mut child = Command::new("sh").args(["-c", "exit 3"]).spawn().unwrap();
        let started = Instant::now();
        let error = run(wait_for_service(
            &dir.path().join(SOCKET),
            &mut child,
            STARTUP,
        ))
        .unwrap_err();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "waited {:?} for a service that had exited",
            started.elapsed()
        );
        assert!(
            error.to_string().contains("stopped while starting") && error.to_string().contains("3"),
            "{error}"
        );
    }

    #[test]
    fn gives_up_at_the_cap_and_stops_the_service() {
        let dir = tempfile::tempdir().unwrap();
        let mut child = alive();
        let started = Instant::now();
        let error = run(wait_for_service(
            &dir.path().join(SOCKET),
            &mut child,
            Duration::from_secs(1),
        ))
        .unwrap_err();
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "{:?}",
            started.elapsed()
        );
        assert!(
            error.to_string().contains("did not start within 1 s"),
            "{error}"
        );
        assert!(
            child.try_wait().unwrap().is_some(),
            "the timed-out service was left running"
        );
    }
}

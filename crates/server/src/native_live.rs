//! Authenticated, in-memory work streams from Pi writers owned outside the desktop.
use super::*;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt};
use std::{collections::HashMap, sync::Mutex as StdMutex};
use tiller_providers::live_steps::TurnSteps;
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    time::{Duration, timeout},
};

const MAX_FRAME: u64 = 16 * 1024 * 1024;
const MAX_STREAMS: usize = 128;

struct Stream {
    epoch: String,
    pid: i32,
    connection: Uuid,
    active: bool,
    text: String,
    problem: Option<String>,
    steps: TurnSteps,
}
#[derive(Default)]
pub(super) struct NativeLive(StdMutex<HashMap<String, Stream>>);

impl NativeLive {
    fn connect(&self, session: &str, epoch: &str, pid: i32) -> Result<Uuid, &'static str> {
        let mut streams = self.0.lock().map_err(|_| "Live work is unavailable")?;
        if !streams.contains_key(session) && streams.len() >= MAX_STREAMS {
            return Err("Too many live sessions");
        }
        let connection = Uuid::new_v4();
        streams.insert(
            session.into(),
            Stream {
                epoch: epoch.into(),
                pid,
                connection,
                active: false,
                text: String::new(),
                problem: None,
                steps: TurnSteps::default(),
            },
        );
        Ok(connection)
    }
    fn event(&self, session: &str, connection: Uuid, event: &Value) {
        let Ok(mut streams) = self.0.lock() else {
            return;
        };
        let Some(stream) = streams
            .get_mut(session)
            .filter(|stream| stream.connection == connection)
        else {
            return;
        };
        match event["type"].as_str() {
            Some("agent_start") => {
                stream.active = true;
                stream.steps = TurnSteps::default();
                stream.text.clear();
                stream.problem = None;
            }
            Some("agent_settled") => {
                stream.active = false;
                stream.steps = TurnSteps::default();
                stream.text.clear();
            }
            Some("stream_problem") => {
                stream.problem = Some(
                    if event["reason"] == "invalid" {
                        "Pi could not stream a work event because its data could not be serialized."
                    } else {
                        "Pi could not stream all work because the live buffer limit was reached."
                    }
                    .into(),
                );
            }
            Some("message_update") if event["assistantMessageEvent"]["type"] == "text_delta" => {
                if let Some(delta) = event["assistantMessageEvent"]["delta"].as_str() {
                    let left = 32_000usize.saturating_sub(stream.text.len());
                    let mut end = left.min(delta.len());
                    while !delta.is_char_boundary(end) {
                        end -= 1;
                    }
                    stream.text.push_str(&delta[..end]);
                }
            }
            _ => {}
        }
        if stream.active {
            stream.steps.record(event);
        }
    }
    fn disconnect(&self, session: &str, connection: Uuid) {
        if let Ok(mut streams) = self.0.lock()
            && streams
                .get(session)
                .is_some_and(|stream| stream.connection == connection)
        {
            streams.remove(session);
        }
    }
    pub(super) fn snapshot(&self, session: &str, owner: &Value) -> Option<Value> {
        let streams = self.0.lock().ok()?;
        let stream = streams.get(session)?;
        if owner["epoch"] != stream.epoch || owner["pid"] != stream.pid || !stream.active {
            return None;
        }
        Some(
            json!({"text":stream.text,"steps":stream.steps.snapshot(),"streamProblem":stream.problem}),
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hello {
    v: u8,
    session: String,
    epoch: String,
}

#[cfg(unix)]
pub(super) fn bind_socket(socket: &FsPath) -> io::Result<UnixListener> {
    match fs::symlink_metadata(socket) {
        Ok(meta) if meta.file_type().is_socket() => {
            match std::os::unix::net::UnixStream::connect(socket) {
                Ok(_) => {
                    return Err(io::Error::new(
                        io::ErrorKind::AddrInUse,
                        "A Tiller service is already listening",
                    ));
                }
                Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => {
                    fs::remove_file(socket)?
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "A non-socket file occupies the Tiller socket path",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = UnixListener::bind(socket)?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

#[cfg(unix)]
pub(super) fn bind(app: &Arc<App>) -> io::Result<UnixListener> {
    let dir = app.runtime.join("native-v1");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    bind_socket(&dir.join("live.sock"))
}

#[cfg(unix)]
pub(super) fn listen(app: &Arc<App>, listener: UnixListener) {
    let weak = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let Some(app) = weak.upgrade() else { break };
            tokio::spawn(async move {
                let _ = serve(stream, app).await;
            });
        }
    });
}

#[cfg(windows)]
pub(super) fn bind(app: &Arc<App>) -> io::Result<tiller_native_sessions::windows_pipe::Listener> {
    use tiller_native_sessions::{
        windows_pipe,
        windows_private_dir::{NativeEndpoint, native_endpoint},
    };
    windows_pipe::bind(&native_endpoint(&app.runtime, NativeEndpoint::Live)?)
}

#[cfg(windows)]
pub(super) fn listen(app: &Arc<App>, listener: tiller_native_sessions::windows_pipe::Listener) {
    let weak = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Ok(stream) = tiller_native_sessions::windows_pipe::accept(&listener).await {
            let Some(app) = weak.upgrade() else { break };
            tokio::spawn(async move {
                let _ = serve_windows(stream, app).await;
            });
        }
    });
}

#[cfg(all(test, unix))]
fn start(app: &Arc<App>) -> io::Result<()> {
    let listener = bind(app)?;
    listen(app, listener);
    Ok(())
}

async fn read_frame(
    reader: &mut (impl tokio::io::AsyncBufRead + Unpin),
    limit: u64,
) -> io::Result<Option<Value>> {
    let mut line = Vec::new();
    let read = reader.take(limit + 1).read_until(b'\n', &mut line).await?;
    if read == 0 {
        return Ok(None);
    }
    if read as u64 > limit || line.last() != Some(&b'\n') {
        return Err(io::Error::other("Invalid live-work frame"));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(io::Error::other)
}

#[cfg(unix)]
async fn serve(stream: UnixStream, app: Arc<App>) -> io::Result<()> {
    let pid = stream
        .peer_cred()?
        .pid()
        .ok_or_else(|| io::Error::other("Missing peer PID"))?;
    serve_authenticated(stream, pid, None, app).await
}

#[cfg(windows)]
async fn serve_windows(
    stream: tiller_native_sessions::windows_pipe::ServerStream,
    app: Arc<App>,
) -> io::Result<()> {
    let pid = tiller_native_sessions::windows_pipe::client_process_id(&stream)?;
    let (guard, start) = tiller_native_sessions::windows_process_identity::guard_process(pid)?;
    if tiller_native_sessions::windows_pipe::client_process_id(&stream)? != pid {
        return Err(io::Error::other("Native pipe client changed"));
    }
    let pid = i32::try_from(pid).map_err(io::Error::other)?;
    let result = serve_authenticated(stream, pid, Some(&start), app).await;
    drop(guard);
    result
}

// The platform transport must obtain the peer PID from the connected kernel
// endpoint before entering the shared protocol.
async fn serve_authenticated(
    stream: impl tokio::io::AsyncRead + Unpin,
    pid: i32,
    expected_start: Option<&str>,
    app: Arc<App>,
) -> io::Result<()> {
    let mut reader = BufReader::new(stream);
    let hello = timeout(Duration::from_secs(3), read_frame(&mut reader, 4096))
        .await??
        .ok_or_else(|| io::Error::other("Missing live-work identity"))?;
    let hello: Hello = serde_json::from_value(hello).map_err(io::Error::other)?;
    let registry = app.engine.native_registry();
    let owner = registry
        .owner(&hello.session)?
        .ok_or_else(|| io::Error::other("No session writer"))?;
    if hello.v != 1
        || owner["pid"] != pid
        || expected_start.is_some_and(|start| owner["process_start"].as_str() != Some(start))
        || owner["epoch"] != hello.epoch
        || !matches!(owner["surface"].as_str(), Some("terminal" | "headless"))
    {
        return Err(io::Error::other("Invalid live-work writer"));
    }
    let connection = app
        .native_live
        .connect(&hello.session, &hello.epoch, pid)
        .map_err(io::Error::other)?;
    while let Ok(Some(event)) = read_frame(&mut reader, MAX_FRAME).await {
        app.native_live.event(&hello.session, connection, &event);
    }
    app.native_live.disconnect(&hello.session, connection);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn live_work_does_not_enter_the_ledger_or_sync_export() {
        let runtime = tempfile::tempdir().unwrap();
        let records = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let stream = runner
            .app
            .native_live
            .connect("session", "epoch", 1)
            .unwrap();
        runner
            .app
            .native_live
            .event("session", stream, &json!({"type":"agent_start"}));
        runner.app.native_live.event("session",stream,&json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"private-live-thought"}}));
        runner.app.native_live.event("session",stream,&json!({"type":"tool_execution_start","toolCallId":"c","toolName":"bash","args":{"command":"private-live-command"}}));
        runner.app.native_live.event("session",stream,&json!({"type":"tool_execution_end","toolCallId":"c","result":{"content":[{"type":"text","text":"private-live-output"}]}}));
        let view = runner
            .app
            .native_live
            .snapshot("session", &json!({"epoch":"epoch","pid":1}))
            .unwrap();
        assert!(view.to_string().contains("private-live-output"));
        ledger::append(
            runtime.path(),
            &[json!({"project":"p","action":"work started"})],
        )
        .unwrap();
        records_sync::snapshot_records(&runner.app, "p", records.path())
            .await
            .unwrap();
        for path in [
            runtime.path().join("activity.jsonl"),
            records.path().join("tiller-exports/activity.jsonl"),
            records.path().join("tiller-exports/decisions.json"),
        ] {
            let content = fs::read_to_string(&path).unwrap();
            for secret in [
                "private-live-thought",
                "private-live-command",
                "private-live-output",
            ] {
                assert!(
                    !content.contains(secret),
                    "{} leaked {secret}",
                    path.display()
                );
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn does_not_replace_a_non_socket_file() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let path = runtime.path().join("native-v1/live.sock");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"keep this file").unwrap();
        assert!(start(&runner.app).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"keep this file");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn does_not_replace_an_active_socket() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let path = runtime.path().join("native-v1/live.sock");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        assert!(start(&runner.app).is_err());
        assert!(std::os::unix::net::UnixStream::connect(&path).is_ok());
        drop(listener);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn coordination_start_preserves_an_existing_service_file() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let path = runtime.path().join("native-v1/service.sock");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"keep this service file").unwrap();
        assert!(super::super::native_protocol::start(&runner.app).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"keep this service file");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn overlong_and_incomplete_frames_are_rejected() {
        use tokio::io::AsyncWriteExt;
        let (mut sender, receiver) = UnixStream::pair().unwrap();
        sender
            .write_all(b"{\"payload\":\"too long\"}\n")
            .await
            .unwrap();
        let mut reader = BufReader::new(receiver);
        assert!(read_frame(&mut reader, 8).await.is_err());
        let (mut sender, receiver) = UnixStream::pair().unwrap();
        sender.write_all(b"{\"incomplete\":true}").await.unwrap();
        sender.shutdown().await.unwrap();
        let mut reader = BufReader::new(receiver);
        assert!(read_frame(&mut reader, 128).await.is_err());
    }

    #[test]
    fn streams_are_isolated_by_writer_epoch_and_connection() {
        let live = NativeLive::default();
        let old = live.connect("a", "first", 10).unwrap();
        let other = live.connect("b", "other", 20).unwrap();
        live.event("a", old, &json!({"type":"agent_start"}));
        live.event("a", old, &json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"private-a"}}));
        live.event("b", other, &json!({"type":"agent_start"}));
        let owner = json!({"pid":10,"epoch":"first"});
        assert_eq!(
            live.snapshot("a", &owner).unwrap()["steps"][0]["text"],
            "private-a"
        );
        live.event("a", old, &json!({"type":"tool_execution_start","toolCallId":"tool","toolName":"bash","args":{"command":"test"}}));
        live.event("a", old, &json!({"type":"tool_execution_end","toolCallId":"tool","result":{"content":[{"type":"text","text":"tail"}]},"tillerTruncated":true}));
        assert_eq!(
            live.snapshot("a", &owner).unwrap()["steps"][1]["truncated"],
            true
        );
        assert!(
            live.snapshot("a", &json!({"pid":20,"epoch":"first"}))
                .is_none()
        );
        assert!(
            live.snapshot("a", &json!({"pid":10,"epoch":"second"}))
                .is_none()
        );
        assert!(
            live.snapshot("b", &json!({"pid":20,"epoch":"other"}))
                .unwrap()["steps"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        live.event("a", old, &json!({"type":"stream_problem"}));
        assert!(
            live.snapshot("a", &owner).unwrap()["streamProblem"]
                .as_str()
                .unwrap()
                .contains("buffer limit")
        );
        let replacement = live.connect("a", "second", 11).unwrap();
        live.event("a", replacement, &json!({"type":"agent_start"}));
        live.event("a", old, &json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"stale"}}));
        live.disconnect("a", old);
        let current = json!({"pid":11,"epoch":"second"});
        assert!(
            live.snapshot("a", &current).unwrap()["steps"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        live.event("a", replacement, &json!({"type":"agent_settled"}));
        assert!(live.snapshot("a", &current).is_none());
    }
}

//! The phone surface has its own router. Binding is limited to a local tailnet IP.
use super::*;
use std::net::Ipv4Addr;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
#[cfg(unix)]
use std::process::Stdio;
use tokio::net::TcpListener;
#[cfg(unix)]
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::UnixListener,
};

fn system_tailscale() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    let candidates: Vec<PathBuf> = [
        "/usr/bin/tailscale",
        "/usr/local/bin/tailscale",
        "/snap/bin/tailscale",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect();
    #[cfg(target_os = "macos")]
    let candidates: Vec<PathBuf> = [
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ]
    .into_iter()
    .map(PathBuf::from)
    .collect();
    #[cfg(windows)]
    let candidates: Vec<PathBuf> = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|root| PathBuf::from(root).join("Tailscale/tailscale.exe"))
        .collect();
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    let candidates: Vec<PathBuf> = Vec::new();
    candidates.into_iter().find(|path| path.is_file())
}

pub(super) struct Remote {
    addr: String,
    login_url: Option<String>,
    status: String,
    run_id: Option<String>,
    failure: Option<String>,
    code: Option<String>,
    expires: u64,
    key: Option<String>,
    worker: tokio::task::AbortHandle,
}
impl Drop for Remote {
    fn drop(&mut self) {
        self.worker.abort()
    }
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    Status,
    Enable,
    Pair,
    Disable,
}
fn receipt(r: &Remote) -> Value {
    json!({"enabled":true,"url":if r.addr.is_empty(){None}else{Some(format!("http://{}",r.addr))},"state":r.status,"transport":if r.run_id.is_some(){"embedded"}else{"system"},"loginUrl":r.login_url,"error":r.failure,"paired":r.key.is_some(),"code":r.code.as_ref().filter(|_|evidence_now()<r.expires),"expires":r.expires})
}
pub(super) async fn configure(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let mut state = app.remote.lock().await;
    match action {
        Action::Disable => {
            state.take();
        }
        Action::Pair => {
            if let Some(r) = state.as_mut() {
                if r.addr.is_empty() {
                    return Err(error(
                        StatusCode::CONFLICT,
                        "Wait for Tailscale to connect before pairing.",
                    ));
                }
                r.code = Some(Uuid::new_v4().simple().to_string());
                r.expires = evidence_now() + 300000;
            }
        }
        Action::Enable if state.is_none() => {
            #[cfg(unix)]
            {
                let embedded = app.runtime.join("bundles/tiller-tailnet");
                match fs::symlink_metadata(&embedded) {
                    Ok(meta)
                        if meta.is_file()
                            && meta.nlink() == 1
                            && meta.permissions().mode() & 0o077 == 0 =>
                    {
                        *state = Some(start_embedded(&app, &embedded).await?);
                        return Ok(Json(state.as_ref().map(receipt).unwrap()));
                    }
                    Err(problem) if problem.kind() == io::ErrorKind::NotFound => (),
                    _ => {
                        return Err(error(
                            StatusCode::CONFLICT,
                            "The bundled Tailscale transport is not a private executable.",
                        ));
                    }
                }
            }
            let cmd=system_tailscale().ok_or_else(||error(StatusCode::CONFLICT,"Connect this computer and your phone to Tailscale to enable private phone access."))?;
            let mut lookup = tokio::process::Command::new(cmd);
            lookup.args(["ip", "-4"]).kill_on_drop(true);
            #[cfg(target_os = "macos")]
            lookup.env("TAILSCALE_BE_CLI", "1");
            let output = tokio::time::timeout(std::time::Duration::from_secs(3), lookup.output())
                .await
                .ok()
                .and_then(Result::ok)
                .filter(|r| r.status.success())
                .ok_or_else(|| error(StatusCode::CONFLICT, "Tailscale is not connected."))?;
            let ip = String::from_utf8_lossy(&output.stdout)
                .trim()
                .parse::<Ipv4Addr>()
                .ok()
                .filter(|ip| {
                    let b = ip.octets();
                    b[0] == 100 && (64..=127).contains(&b[1])
                })
                .ok_or_else(|| {
                    error(
                        StatusCode::CONFLICT,
                        "Tailscale has no local private IPv4 address.",
                    )
                })?;
            let socket = TcpListener::bind((ip, 0))
                .await
                .map_err(|_| error(StatusCode::CONFLICT, "Cannot bind the tailnet interface."))?;
            let addr = socket
                .local_addr()
                .map_err(|_| error(StatusCode::CONFLICT, "Tailnet listener unavailable."))?
                .to_string();
            let routes = private_routes(&app);
            let worker = tokio::spawn(async move {
                let _ = axum::serve(socket, routes).await;
            })
            .abort_handle();
            *state = Some(Remote {
                addr,
                login_url: None,
                status: "ready".into(),
                run_id: None,
                failure: None,
                code: Some(Uuid::new_v4().simple().to_string()),
                expires: evidence_now() + 300000,
                key: None,
                worker,
            });
        }
        _ => (),
    }
    Ok(Json(
        state
            .as_ref()
            .map(receipt)
            .unwrap_or(json!({"enabled":false})),
    ))
}
fn private_routes(app: &Arc<App>) -> Router {
    Router::new()
        .route("/", get(home))
        .route("/pair", post(pair))
        .route("/artifacts/{id}", post(artifacts))
        .route("/decisions", post(pending))
        .route("/answer", post(answer))
        .route("/chats", post(chats))
        .route("/chat/{id}", post(transcript))
        .route("/chat/{id}/send", post(send_text))
        .route("/teams", post(teams))
        .route("/team/{project}/{id}/channel", post(team_channel))
        .route("/team/{project}/{id}/send", post(team_send))
        .route("/sessions", post(sessions))
        .route("/session/{id}", post(session_history))
        .route("/edits", post(edits))
        .route("/edits/{id}", post(edit_answer))
        .layer(DefaultBodyLimit::max(12288))
        .with_state(Arc::downgrade(app))
}
#[cfg(unix)]
struct SocketCleanup(PathBuf);
#[cfg(unix)]
impl Drop for SocketCleanup {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
fn safe_login(value: &str) -> bool {
    url::Url::parse(value).is_ok_and(|url| {
        url.scheme() == "https"
            && url.host_str() == Some("login.tailscale.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path().starts_with("/a/")
            && url.fragment().is_none()
            && value.len() <= 2048
    })
}
#[cfg(unix)]
async fn start_embedded(app: &Arc<App>, binary: &FsPath) -> Result<Remote, Denied> {
    let folder = app.runtime.join("tailnet");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)
        .map_err(|_| {
            error(
                StatusCode::CONFLICT,
                "Could not create private Tailscale state.",
            )
        })?;
    let metadata = fs::symlink_metadata(&folder).map_err(|_| {
        error(
            StatusCode::CONFLICT,
            "Could not inspect private Tailscale state.",
        )
    })?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(error(
            StatusCode::CONFLICT,
            "Tailscale state must be a private directory.",
        ));
    }
    let socket = folder.join(format!("phone-{}.sock", Uuid::new_v4().simple()));
    let listener = UnixListener::bind(&socket).map_err(|_| {
        error(
            StatusCode::CONFLICT,
            "Could not start the private phone service.",
        )
    })?;
    let cleanup = SocketCleanup(socket.clone());
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).map_err(|_| {
        error(
            StatusCode::CONFLICT,
            "Could not protect the private phone service.",
        )
    })?;
    let mut command = tokio::process::Command::new(binary);
    command
        .args(["--state"])
        .arg(folder.join("state"))
        .arg("--socket")
        .arg(&socket)
        .env_clear()
        .env("HOME", &folder)
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "C.UTF-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|_| error(StatusCode::CONFLICT, "Could not start bundled Tailscale."))?;
    let stdout = child.stdout.take().ok_or_else(|| {
        error(
            StatusCode::CONFLICT,
            "Bundled Tailscale did not start correctly.",
        )
    })?;
    let keep_stdin = child.stdin.take().ok_or_else(|| {
        error(
            StatusCode::CONFLICT,
            "Bundled Tailscale did not start correctly.",
        )
    })?;
    let routes = private_routes(app);
    let weak = Arc::downgrade(app);
    let run_id = socket.to_string_lossy().to_string();
    let identity = run_id.clone();
    let worker=tokio::spawn(async move {
        let _cleanup=cleanup;let _keep_stdin=keep_stdin;let mut lines=BufReader::new(stdout).lines();
        let server=async move {axum::serve(listener,routes).await};tokio::pin!(server);
        loop {
            tokio::select! {
                next=lines.next_line()=> {
                    let Ok(Some(line))=next else {break};
                    if line.len()>8192 {break;}
                    let Ok(event)=serde_json::from_str::<Value>(&line) else {continue};
                    let Some(app)=weak.upgrade() else {break};
                    let mut remote=app.remote.lock().await;
                    let Some(current)=remote.as_mut().filter(|r|r.run_id.as_deref()==Some(identity.as_str())) else {break};
                    match event["type"].as_str() {
                        Some("login") if current.addr.is_empty() => if let Some(url)=event["url"].as_str().filter(|url|safe_login(url)) {
                            let first=current.login_url.as_deref()!=Some(url);
                            current.login_url=Some(url.into());current.status="sign_in".into();
                            if first {
                                let url=url.to_owned();
                                tokio::spawn(async move {let _=tokio::process::Command::new("/usr/bin/xdg-open").arg(url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;});
                            }
                        },
                        Some("ready") => if let Some(ip)=event["address"].as_str().and_then(|s|s.parse::<Ipv4Addr>().ok()).filter(|ip|{let b=ip.octets();b[0]==100 && (64..=127).contains(&b[1])}) {
                            current.addr=ip.to_string();current.login_url=None;current.status="ready".into();current.code=Some(Uuid::new_v4().simple().to_string());current.expires=evidence_now()+300000;
                        },
                        Some("error")=>{current.status="error".into();current.failure=Some("The bundled Tailscale connection failed.".into());break;},
                        _=>(),
                    }
                },
                _=child.wait()=>break,
                _=&mut server=>break,
            }
        }
        if let Some(app)=weak.upgrade() {let mut remote=app.remote.lock().await;if let Some(current)=remote.as_mut().filter(|r|r.run_id.as_deref()==Some(identity.as_str())){current.addr.clear();current.login_url=None;current.status="error".into();current.failure.get_or_insert_with(||"The bundled Tailscale connection stopped.".into());}}
    }).abort_handle();
    Ok(Remote {
        addr: String::new(),
        login_url: None,
        status: "connecting".into(),
        run_id: Some(run_id),
        failure: None,
        code: None,
        expires: 0,
        key: None,
        worker,
    })
}

async fn home() -> Response {
    ([(header::CONTENT_TYPE,"text/html; charset=utf-8"),(header::CACHE_CONTROL,"no-store"),(header::REFERRER_POLICY,"no-referrer"),(header::X_FRAME_OPTIONS,"DENY"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")],include_str!("phone.html")).into_response()
}
type WeakApp = std::sync::Weak<App>;
type Denied = (StatusCode, Json<Value>);
fn denied() -> Denied {
    error(
        StatusCode::FORBIDDEN,
        "Pair this phone from the Tiller desktop.",
    )
}
fn same(r: &Remote, h: &HeaderMap) -> bool {
    !r.addr.is_empty()
        && h.get("host").and_then(|v| v.to_str().ok()) == Some(r.addr.as_str())
        && h.get("origin")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v == format!("http://{}", r.addr))
}
async fn authorized(weak: WeakApp, headers: &HeaderMap) -> Result<Arc<App>, Denied> {
    let app = weak.upgrade().ok_or_else(denied)?;
    {
        let state = app.remote.lock().await;
        let r = state.as_ref().ok_or_else(denied)?;
        if !same(r, headers)
            || !r.key.as_deref().is_some_and(|k| {
                Some(k) == headers.get("x-tiller-phone").and_then(|v| v.to_str().ok())
            })
        {
            return Err(denied());
        }
    }
    Ok(app)
}
#[derive(Deserialize)]
struct Pair {
    code: String,
}
async fn pair(State(weak): State<WeakApp>, h: HeaderMap, Json(p): Json<Pair>) -> ResultJson {
    let app = weak.upgrade().ok_or_else(denied)?;
    let mut state = app.remote.lock().await;
    let r = state.as_mut().ok_or_else(denied)?;
    if !same(r, &h) || evidence_now() >= r.expires || r.code.as_ref() != Some(&p.code) {
        return Err(denied());
    }
    r.code = None;
    r.key = Some(Uuid::new_v4().simple().to_string());
    Ok(Json(json!({"key":r.key})))
}
async fn chats(State(weak): State<WeakApp>, h: HeaderMap) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let data = app.data.lock().await;
    Ok(Json(
        json!({"chats":data.chats.iter().filter(|c|!c.archived).map(|c|json!({"id":c.id,"title":chat_titles::shown(&c.title),"provider":c.model,"busy":c.busy})).collect::<Vec<_>>()}),
    ))
}
async fn transcript(
    State(weak): State<WeakApp>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let data = app.data.lock().await;
    let c = data
        .chats
        .iter()
        .find(|c| c.id == id && !c.archived)
        .ok_or_else(denied)?;
    Ok(Json(
        json!({"title":chat_titles::shown(&c.title),"busy":c.busy,"messages":c.messages.iter().skip(c.messages.len().saturating_sub(60)).map(|m|json!({"speaker":m.speaker,"text":if tiller_channel::private(&m.text){"[private message]"}else{&m.text}})).collect::<Vec<_>>()}),
    ))
}
#[derive(Deserialize)]
struct SendText {
    text: String,
    request_id: String,
}
async fn send_text(
    State(weak): State<WeakApp>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(p): Json<SendText>,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let model = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == id && !c.archived)
        .map(|c| c.model.clone())
        .ok_or_else(denied)?;
    deliver_message(
        app,
        id,
        Input {
            text: p.text,
            chat_model: model.clone(),
            run_model: model,
            auto: false,
            manual: false,
            mode: None,
            review_model: None,
            references: vec![],
            request_id: Some(p.request_id),
            resume_live_input: false,
            delivery: None,
            context_version: None,
            recovery_run_id: None,
        },
        false,
    )
    .await
}

async fn pending(State(weak): State<WeakApp>, h: HeaderMap) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let Json(mut list) = super::decisions::list(State(app)).await?;
    if let Some(items) = list["decisions"].as_array_mut() {
        items.retain(|d| d["answered"].is_null());
    }
    Ok(Json(list))
}
async fn answer(
    State(weak): State<WeakApp>,
    h: HeaderMap,
    Json(reply): Json<super::decisions::Reply>,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let mut internal = HeaderMap::new();
    internal.insert(
        "origin",
        header::HeaderValue::from_str(&app.ui_origin).map_err(|_| denied())?,
    );
    super::decisions::answer(State(app), internal, Json(reply)).await
}

async fn artifacts(
    State(weak): State<WeakApp>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(action): Json<super::artifacts::Action>,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    if !matches!(
        action,
        super::artifacts::Action::List
            | super::artifacts::Action::Open { .. }
            | super::artifacts::Action::Comment { .. }
    ) {
        return Err(denied());
    }
    let mut headers = HeaderMap::new();
    headers.insert(
        "origin",
        header::HeaderValue::from_str(&app.ui_origin).map_err(|_| denied())?,
    );
    super::artifacts::handle(State(app), Path(id), headers, Json(action)).await
}

fn redacted(value: &mut Value) {
    match value {
        Value::String(text) if tiller_channel::private(text) => *text = "[private content]".into(),
        Value::Array(items) => items.iter_mut().for_each(redacted),
        Value::Object(items) => items.values_mut().for_each(redacted),
        _ => (),
    }
}
fn internal_origin(app: &App) -> Result<HeaderMap, Denied> {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::ORIGIN,
        header::HeaderValue::from_str(&app.ui_origin).map_err(|_| denied())?,
    );
    Ok(headers)
}
async fn teams(State(weak): State<WeakApp>, h: HeaderMap) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let projects = app
        .data
        .lock()
        .await
        .projects
        .iter()
        .filter(|p| !p.archived && p.backup_folder.is_none())
        .map(|p| (p.id.clone(), p.name.clone()))
        .collect::<Vec<_>>();
    let mut teams = Vec::new();
    for (id, name) in projects {
        let Json(board) = super::teams::snapshot(State(Arc::clone(&app)), Path(id.clone())).await?;
        for team in board["teams"].as_array().into_iter().flatten() {
            teams.push(json!({"id":team["id"],"name":team["name"],"state":team["state"],"projectId":id,"projectName":name}));
        }
    }
    let mut result = json!({"teams":teams});
    redacted(&mut result);
    Ok(Json(result))
}
async fn phone_team(app: &Arc<App>, project: &str, id: &str) -> Result<Value, Denied> {
    let Json(board) = super::teams::snapshot(State(Arc::clone(app)), Path(project.into())).await?;
    board["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|team| team["id"] == id)
        .cloned()
        .ok_or_else(denied)
}
async fn team_channel(
    State(weak): State<WeakApp>,
    Path((project, id)): Path<(String, String)>,
    h: HeaderMap,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let team = phone_team(&app, &project, &id).await?;
    let messages = team["channel"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .take(60)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>();
    let mut result =
        json!({"id":id,"name":team["name"],"revision":team["revision"],"messages":messages});
    redacted(&mut result);
    Ok(Json(result))
}
async fn team_send(
    State(weak): State<WeakApp>,
    Path((project, id)): Path<(String, String)>,
    h: HeaderMap,
    Json(input): Json<SendText>,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let team = phone_team(&app, &project, &id).await?;
    if input.request_id.len() != 32 || !input.request_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Invalid message request ID.",
        ));
    }
    let request = tiller_teams::Request {
        request_id: input.request_id,
        team_id: Some(id),
        revision: team["revision"].as_u64(),
        command: json!({"kind":"message","to":"team","text":input.text}),
    };
    let headers = internal_origin(&app)?;
    super::teams::command(State(app), Path(project), headers, Json(request)).await
}
async fn sessions(State(weak): State<WeakApp>, h: HeaderMap) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let data = app.data.lock().await;
    let registry = app.engine.native_registry();
    let mut result = json!({"sessions":data.chats.iter().filter(|chat|!chat.archived && registry.get(&chat.id).is_ok()).map(|chat|json!({"id":chat.id,"title":chat_titles::shown(&chat.title),"role":chat.role,"projectId":chat.project_id,"busy":chat.busy})).collect::<Vec<_>>()});
    redacted(&mut result);
    Ok(Json(result))
}
async fn session_project(app: &App, id: &str) -> Result<String, Denied> {
    app.data
        .lock()
        .await
        .chats
        .iter()
        .find(|chat| chat.id == id && !chat.archived)
        .map(|chat| {
            chat.project_id
                .clone()
                .unwrap_or_else(|| "no-project".into())
        })
        .ok_or_else(denied)
}
async fn session_history(
    State(weak): State<WeakApp>,
    Path(id): Path<String>,
    h: HeaderMap,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let project = session_project(&app, &id).await?;
    let Json(mut history) = super::native_sessions::inspect(
        State(app),
        Path((project, id)),
        Query(super::native_sessions::Cursor {
            revision: None,
            entry: None,
        }),
    )
    .await?;
    if let Some(entries) = history["entries"].as_array_mut() {
        let count = entries.len().saturating_sub(60);
        entries.drain(..count);
    }
    redacted(&mut history);
    Ok(Json(history))
}
async fn edits(State(weak): State<WeakApp>, h: HeaderMap) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let chats = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .filter(|chat| !chat.archived)
        .map(|chat| {
            (
                chat.id.clone(),
                chat.project_id
                    .clone()
                    .unwrap_or_else(|| "no-project".into()),
            )
        })
        .collect::<Vec<_>>();
    let registry = app.engine.native_registry();
    let mut pending = Vec::new();
    for (session, project) in chats {
        if registry.get(&session).is_err() {
            continue;
        }
        let items = super::native_sessions::pending(&registry, &session)
            .map_err(|_| error(StatusCode::CONFLICT, "Could not load pending edits."))?;
        for mut item in items {
            let may_grant = matches!(item["tool"].as_str(), Some("write" | "edit"))
                && item["epoch"].as_str().is_some_and(|epoch| {
                    super::teams::lane_edit_grant(&app, &session, epoch).is_ok()
                });
            item["projectId"] = json!(project);
            item["sessionId"] = json!(session);
            item["allowLane"] = json!(may_grant);
            pending.push(item);
        }
    }
    let mut result = json!({"edits":pending});
    redacted(&mut result);
    Ok(Json(result))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PhoneEdit {
    answer: String,
    epoch: String,
}
async fn edit_answer(
    State(weak): State<WeakApp>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(input): Json<PhoneEdit>,
) -> ResultJson {
    let app = authorized(weak, &h).await?;
    let approved = match input.answer.as_str() {
        "allow" | "allow_lane" => true,
        "reject" => false,
        _ => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Choose allow, allow_lane or reject.",
            ));
        }
    };
    let chats = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .filter(|chat| !chat.archived)
        .map(|chat| {
            (
                chat.id.clone(),
                chat.project_id
                    .clone()
                    .unwrap_or_else(|| "no-project".into()),
            )
        })
        .collect::<Vec<_>>();
    let registry = app.engine.native_registry();
    let mut matching = Vec::new();
    for (session, project) in chats {
        if registry.get(&session).is_err() {
            continue;
        }
        let pending = super::native_sessions::pending(&registry, &session)
            .map_err(|_| error(StatusCode::CONFLICT, "Could not load pending edits."))?;
        if let Some(item) = pending
            .into_iter()
            .find(|item| item["id"] == id && item["epoch"] == input.epoch)
        {
            matching.push((session, project, item));
        }
    }
    if matching.len() != 1 {
        return Err(error(
            StatusCode::CONFLICT,
            "The edit request expired or changed ownership.",
        ));
    }
    let (session, project, item) = matching.pop().unwrap();
    let grant = if input.answer == "allow_lane" {
        if !matches!(item["tool"].as_str(), Some("write" | "edit")) {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Allow-lane applies only to file edits.",
            ));
        }
        Some(
            super::teams::lane_edit_grant(&app, &session, &input.epoch)
                .map_err(|reason| error(StatusCode::CONFLICT, reason))?,
        )
    } else {
        None
    };
    let answer: super::native_sessions::EditAnswer =
        serde_json::from_value(json!({"approved":approved,"epoch":input.epoch}))
            .map_err(|_| denied())?;
    let headers = internal_origin(&app)?;
    let result = super::native_sessions::edit_answer(
        State(Arc::clone(&app)),
        Path((project, session.clone(), id.clone())),
        headers,
        Json(answer),
    )
    .await?;
    if let Some(mut grant) = grant {
        grant["request"] = json!(id);
        grant["approvedAt"] = json!(evidence_now());
        super::teams::save_lane_edit_grant(&app, &session, &grant).map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "This edit was approved, but the lane grant could not be saved.",
            )
        })?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn phone_never_shows_a_key_kept_in_an_old_title() {
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::open(root.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let registry = app.engine.native_registry();
        let session = registry.create(root.path()).unwrap();
        // A title saved before keys were hidden: the plain start of the first message.
        let mut chat = new_chat(session.id.clone(), None);
        chat.title = "Deploy with 0123456789abcdef0123456789abcdefFixture today".into();
        app.data.lock().await.chats.push(chat);
        let worker = tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await = Some(Remote {
            addr: "100.64.0.1:88".into(),
            login_url: None,
            status: "ready".into(),
            run_id: None,
            failure: None,
            code: None,
            expires: 0,
            key: Some("fixture-key".into()),
            worker,
        });
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "100.64.0.1:88".parse().unwrap());
        headers.insert(header::ORIGIN, "http://100.64.0.1:88".parse().unwrap());
        headers.insert("x-tiller-phone", "fixture-key".parse().unwrap());
        let weak = || Arc::downgrade(&app);
        let Json(list) = chats(State(weak()), headers.clone()).await.unwrap();
        let Json(one) = transcript(State(weak()), Path(session.id.clone()), headers.clone())
            .await
            .unwrap();
        let Json(all) = sessions(State(weak()), headers).await.unwrap();
        for (shown, title) in [
            (&list, &list["chats"][0]["title"]),
            (&one, &one["title"]),
            (&all, &all["sessions"][0]["title"]),
        ] {
            assert_eq!(title, "Deploy with [hidden] today", "{shown}");
            assert!(!shown.to_string().contains("0123456789abcdef"), "{shown}");
        }
        assert!(
            app.data.lock().await.chats[0]
                .title
                .contains("0123456789abcdef"),
            "the stored title is left as it is"
        );
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn embedded_phone_transport_uses_private_socket_and_stops_cleanly() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::open(root.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let script = root.path().join("fake-tailnet");
        fs::write(&script,"#!/bin/sh\nprintf '%s\\n' '{\"type\":\"ready\",\"address\":\"100.64.1.2\"}'\ncat >/dev/null\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
        let remote = start_embedded(&app, &script).await.unwrap();
        let socket = remote.run_id.clone().unwrap();
        *app.remote.lock().await = Some(remote);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                if app
                    .remote
                    .lock()
                    .await
                    .as_ref()
                    .is_some_and(|remote| remote.status == "ready")
                {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("fake transport did not become ready");
        let state = app.remote.lock().await.as_ref().map(receipt).unwrap();
        assert_eq!(state["url"], "http://100.64.1.2");
        assert!(state["code"].is_string());
        let mut stream = tokio::net::UnixStream::connect(&socket).await.unwrap();
        stream.write_all(b"POST /sessions HTTP/1.1\r\nHost: 100.64.1.2\r\nOrigin: http://100.64.1.2\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.unwrap();
        assert!(reply.starts_with("HTTP/1.1 403"), "{reply}");
        app.remote.lock().await.as_mut().unwrap().key = Some("fixture-key".into());
        let mut stream = tokio::net::UnixStream::connect(&socket).await.unwrap();
        stream.write_all(b"POST /sessions HTTP/1.1\r\nHost: 100.64.1.2\r\nOrigin: http://100.64.1.2\r\nX-Tiller-Phone: fixture-key\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).await.unwrap();
        assert!(reply.starts_with("HTTP/1.1 200"), "{reply}");
        assert!(reply.contains("sessions"));
        app.remote.lock().await.take();
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while FsPath::new(&socket).exists() {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("private socket was not removed");
        assert!(safe_login("https://login.tailscale.com/a/fixture"));
        assert!(!safe_login("https://login.tailscale.com.evil/a/x"));
    }
    #[tokio::test]
    async fn phone_reads_only_bound_native_worktree_sessions() {
        let root = tempfile::tempdir().unwrap();
        let runtime = root.path().join("runtime");
        let project = root.path().join("project");
        let worktree = root.path().join("lane");
        fs::create_dir(&project).unwrap();
        fs::create_dir(&worktree).unwrap();
        let runner = Runner::open(&runtime, "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let mut desktop = HeaderMap::new();
        desktop.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let Json(created) = register_project(
            State(app.clone()),
            desktop,
            Json(RegisterProject {
                path: project.to_string_lossy().into(),
                check: None,
                verification_setup: None,
                verification_runtimes: None,
            }),
        )
        .await
        .unwrap();
        let project_id = created["id"].as_str().unwrap().to_owned();
        let registry = app.engine.native_registry();
        let session = registry.create(&worktree).unwrap();
        registry.bind_project(&session.id, &project_id).unwrap();
        app.data
            .lock()
            .await
            .chats
            .push(new_chat(session.id.clone(), Some(project_id)));
        let worker = tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await = Some(Remote {
            addr: "100.64.0.1:88".into(),
            login_url: None,
            status: "ready".into(),
            run_id: None,
            failure: None,
            code: None,
            expires: 0,
            key: Some("fixture-key".into()),
            worker,
        });
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "100.64.0.1:88".parse().unwrap());
        headers.insert(header::ORIGIN, "http://100.64.0.1:88".parse().unwrap());
        headers.insert("x-tiller-phone", "fixture-key".parse().unwrap());
        let Json(list) = sessions(State(Arc::downgrade(&app)), headers.clone())
            .await
            .unwrap();
        assert_eq!(list["sessions"][0]["id"], session.id);
        let Json(history) = session_history(
            State(Arc::downgrade(&app)),
            Path(session.id.clone()),
            headers.clone(),
        )
        .await
        .unwrap();
        assert_eq!(history["session"], session.id);
        app.data.lock().await.chats[0].project_id = Some("another-project".into());
        assert!(
            session_history(State(Arc::downgrade(&app)), Path(session.id), headers)
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn replacement_pairing_keeps_existing_phone_until_new_phone_joins() {
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::open(root.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let worker = tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await = Some(Remote {
            addr: "100.64.0.1:88".into(),
            login_url: None,
            status: "ready".into(),
            run_id: None,
            failure: None,
            code: None,
            expires: 0,
            key: Some("old-key".into()),
            worker,
        });
        let mut desktop = HeaderMap::new();
        desktop.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let Json(receipt) = configure(State(app.clone()), desktop, Json(Action::Pair))
            .await
            .unwrap();
        assert_eq!(receipt["paired"], true);
        let mut phone = HeaderMap::new();
        phone.insert(header::HOST, "100.64.0.1:88".parse().unwrap());
        phone.insert(header::ORIGIN, "http://100.64.0.1:88".parse().unwrap());
        phone.insert("x-tiller-phone", "old-key".parse().unwrap());
        assert!(
            sessions(State(Arc::downgrade(&app)), phone.clone())
                .await
                .is_ok()
        );
        let Json(joined) = pair(
            State(Arc::downgrade(&app)),
            phone.clone(),
            Json(Pair {
                code: receipt["code"].as_str().unwrap().into(),
            }),
        )
        .await
        .unwrap();
        assert!(
            sessions(State(Arc::downgrade(&app)), phone.clone())
                .await
                .is_err()
        );
        phone.insert(
            "x-tiller-phone",
            joined["key"].as_str().unwrap().parse().unwrap(),
        );
        assert!(sessions(State(Arc::downgrade(&app)), phone).await.is_ok());
    }
    #[tokio::test]
    async fn phone_routes_require_paired_key_and_hide_protected_text() {
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::open(root.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let worker = tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await = Some(Remote {
            addr: "100.64.0.1:88".into(),
            login_url: None,
            status: "ready".into(),
            run_id: None,
            failure: None,
            code: None,
            expires: 0,
            key: Some("fixture-key".into()),
            worker,
        });
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "100.64.0.1:88".parse().unwrap());
        headers.insert(header::ORIGIN, "http://100.64.0.1:88".parse().unwrap());
        assert!(
            sessions(State(Arc::downgrade(&app)), headers.clone())
                .await
                .is_err()
        );
        headers.insert("x-tiller-phone", "wrong-key".parse().unwrap());
        assert!(
            edits(State(Arc::downgrade(&app)), headers.clone())
                .await
                .is_err()
        );
        headers.insert("x-tiller-phone", "fixture-key".parse().unwrap());
        assert!(
            sessions(State(Arc::downgrade(&app)), headers.clone())
                .await
                .is_ok()
        );
        assert!(edits(State(Arc::downgrade(&app)), headers).await.is_ok());
        let mut value = json!({"text":"api_key=01234567890123456789","nested":["ordinary"]});
        redacted(&mut value);
        assert_eq!(value["text"], "[private content]");
        assert_eq!(value["nested"][0], "ordinary");
    }
}

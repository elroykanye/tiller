//! The phone surface has its own router. Binding is limited to a local tailnet IP.
use super::*;
use std::net::Ipv4Addr;
use tokio::net::TcpListener;

pub(super) struct Remote {
    addr: String,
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
    json!({"enabled":true,"url":format!("http://{}",r.addr),"paired":r.key.is_some(),"code":r.code.as_ref().filter(|_|evidence_now()<r.expires),"expires":r.expires})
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
                r.key = None;
                r.code = Some(Uuid::new_v4().simple().to_string());
                r.expires = evidence_now() + 300000;
            }
        }
        Action::Enable if state.is_none() => {
            let cmd=["/usr/bin/tailscale","/usr/local/bin/tailscale","/snap/bin/tailscale"].into_iter().find(|p|FsPath::new(p).is_file()).ok_or_else(||error(StatusCode::CONFLICT,"Connect this computer and your phone to Tailscale to enable private phone access."))?;
            let mut lookup = tokio::process::Command::new(cmd);
            lookup.args(["ip", "-4"]).kill_on_drop(true);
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
            let routes = Router::new()
                .route("/", get(home))
                .route("/pair", post(pair))
                .route("/artifacts/{id}", post(artifacts))
                .route("/decisions", post(pending))
                .route("/answer", post(answer))
                .route("/chats", post(chats))
                .route("/chat/{id}", post(transcript))
                .route("/chat/{id}/send", post(send_text))
                .layer(DefaultBodyLimit::max(12288))
                .with_state(Arc::downgrade(&app));
            let worker = tokio::spawn(async move {
                let _ = axum::serve(socket, routes).await;
            })
            .abort_handle();
            *state = Some(Remote {
                addr,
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
    h.get("host").and_then(|v| v.to_str().ok()) == Some(r.addr.as_str())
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
        json!({"chats":data.chats.iter().filter(|c|!c.archived).map(|c|json!({"id":c.id,"title":c.title,"provider":c.model,"busy":c.busy})).collect::<Vec<_>>()}),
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
        json!({"title":c.title,"busy":c.busy,"messages":c.messages.iter().skip(c.messages.len().saturating_sub(60)).map(|m|json!({"speaker":m.speaker,"text":if tiller_channel::private(&m.text){"[private message]"}else{&m.text}})).collect::<Vec<_>>()}),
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
            mode: Some("Plan".into()),
            review_model: None,
            references: vec![],
            request_id: Some(p.request_id),
            resume_live_input: false,
            delivery: None,
            context_version: None,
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

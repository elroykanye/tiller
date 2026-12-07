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
                .route("/teams", post(teams))
                .route("/team/{project}/{id}/channel", post(team_channel))
                .route("/team/{project}/{id}/send", post(team_send))
                .route("/sessions", post(sessions))
                .route("/session/{id}", post(session_history))
                .route("/edits", post(edits))
                .route("/edits/{id}", post(edit_answer))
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
            mode: None,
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

fn redacted(value: &mut Value) {
    match value {
        Value::String(text) if tiller_channel::private(text) => *text="[private content]".into(),
        Value::Array(items) => items.iter_mut().for_each(redacted),
        Value::Object(items) => items.values_mut().for_each(redacted),
        _ => (),
    }
}
fn internal_origin(app:&App)->Result<HeaderMap,Denied> {
    let mut headers=HeaderMap::new();
    headers.insert(header::ORIGIN,header::HeaderValue::from_str(&app.ui_origin).map_err(|_|denied())?);
    Ok(headers)
}
async fn teams(State(weak):State<WeakApp>,h:HeaderMap)->ResultJson {
    let app=authorized(weak,&h).await?;
    let projects=app.data.lock().await.projects.iter().filter(|p|!p.archived && p.backup_folder.is_none()).map(|p|(p.id.clone(),p.name.clone())).collect::<Vec<_>>();
    let mut teams=Vec::new();
    for (id,name) in projects {
        let Json(board)=super::teams::snapshot(State(Arc::clone(&app)),Path(id.clone())).await?;
        for team in board["teams"].as_array().into_iter().flatten() {
            teams.push(json!({"id":team["id"],"name":team["name"],"state":team["state"],"projectId":id,"projectName":name}));
        }
    }
    let mut result=json!({"teams":teams});redacted(&mut result);Ok(Json(result))
}
async fn phone_team(app:&Arc<App>,project:&str,id:&str)->Result<Value,Denied> {
    let Json(board)=super::teams::snapshot(State(Arc::clone(app)),Path(project.into())).await?;
    board["teams"].as_array().into_iter().flatten().find(|team|team["id"]==id).cloned().ok_or_else(denied)
}
async fn team_channel(State(weak):State<WeakApp>,Path((project,id)):Path<(String,String)>,h:HeaderMap)->ResultJson {
    let app=authorized(weak,&h).await?;let team=phone_team(&app,&project,&id).await?;
    let messages=team["channel"].as_array().into_iter().flatten().rev().take(60).cloned().collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>();
    let mut result=json!({"id":id,"name":team["name"],"revision":team["revision"],"messages":messages});redacted(&mut result);Ok(Json(result))
}
async fn team_send(State(weak):State<WeakApp>,Path((project,id)):Path<(String,String)>,h:HeaderMap,Json(input):Json<SendText>)->ResultJson {
    let app=authorized(weak,&h).await?;let team=phone_team(&app,&project,&id).await?;
    if input.request_id.len()!=32 || !input.request_id.bytes().all(|b|b.is_ascii_hexdigit()) {return Err(error(StatusCode::BAD_REQUEST,"Invalid message request ID."));}
    let request=tiller_teams::Request{request_id:input.request_id,team_id:Some(id),revision:team["revision"].as_u64(),command:json!({"kind":"message","to":"team","text":input.text})};
    let headers=internal_origin(&app)?;
    super::teams::command(State(app),Path(project),headers,Json(request)).await
}
async fn sessions(State(weak):State<WeakApp>,h:HeaderMap)->ResultJson {
    let app=authorized(weak,&h).await?;
    let data=app.data.lock().await;
    let registry=app.engine.native_registry();
    let mut result=json!({"sessions":data.chats.iter().filter(|chat|!chat.archived && registry.get(&chat.id).is_ok()).map(|chat|json!({"id":chat.id,"title":chat.title,"role":chat.role,"projectId":chat.project_id,"busy":chat.busy})).collect::<Vec<_>>()});
    redacted(&mut result);Ok(Json(result))
}
async fn session_project(app:&App,id:&str)->Result<String,Denied> {
    app.data.lock().await.chats.iter().find(|chat|chat.id==id&&!chat.archived).map(|chat|chat.project_id.clone().unwrap_or_else(||"no-project".into())).ok_or_else(denied)
}
async fn session_history(State(weak):State<WeakApp>,Path(id):Path<String>,h:HeaderMap)->ResultJson {
    let app=authorized(weak,&h).await?;let project=session_project(&app,&id).await?;
    let Json(mut history)=super::native_sessions::inspect(State(app),Path((project,id)),Query(super::native_sessions::Cursor{revision:None,entry:None})).await?;
    if let Some(entries)=history["entries"].as_array_mut() {let count=entries.len().saturating_sub(60);entries.drain(..count);}
    redacted(&mut history);Ok(Json(history))
}
async fn edits(State(weak):State<WeakApp>,h:HeaderMap)->ResultJson {
    let app=authorized(weak,&h).await?;
    let chats=app.data.lock().await.chats.iter().filter(|chat|!chat.archived).map(|chat|(chat.id.clone(),chat.project_id.clone().unwrap_or_else(||"no-project".into()))).collect::<Vec<_>>();
    let registry=app.engine.native_registry();let mut pending=Vec::new();
    for (session,project) in chats {
        if registry.get(&session).is_err(){continue;}
        let items=super::native_sessions::pending(&registry,&session).map_err(|_|error(StatusCode::CONFLICT,"Could not load pending edits."))?;
        for mut item in items {
            let may_grant=matches!(item["tool"].as_str(),Some("write"|"edit")) && item["epoch"].as_str().is_some_and(|epoch|super::teams::lane_edit_grant(&app,&session,epoch).is_ok());
            item["projectId"]=json!(project);item["sessionId"]=json!(session);item["allowLane"]=json!(may_grant);pending.push(item);
        }
    }
    let mut result=json!({"edits":pending});redacted(&mut result);Ok(Json(result))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PhoneEdit {answer:String,epoch:String}
async fn edit_answer(State(weak):State<WeakApp>,Path(id):Path<String>,h:HeaderMap,Json(input):Json<PhoneEdit>)->ResultJson {
    let app=authorized(weak,&h).await?;
    let approved=match input.answer.as_str(){"allow"|"allow_lane"=>true,"reject"=>false,_=>return Err(error(StatusCode::BAD_REQUEST,"Choose allow, allow_lane or reject."))};
    let chats=app.data.lock().await.chats.iter().filter(|chat|!chat.archived).map(|chat|(chat.id.clone(),chat.project_id.clone().unwrap_or_else(||"no-project".into()))).collect::<Vec<_>>();
    let registry=app.engine.native_registry();let mut matching=Vec::new();
    for (session,project) in chats {
        if registry.get(&session).is_err(){continue;}
        let pending=super::native_sessions::pending(&registry,&session).map_err(|_|error(StatusCode::CONFLICT,"Could not load pending edits."))?;
        if let Some(item)=pending.into_iter().find(|item|item["id"]==id && item["epoch"]==input.epoch){matching.push((session,project,item));}
    }
    if matching.len()!=1{return Err(error(StatusCode::CONFLICT,"The edit request expired or changed ownership."));}
    let (session,project,item)=matching.pop().unwrap();
    let grant=if input.answer=="allow_lane" {
        if !matches!(item["tool"].as_str(),Some("write"|"edit")){return Err(error(StatusCode::BAD_REQUEST,"Allow-lane applies only to file edits."));}
        Some(super::teams::lane_edit_grant(&app,&session,&input.epoch).map_err(|reason|error(StatusCode::CONFLICT,reason))?)
    } else {None};
    let answer:super::native_sessions::EditAnswer=serde_json::from_value(json!({"approved":approved,"epoch":input.epoch})).map_err(|_|denied())?;
    let headers=internal_origin(&app)?;
    let result=super::native_sessions::edit_answer(State(Arc::clone(&app)),Path((project,session.clone(),id.clone())),headers,Json(answer)).await?;
    if let Some(mut grant)=grant {grant["request"]=json!(id);grant["approvedAt"]=json!(evidence_now());super::teams::save_lane_edit_grant(&app,&session,&grant).map_err(|_|error(StatusCode::INTERNAL_SERVER_ERROR,"This edit was approved, but the lane grant could not be saved."))?;}
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn phone_reads_only_bound_native_worktree_sessions() {
        let root=tempfile::tempdir().unwrap();let runtime=root.path().join("runtime");let project=root.path().join("project");let worktree=root.path().join("lane");
        fs::create_dir(&project).unwrap();fs::create_dir(&worktree).unwrap();
        let runner=Runner::open(&runtime,"tiller://app".into()).unwrap();let app=runner.app.clone();
        let mut desktop=HeaderMap::new();desktop.insert(header::ORIGIN,"tiller://app".parse().unwrap());
        let Json(created)=register_project(State(app.clone()),desktop,Json(RegisterProject{path:project.to_string_lossy().into(),check:None,verification_setup:None,verification_runtimes:None})).await.unwrap();
        let project_id=created["id"].as_str().unwrap().to_owned();
        let registry=app.engine.native_registry();let session=registry.create(&worktree).unwrap();registry.bind_project(&session.id,&project_id).unwrap();
        app.data.lock().await.chats.push(new_chat(session.id.clone(),Some(project_id)));
        let worker=tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await=Some(Remote{addr:"100.64.0.1:88".into(),code:None,expires:0,key:Some("fixture-key".into()),worker});
        let mut headers=HeaderMap::new();headers.insert(header::HOST,"100.64.0.1:88".parse().unwrap());headers.insert(header::ORIGIN,"http://100.64.0.1:88".parse().unwrap());headers.insert("x-tiller-phone","fixture-key".parse().unwrap());
        let Json(list)=sessions(State(Arc::downgrade(&app)),headers.clone()).await.unwrap();assert_eq!(list["sessions"][0]["id"],session.id);
        let Json(history)=session_history(State(Arc::downgrade(&app)),Path(session.id.clone()),headers.clone()).await.unwrap();assert_eq!(history["session"],session.id);
        app.data.lock().await.chats[0].project_id=Some("another-project".into());
        assert!(session_history(State(Arc::downgrade(&app)),Path(session.id),headers).await.is_err());
    }
    #[tokio::test]
    async fn phone_routes_require_paired_key_and_hide_protected_text() {
        let root=tempfile::tempdir().unwrap();
        let runner=Runner::open(root.path(),"tiller://app".into()).unwrap();
        let app=runner.app.clone();
        let worker=tokio::spawn(std::future::pending::<()>()).abort_handle();
        *app.remote.lock().await=Some(Remote{addr:"100.64.0.1:88".into(),code:None,expires:0,key:Some("fixture-key".into()),worker});
        let mut headers=HeaderMap::new();headers.insert(header::HOST,"100.64.0.1:88".parse().unwrap());headers.insert(header::ORIGIN,"http://100.64.0.1:88".parse().unwrap());
        assert!(sessions(State(Arc::downgrade(&app)),headers.clone()).await.is_err());
        headers.insert("x-tiller-phone","wrong-key".parse().unwrap());
        assert!(edits(State(Arc::downgrade(&app)),headers.clone()).await.is_err());
        headers.insert("x-tiller-phone","fixture-key".parse().unwrap());
        assert!(sessions(State(Arc::downgrade(&app)),headers.clone()).await.is_ok());
        assert!(edits(State(Arc::downgrade(&app)),headers).await.is_ok());
        let mut value=json!({"text":"api_key=01234567890123456789","nested":["ordinary"]});
        redacted(&mut value);assert_eq!(value["text"],"[private content]");assert_eq!(value["nested"][0],"ordinary");
    }
}

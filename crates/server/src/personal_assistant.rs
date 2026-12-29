//! The operator's PA selection and explicit team grants live in the Tiller profile.
use super::*;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Grant {
    pub project_id: String,
    pub team_id: String,
    pub can_message: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Config {
    pub session_id: String,
    pub teams: Vec<Grant>,
}

pub(super) fn load(app: &App) -> Result<Option<Config>, String> {
    match fs::read(app.runtime.join("personal-assistant.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| "The PA configuration is invalid".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("The PA configuration is unavailable".into()),
    }
}

pub(super) async fn get(State(app): State<Arc<App>>) -> ResultJson {
    Ok(Json(
        json!({"configuration":load(&app).map_err(|e|error(StatusCode::INTERNAL_SERVER_ERROR,e))?}),
    ))
}

/// The PA is a normal projectless Pi chat, created once on first use.
pub(super) async fn get_or_create(State(app): State<Arc<App>>, headers: HeaderMap) -> ResultJson {
    origin(&app, &headers)?;
    let _serial = app.decision_update.lock().await;
    let config = match load(&app).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))? {
        Some(config) => config,
        None => {
            if !app.engine.has_native_runtime() {
                return Err(error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "The PA needs the bundled Pi runtime.",
                ));
            }
            let Json(created) = create_chat(
                State(app.clone()),
                headers,
                Some(Json(ChatOptions::default())),
            )
            .await?;
            let id = created["id"]
                .as_str()
                .ok_or_else(|| {
                    error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "The PA chat was not created.",
                    )
                })?
                .to_owned();
            let dir = app
                .engine
                .native_registry()
                .directory(&id)
                .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
            let config = Config {
                session_id: id.clone(),
                teams: Vec::new(),
            };
            continuity::atomic(&dir.join("pa-enabled"), b"1").map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not enable the PA session.",
                )
            })?;
            continuity::atomic(
                &app.runtime.join("personal-assistant.json"),
                &serde_json::to_vec(&config).unwrap(),
            )
            .map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not save PA settings.",
                )
            })?;
            let mut data = app.data.lock().await;
            if let Some(chat) = data.chats.iter_mut().find(|chat| chat.id == id) {
                chat.title = "PA".into();
                chat.agent_kind = Some("personal_assistant".into());
            }
            persist(&app, &mut data).map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "The PA was created, but its role could not be saved.",
                )
            })?;
            config
        }
    };
    let data = app.data.lock().await;
    let chat = data
        .chats
        .iter()
        .find(|chat| chat.id == config.session_id && !chat.archived)
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "The PA chat is unavailable. Choose another PA chat.",
            )
        })?;
    Ok(Json(
        json!({"chatId":chat.id,"sessionId":config.session_id,"state":if chat.busy {"working"}else{"idle"}}),
    ))
}

pub(super) async fn set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(config): Json<Config>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _lock = app.decision_update.lock().await;
    if config.teams.len() > 256 || Uuid::parse_str(&config.session_id).is_err() {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose a valid PA session and up to 256 teams.",
        ));
    }
    let registry = app.engine.native_registry();
    let session = registry
        .get(&config.session_id)
        .map_err(|_| error(StatusCode::NOT_FOUND, "PA session not found."))?;
    let directory = registry
        .directory(&config.session_id)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid PA session."))?;
    if directory.join("team-binding.json").exists() || directory.join("allowed-tools.json").exists()
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Choose a standalone chat without a restricted agent profile.",
        ));
    }
    let data = app.data.lock().await;
    let chat = data
        .chats
        .iter()
        .find(|chat| chat.id == config.session_id && !chat.archived)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "PA chat not found."))?;
    if chat.project_id.as_ref().is_some_and(|id| {
        !data.projects.iter().any(|p| {
            &p.id == id
                && !p.archived
                && p.backup_folder.is_none()
                && FsPath::new(&p.root) == session.cwd
        })
    }) || chat.project_id.is_none() && session.cwd != app.runtime.join("no-project")
    {
        return Err(error(
            StatusCode::CONFLICT,
            "The PA chat's project binding changed.",
        ));
    }
    let store = tiller_teams::Store::open(&app.runtime.join("teams")).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Team storage is unavailable.",
        )
    })?;
    let mut unique = HashSet::new();
    for grant in &config.teams {
        if !unique.insert((&grant.project_id, &grant.team_id))
            || !data
                .projects
                .iter()
                .any(|p| p.id == grant.project_id && !p.archived && p.backup_folder.is_none())
            || store.team(&grant.project_id, &grant.team_id).is_err()
        {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Each PA grant must name a distinct team in an open project.",
            ));
        }
    }
    drop(data);
    let previous = load(&app).map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    continuity::atomic(&directory.join("pa-enabled"), b"1").map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not prepare the PA session.",
        )
    })?;
    continuity::atomic(
        &app.runtime.join("personal-assistant.json"),
        &serde_json::to_vec(&config).unwrap(),
    )
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save PA settings.",
        )
    })?;
    if let Some(old) = previous.filter(|old| old.session_id != config.session_id)
        && let Ok(dir) = registry.directory(&old.session_id)
    {
        let _ = fs::remove_file(dir.join("pa-enabled"));
    }
    Ok(Json(json!({"configuration":config})))
}

pub(super) async fn status(app: &App, session: &str) -> Result<Value, String> {
    let config = load(app)?
        .filter(|config| config.session_id == session)
        .ok_or("This chat is not the configured PA")?;
    let data = app.data.lock().await;
    if !data
        .chats
        .iter()
        .any(|chat| chat.id == session && !chat.archived)
    {
        return Err("The PA chat is unavailable".into());
    }
    let store = tiller_teams::Store::open(&app.runtime.join("teams"))
        .map_err(|_| "Team storage is unavailable")?;
    let mut teams = Vec::new();
    for (project_id, team_id) in store
        .team_keys()
        .map_err(|_| "Team storage is unavailable")?
    {
        if !data
            .projects
            .iter()
            .any(|p| p.id == project_id && !p.archived && p.backup_folder.is_none())
        {
            continue;
        }
        if let Ok(team) = store.team(&project_id, &team_id) {
            let can_message = config.teams.iter().any(|grant| {
                grant.project_id == project_id && grant.team_id == team_id && grant.can_message
            });
            teams.push(json!({"projectId":project_id,"teamId":team_id,"canMessage":can_message,
                "name":team["name"],"state":team["state"],"managerId":team["manager"]["id"],"budget":team["budget"],
                "laneCount":team["lanes"].as_array().map_or(0,Vec::len),"taskCount":team["tasks"].as_array().map_or(0,Vec::len)}));
        }
    }
    Ok(json!({"teams":teams}))
}

pub(super) async fn team_details(app: &App, session: &str, args: &Value) -> Result<Value, String> {
    status(app, session).await?;
    let project = args["projectId"].as_str().ok_or("Choose a project")?;
    let team = args["teamId"].as_str().ok_or("Choose a team")?;
    teams::access(app, project)
        .await
        .map_err(|_| "Open the project first")?;
    let board = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(project, team))
        .map_err(|_| "Team is unavailable")?;
    teams::team_status(&board, None, args)
}

/// A PA grant is a messaging relationship, never a filesystem grant.
pub(super) fn valid_mail(app: &App, manager: &str, pa: &str, key: &str, mail: &Value) -> bool {
    let Some(scope) = mail["delivery"]["paScope"].as_object() else {
        return false;
    };
    let (Some(project), Some(team)) = (
        scope.get("projectId").and_then(Value::as_str),
        scope.get("teamId").and_then(Value::as_str),
    ) else {
        return false;
    };
    let Ok(Some(config)) = load(app) else {
        return false;
    };
    if config.session_id != pa
        || !config
            .teams
            .iter()
            .any(|grant| grant.project_id == project && grant.team_id == team && grant.can_message)
        || mail["source"] != pa
        || mail["target"] != manager
        || mail["key"] != key
        || mail["delivery"]["expires_at"]
            .as_u64()
            .is_none_or(|until| until <= evidence_now())
    {
        return false;
    }
    let Ok(board) = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(project, team))
    else {
        return false;
    };
    if board["state"] != "active" || board["manager"]["id"] != manager {
        return false;
    }
    let Some(origin) = mail["origin_entry"].as_str() else {
        return false;
    };
    app.engine
        .native_registry()
        .entries(pa)
        .is_ok_and(|entries| entries.iter().any(|entry| entry["id"] == origin))
}

pub(super) async fn send(
    app: &Arc<App>,
    pa: &str,
    entry: &str,
    request: &str,
    args: &Value,
) -> Result<Value, String> {
    let _serial = app.decision_update.lock().await;
    if let Some(reason) = operations::held(app) {
        return Err(reason);
    }
    let config = load(app)?
        .filter(|c| c.session_id == pa)
        .ok_or("This chat is not the configured PA")?;
    let project = args["projectId"].as_str().ok_or("Choose a project")?;
    let team = args["teamId"].as_str().ok_or("Choose a team")?;
    let message = args["message"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 8000 && !tiller_channel::private(s))
        .ok_or("Enter a message without protected content")?;
    if chat_workflow::permission_relay(message) {
        return Err("A refused operation needs a new human decision before delegation".into());
    }
    if !config
        .teams
        .iter()
        .any(|g| g.project_id == project && g.team_id == team && g.can_message)
    {
        return Err("Messaging this team is not granted to the PA".into());
    }
    let data = app.data.lock().await;
    if !data.chats.iter().any(|c| c.id == pa && !c.archived)
        || !data
            .projects
            .iter()
            .any(|p| p.id == project && !p.archived && p.backup_folder.is_none())
    {
        return Err("The PA chat or team project is unavailable".into());
    }
    let board = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(project, team))
        .map_err(|_| "Team is unavailable")?;
    let manager = board["manager"]["id"]
        .as_str()
        .filter(|id| {
            board["state"] == "active"
                && data
                    .chats
                    .iter()
                    .any(|c| c.id == *id && !c.archived && c.project_id.as_deref() == Some(project))
        })
        .ok_or("The team manager is unavailable")?
        .to_owned();
    drop(data);
    let hash = Sha256::digest(format!("{pa}/{request}").as_bytes());
    let mut uuid = [0u8; 16];
    uuid.copy_from_slice(&hash[..16]);
    let key = format!("peer:{}", Uuid::from_bytes(uuid));
    let registry = app.engine.native_registry();
    let file = registry
        .directory(&manager)
        .map_err(|e| e.to_string())?
        .join("mail")
        .join(tiller_native_sessions::mail_filename::envelope(&key));
    if let Ok(bytes) = fs::read(&file) {
        let existing: Value =
            serde_json::from_slice(&bytes).map_err(|_| "The existing PA message is invalid")?;
        if existing["source"] != pa
            || existing["origin_entry"] != entry
            || existing["text"] != message
            || existing["delivery"]["paScope"]["teamId"] != team
            || existing["delivery"]["paScope"]["projectId"] != project
        {
            return Err("This request ID was already used for a different message".into());
        }
    } else {
        registry.enqueue_with(&manager,&key,pa,Some(entry),message,json!({"paScope":{"projectId":project,"teamId":team},"permission":"review","mode":"review","expires_at":evidence_now()+86_400_000}),false).map_err(|e|e.to_string())?;
        ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_mail","action":"PA message","id":key,"chat":pa,"entry":entry,"target":manager,"project":project,"team":team})]).map_err(|e|e.to_string())?;
    }
    drop(_serial);
    native_sessions::wake_addressed(app, &manager).await;
    Ok(json!({"status":"queued","delivery":key,"to":manager,"teamId":team,"projectId":project}))
}

pub(super) fn reply_allowed(app: &App, pa: &str, key: &str) -> bool {
    let Some(original) = key
        .strip_prefix("reply:peer:")
        .and_then(|value| Uuid::parse_str(value).ok())
        .map(|id| format!("peer:{id}"))
    else {
        return false;
    };
    let registry = app.engine.native_registry();
    let Ok(pa_dir) = registry.directory(pa) else {
        return false;
    };
    let Ok(received) = fs::read(
        pa_dir
            .join("mail")
            .join(tiller_native_sessions::mail_filename::envelope(&key)),
    ) else {
        return false;
    };
    let Ok(reply) = serde_json::from_slice::<Value>(&received) else {
        return false;
    };
    let Some(manager) = reply["source"].as_str() else {
        return false;
    };
    if reply["target"] != pa || reply["key"] != key {
        return false;
    }
    let Ok(manager_dir) = registry.directory(manager) else {
        return false;
    };
    let Ok(bytes) = fs::read(
        manager_dir
            .join("mail")
            .join(tiller_native_sessions::mail_filename::envelope(&original)),
    ) else {
        return false;
    };
    let Ok(mail) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    valid_mail(app, manager, pa, &original, &mail)
}

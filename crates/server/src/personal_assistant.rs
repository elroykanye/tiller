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
    for grant in config.teams {
        if !data
            .projects
            .iter()
            .any(|p| p.id == grant.project_id && !p.archived && p.backup_folder.is_none())
        {
            continue;
        }
        if let Ok(team) = store.team(&grant.project_id, &grant.team_id) {
            teams.push(json!({"projectId":grant.project_id,"teamId":grant.team_id,"canMessage":grant.can_message,
                "name":team["name"],"state":team["state"],"managerId":team["manager"]["id"],"budget":team["budget"],
                "laneCount":team["lanes"].as_array().map_or(0,Vec::len),"taskCount":team["tasks"].as_array().map_or(0,Vec::len)}));
        }
    }
    Ok(json!({"teams":teams}))
}

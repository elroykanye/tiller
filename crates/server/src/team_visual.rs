//! User-selected visual evidence, kept outside the project and bound to a Pi checkpoint.
use super::*;

const MAX_VISUAL: u64 = 32 * 1024 * 1024;

fn directory(app: &App, team: &str, task: &str) -> Result<PathBuf, (StatusCode, Json<Value>)> {
    let team =
        Uuid::parse_str(team).map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid team."))?;
    let task =
        Uuid::parse_str(task).map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid task."))?;
    Ok(app
        .runtime
        .join("team-visual")
        .join(team.to_string())
        .join(task.to_string()))
}

fn media(path: &str, bytes: &[u8]) -> Option<&'static str> {
    if let Some((mime, _, _)) = image_reference::visual_image_details(path, bytes) {
        return Some(mime);
    }
    let extension = FsPath::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase();
    match extension.as_str() {
        "mp4" if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" => Some("video/mp4"),
        "webm" if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) => Some("video/webm"),
        _ => None,
    }
}

fn records(app: &App, team: &str, task: &str) -> Result<Vec<Value>, (StatusCode, Json<Value>)> {
    let folder = directory(app, team, task)?;
    let files = match fs::read_dir(folder) {
        Ok(files) => files,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => {
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not read visual evidence.",
            ));
        }
    };
    let mut rows = Vec::new();
    for file in files.flatten() {
        if file.path().extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        if !fs::symlink_metadata(file.path())
            .is_ok_and(|meta| meta.is_file() && meta.len() <= 16384)
        {
            continue;
        }
        if let Ok(bytes) = fs::read(file.path())
            && let Ok(value) = serde_json::from_slice::<Value>(&bytes)
        {
            rows.push(value);
        }
    }
    Ok(rows)
}

fn evidence_bytes(folder: &FsPath, row: &Value) -> Option<Vec<u8>> {
    let id = Uuid::parse_str(row["id"].as_str()?).ok()?;
    let path = folder.join(format!("{id}.bin"));
    let metadata = fs::symlink_metadata(&path).ok()?;
    if !metadata.is_file() || metadata.len() > MAX_VISUAL {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    if bytes.len() as u64 > MAX_VISUAL || row["sha256"] != format!("{:x}", Sha256::digest(&bytes)) {
        return None;
    }
    if !media(row["filename"].as_str()?, &bytes).is_some_and(|mime| row["mime"] == mime) {
        return None;
    }
    Some(bytes)
}

pub(super) fn has_evidence(
    app: &App,
    team: &str,
    task: &Value,
) -> Result<bool, (StatusCode, Json<Value>)> {
    let id = task["id"]
        .as_str()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Task ID is missing."))?;
    let folder = directory(app, team, id)?;
    for row in records(app, team, id)? {
        if row["checkpointEntryId"] != task["checkpoint"]["entryId"]
            || row["head"] != task["checkpoint"]["commit"]
        {
            continue;
        }
        if evidence_bytes(&folder, &row).is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    entry_id: String,
    path: String,
}

pub(super) async fn attach(
    State(app): State<Arc<App>>,
    Path((project, team, task)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    teams::access(&app, &project).await?;
    let _guard = app.release_push.lock().await;
    let board = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(&project, &team))
        .map_err(|_| error(StatusCode::NOT_FOUND, "Team not found."))?;
    let item = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|item| item["id"] == task)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Task not found."))?;
    let point = &item["checkpoint"];
    if item["state"] != "ready_for_review" || point["entryId"] != input.entry_id {
        return Err(error(
            StatusCode::CONFLICT,
            "Open the current task checkpoint before attaching evidence.",
        ));
    }
    let head = point["commit"].as_str().ok_or_else(|| {
        error(
            StatusCode::CONFLICT,
            "Commit the task before attaching visual evidence.",
        )
    })?;
    let session = point["sessionId"]
        .as_str()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Task session is missing."))?;
    let registry = app.engine.native_registry();
    let native = registry
        .get(session)
        .map_err(|_| error(StatusCode::CONFLICT, "Task session is unavailable."))?;
    let target = fs::read_to_string(
        registry
            .directory(session)
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?
            .join("project-id"),
    )
    .map_err(|_| error(StatusCode::CONFLICT, "Task project is unavailable."))?;
    let root = active_working_folder(&app, &target, "").await?;
    if root != native.cwd
        || point["cwd"].as_str() != root.to_str()
        || project::revision(&root, "HEAD").await.ok().as_deref() != Some(head)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "The task folder or commit changed.",
        ));
    }
    let path = FsPath::new(&input.path);
    if !path.is_absolute() {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose an absolute screenshot or video path.",
        ));
    }
    let parent = path
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .ok_or_else(|| {
            error(
                StatusCode::BAD_REQUEST,
                "The evidence folder is unavailable.",
            )
        })?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty() && name.len() <= 255)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Invalid evidence filename."))?;
    let bytes = project::read_file(
        &parent,
        name,
        MAX_VISUAL,
        "Choose a screenshot or video under 32 MiB.",
    )
    .map_err(|reason| error(StatusCode::BAD_REQUEST, reason))?;
    let mime = media(name, &bytes).ok_or_else(|| {
        error(
            StatusCode::BAD_REQUEST,
            "Choose a PNG, JPEG, MP4 or WebM file with a matching header.",
        )
    })?;
    let folder = directory(&app, &team, &task)?;
    fs::create_dir_all(&folder).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save visual evidence.",
        )
    })?;
    if records(&app, &team, &task)?.len() >= 100 {
        return Err(error(
            StatusCode::CONFLICT,
            "This task already has 100 visual attachments.",
        ));
    }
    let id = Uuid::new_v4();
    let row = json!({"id":id,"teamId":team,"taskId":task,"checkpointEntryId":input.entry_id,"head":head,"filename":name,"mime":mime,"size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"createdAtMs":evidence_now()});
    continuity::atomic(&folder.join(format!("{id}.bin")), &bytes).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save visual evidence.",
        )
    })?;
    if continuity::atomic(
        &folder.join(format!("{id}.json")),
        &serde_json::to_vec(&row).unwrap(),
    )
    .is_err()
    {
        let _ = fs::remove_file(folder.join(format!("{id}.bin")));
        return Err(error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save the evidence receipt.",
        ));
    }
    Ok(Json(row))
}

pub(super) async fn view(
    State(app): State<Arc<App>>,
    Path((project, team, task, id)): Path<(String, String, String, String)>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    teams::access(&app, &project).await?;
    let board = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(&project, &team))
        .map_err(|_| error(StatusCode::NOT_FOUND, "Team not found."))?;
    if !board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| item["id"] == task)
    {
        return Err(error(StatusCode::NOT_FOUND, "Task not found."));
    }
    let id = Uuid::parse_str(&id)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid evidence ID."))?
        .to_string();
    let row = records(&app, &team, &task)?
        .into_iter()
        .find(|row| row["id"] == id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Evidence not found."))?;
    let bytes = evidence_bytes(&directory(&app, &team, &task)?, &row)
        .ok_or_else(|| error(StatusCode::CONFLICT, "Evidence is missing or changed."))?;
    let mime = row["mime"].as_str().unwrap_or("application/octet-stream");
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}

pub(super) async fn list(
    State(app): State<Arc<App>>,
    Path((project, team, task)): Path<(String, String, String)>,
) -> ResultJson {
    teams::access(&app, &project).await?;
    let board = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(&project, &team))
        .map_err(|_| error(StatusCode::NOT_FOUND, "Team not found."))?;
    if !board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| item["id"] == task)
    {
        return Err(error(StatusCode::NOT_FOUND, "Task not found."));
    }
    Ok(Json(json!({"evidence":records(&app,&team,&task)?})))
}

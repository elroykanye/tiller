//! A PA may propose a team; only an operator decision creates it.
use super::*;
use std::os::unix::fs::MetadataExt;

fn path(app: &App, id: &str) -> Result<PathBuf, String> {
    let id = Uuid::parse_str(id).map_err(|_| "Invalid recommendation ID")?;
    Ok(app
        .runtime
        .join("pa-recommendations")
        .join(format!("{id}.json")))
}
fn read(app: &App, id: &str) -> Result<Value, String> {
    serde_json::from_slice(&fs::read(path(app, id)?).map_err(|_| "Recommendation not found")?)
        .map_err(|_| "Invalid recommendation".into())
}

pub(super) fn decision_allowed(app: &App, session: &str, key: &str) -> bool {
    let Some(id) = key
        .strip_prefix("pa-decision:")
        .and_then(|s| Uuid::parse_str(s).ok())
    else {
        return false;
    };
    let Ok(row) = read(app, &id.to_string()) else {
        return false;
    };
    if row["sessionId"] != session
        || !matches!(row["status"].as_str(), Some("approved" | "rejected"))
    {
        return false;
    }
    let Ok(Some(config)) = personal_assistant::load(app) else {
        return false;
    };
    if config.session_id != session {
        return false;
    }
    let registry = app.engine.native_registry();
    let Ok(dir) = registry.directory(session) else {
        return false;
    };
    let Ok(bytes) = fs::read(
        dir.join("mail")
            .join(tiller_native_sessions::mail_filename::envelope(&key)),
    ) else {
        return false;
    };
    let Ok(mail) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    mail["source"] == "service"
        && mail["target"] == session
        && mail["key"] == key
        && mail["delivery"]["paDecision"] == id.to_string()
        && mail["delivery"]["status"] == row["status"]
}

async fn notify_decision(app: &Arc<App>, row: &Value) -> Result<(), String> {
    let session = row["sessionId"].as_str().ok_or("PA session is missing")?;
    let id = row["id"].as_str().ok_or("Recommendation ID is missing")?;
    let status = row["status"]
        .as_str()
        .filter(|s| matches!(*s, "approved" | "rejected"))
        .ok_or("Recommendation is undecided")?;
    let message = if status == "approved" {
        format!(
            "Team recommendation was approved. Team ID: {}.",
            row["teamId"].as_str().unwrap_or("unavailable")
        )
    } else {
        "Team recommendation was rejected.".into()
    };
    app.engine
        .native_registry()
        .enqueue_with(
            session,
            &format!("pa-decision:{id}"),
            "service",
            row["entryId"].as_str(),
            &message,
            json!({"paDecision":id,"status":status}),
            false,
        )
        .map_err(|e| e.to_string())?;
    native_sessions::wake_addressed(app, session).await;
    Ok(())
}
pub(super) async fn templates(app: &App, session: &str, args: &Value) -> Result<Value, String> {
    personal_assistant::status(app, session).await?;
    let project = args["projectId"].as_str().ok_or("Choose a project")?;
    teams::access(app, project)
        .await
        .map_err(|_| "Open the project first")?;
    let snapshot = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.snapshot(project))
        .map_err(|_| "Team templates are unavailable")?;
    Ok(json!({"projectId":project,"templates":snapshot["templates"]}))
}
pub(super) async fn propose(
    app: &App,
    session: &str,
    entry: &str,
    request: &str,
    args: &Value,
) -> Result<Value, String> {
    let _guard = app.decision_update.lock().await;
    personal_assistant::status(app, session).await?;
    let project = args["projectId"].as_str().ok_or("Choose a project")?;
    teams::access(app, project)
        .await
        .map_err(|_| "Open the project first")?;
    let reason = args["reason"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 4000 && !tiller_channel::private(s))
        .ok_or("Explain the recommendation without protected content")?;
    let spec: tiller_teams::TeamSpec = serde_json::from_value(args["spec"].clone())
        .map_err(|_| "Provide a complete team specification from a template")?;
    spec.validate()?;
    if serde_json::to_vec(&spec).map_err(|e| e.to_string())?.len() > 65536
        || tiller_channel::private(&args["spec"].to_string())
    {
        return Err("The team specification is too large or contains protected content".into());
    }
    let hash = Sha256::digest(format!("{session}/{request}").as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&hash[..16]);
    let id = Uuid::from_bytes(bytes).to_string();
    let file = path(app, &id)?;
    if file.exists() {
        let old = read(app, &id)?;
        if old["sessionId"] != session
            || old["entryId"] != entry
            || old["projectId"] != project
            || old["reason"] != reason
            || old["spec"] != args["spec"]
        {
            return Err("This request ID was already used for another recommendation".into());
        }
        return Ok(old);
    }
    let row = json!({"id":id,"sessionId":session,"entryId":entry,"projectId":project,"reason":reason,"spec":args["spec"],"status":"pending","recommended":"approve","createdAtMs":evidence_now()});
    continuity::atomic(&file, &serde_json::to_vec(&row).unwrap())
        .map_err(|_| "Could not save the recommendation")?;
    Ok(row)
}
pub(super) async fn list(State(app): State<Arc<App>>) -> ResultJson {
    let folder = app.runtime.join("pa-recommendations");
    let mut rows = Vec::new();
    if let Ok(files) = fs::read_dir(folder) {
        for file in files.flatten().take(512) {
            if file.path().extension().and_then(|v| v.to_str()) != Some("json") {
                continue;
            }
            if let Ok(bytes) = fs::read(file.path())
                && bytes.len() <= 131072
                && let Ok(row) = serde_json::from_slice::<Value>(&bytes)
            {
                rows.push(row);
            }
        }
    }
    Ok(Json(json!({"recommendations":rows})))
}

pub(super) fn project_records(app: &App, project: &str) -> io::Result<Vec<Value>> {
    let dir = app.runtime.join("pa-recommendations");
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut rows = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.path().extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if !entry.file_type()?.is_file() {
            return Err(io::Error::other("Invalid PA recommendation record"));
        }
        let meta = entry.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 || meta.len() > 131072 {
            return Err(io::Error::other("Invalid PA recommendation record"));
        }
        let row: Value = serde_json::from_slice(&fs::read(entry.path())?)?;
        if row["projectId"] == project {
            rows.push(row);
        }
    }
    rows.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(rows)
}

pub(super) async fn inbox(State(app): State<Arc<App>>) -> ResultJson {
    let Json(rows) = list(State(app)).await?;
    let items=rows["recommendations"].as_array().into_iter().flatten().filter(|row|row["status"]=="pending").map(|row|json!({
        "id":row["id"],"kind":"new_team","title":format!("Create {}?",row["spec"]["name"].as_str().unwrap_or("team")),
        "proposed":row["reason"],"recommendation":"Approve the proposed team if its settings match your intent.",
        "choices":[{"id":"approve","label":"Create team"},{"id":"reject","label":"Do not create"}],
        "spec":row["spec"],"projectId":row["projectId"],"sessionId":row["sessionId"],"entryId":row["entryId"]
    })).collect::<Vec<_>>();
    Ok(Json(json!({"items":items})))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Choice {
    choice_id: String,
}
pub(super) async fn choose(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(choice): Json<Choice>,
) -> ResultJson {
    let approved = match choice.choice_id.as_str() {
        "approve" => true,
        "reject" => false,
        _ => return Err(error(StatusCode::BAD_REQUEST, "Choose approve or reject.")),
    };
    decide(State(app), Path(id), headers, Json(Decision { approved })).await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Decision {
    approved: bool,
}
pub(super) async fn decide(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(decision): Json<Decision>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.decision_update.lock().await;
    let mut row = read(&app, &id).map_err(|e| error(StatusCode::NOT_FOUND, e))?;
    if row["status"] != "pending" {
        if (row["status"] == "approved") == decision.approved {
            notify_decision(&app, &row)
                .await
                .map_err(|e| error(StatusCode::CONFLICT, e))?;
            return Ok(Json(row));
        }
        return Err(error(
            StatusCode::CONFLICT,
            "This recommendation was already decided.",
        ));
    }
    let pa = row["sessionId"]
        .as_str()
        .ok_or_else(|| error(StatusCode::CONFLICT, "PA session is missing."))?;
    if !personal_assistant::load(&app)
        .map_err(|e| error(StatusCode::CONFLICT, e))?
        .is_some_and(|c| c.session_id == pa)
    {
        return Err(error(StatusCode::CONFLICT, "The PA configuration changed."));
    }
    if decision.approved {
        let project = row["projectId"]
            .as_str()
            .ok_or_else(|| error(StatusCode::CONFLICT, "Project is missing."))?
            .to_owned();
        let request = tiller_teams::Request {
            request_id: format!("pa-recommendation-{id}"),
            team_id: None,
            revision: None,
            command: json!({"kind":"create","spec":row["spec"]}),
        };
        let Json(receipt) =
            teams::command(State(app.clone()), Path(project), headers, Json(request)).await?;
        row["teamId"] = receipt["teamId"].clone();
        row["status"] = json!("approved");
    } else {
        row["status"] = json!("rejected");
    }
    row["decidedAtMs"] = json!(evidence_now());
    continuity::atomic(
        &path(&app, &id).map_err(|e| error(StatusCode::BAD_REQUEST, e))?,
        &serde_json::to_vec(&row).unwrap(),
    )
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save the decision.",
        )
    })?;
    notify_decision(&app, &row)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    Ok(Json(row))
}

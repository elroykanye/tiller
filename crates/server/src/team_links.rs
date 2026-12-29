//! Explicit, directed manager-to-manager message grants.
use super::*;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Link {
    from_project_id: String,
    from_team_id: String,
    to_project_id: String,
    to_team_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    links: Vec<Link>,
}

fn load(app: &App) -> Result<Vec<Link>, String> {
    match fs::read(app.runtime.join("team-links.json")) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "Invalid manager link configuration".into())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("Manager link configuration is unavailable".into()),
    }
}
fn board(app: &App, project: &str, team: &str) -> Result<Value, String> {
    tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|store| store.team(project, team))
        .map_err(|_| "Team is unavailable".into())
}
pub(super) async fn get(State(app): State<Arc<App>>) -> ResultJson {
    Ok(Json(
        json!({"links":load(&app).map_err(|e|error(StatusCode::INTERNAL_SERVER_ERROR,e))?}),
    ))
}
pub(super) async fn set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _lock = app.decision_update.lock().await;
    if input.links.len() > 256 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose no more than 256 manager links.",
        ));
    }
    let data = app.data.lock().await;
    let mut unique = HashSet::new();
    let mut managers = HashSet::new();
    for link in &input.links {
        if !unique.insert(link.clone())
            || (link.from_project_id == link.to_project_id && link.from_team_id == link.to_team_id)
            || ![&link.from_project_id, &link.to_project_id]
                .iter()
                .all(|id| {
                    data.projects
                        .iter()
                        .any(|p| &p.id == *id && !p.archived && p.backup_folder.is_none())
                })
        {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Each link must connect two distinct teams in open projects.",
            ));
        }
        let source = board(&app, &link.from_project_id, &link.from_team_id)
            .map_err(|e| error(StatusCode::BAD_REQUEST, e))?;
        board(&app, &link.to_project_id, &link.to_team_id)
            .map_err(|e| error(StatusCode::BAD_REQUEST, e))?;
        let manager = source["manager"]["id"].as_str().ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "Wait for the source manager to start.",
            )
        })?;
        managers.insert(manager.to_owned());
    }
    drop(data);
    // Existing manager sessions have a persistent allowed-tools profile.
    for manager in managers {
        let dir = app
            .engine
            .native_registry()
            .directory(&manager)
            .map_err(|_| error(StatusCode::CONFLICT, "Manager session is unavailable."))?;
        let path = dir.join("allowed-tools.json");
        let mut tools: Vec<String> = serde_json::from_slice(
            &fs::read(&path)
                .map_err(|_| error(StatusCode::CONFLICT, "Manager policy is unavailable."))?,
        )
        .map_err(|_| error(StatusCode::CONFLICT, "Manager policy is invalid."))?;
        if !tools.iter().any(|tool| tool == "team_contact") {
            tools.push("team_contact".into());
            continuity::atomic(&path, &serde_json::to_vec(&tools).unwrap()).map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not update manager tool policy.",
                )
            })?;
        }
    }
    continuity::atomic(
        &app.runtime.join("team-links.json"),
        &serde_json::to_vec(&input.links).unwrap(),
    )
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save manager links.",
        )
    })?;
    Ok(Json(json!({"links":input.links})))
}

pub(super) fn valid_mail(app: &App, receiver: &str, sender: &str, key: &str, mail: &Value) -> bool {
    let Ok(link) = serde_json::from_value::<Link>(mail["delivery"]["managerLink"].clone()) else {
        return false;
    };
    if !load(app).is_ok_and(|links| links.contains(&link))
        || mail["source"] != sender
        || mail["target"] != receiver
        || mail["key"] != key
        || mail["delivery"]["expires_at"]
            .as_u64()
            .is_none_or(|until| until <= evidence_now())
    {
        return false;
    }
    let (Ok(from), Ok(to)) = (
        board(app, &link.from_project_id, &link.from_team_id),
        board(app, &link.to_project_id, &link.to_team_id),
    ) else {
        return false;
    };
    if from["state"] != "active"
        || to["state"] != "active"
        || from["manager"]["id"] != sender
        || to["manager"]["id"] != receiver
    {
        return false;
    }
    let Some(origin) = mail["origin_entry"].as_str() else {
        return false;
    };
    app.engine
        .native_registry()
        .entries(sender)
        .is_ok_and(|rows| rows.iter().any(|row| row["id"] == origin))
}

pub(super) async fn send(
    app: &Arc<App>,
    project: &str,
    team: &str,
    sender: &str,
    entry: &str,
    request: &str,
    args: &Value,
) -> Result<Value, String> {
    let _lock = app.decision_update.lock().await;
    if let Some(reason) = operations::held(app) {
        return Err(reason);
    }
    let link = Link {
        from_project_id: project.into(),
        from_team_id: team.into(),
        to_project_id: args["projectId"]
            .as_str()
            .ok_or("Choose a destination project")?
            .into(),
        to_team_id: args["teamId"]
            .as_str()
            .ok_or("Choose a destination team")?
            .into(),
    };
    if !load(app)?.contains(&link) {
        return Err("This manager-to-manager link is not enabled".into());
    }
    let body = args["message"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 8000 && !tiller_channel::private(s))
        .ok_or("Enter a message without protected content")?;
    if chat_workflow::permission_relay(body) {
        return Err("A refused operation needs a new human decision before delegation".into());
    }
    let source = board(app, project, team)?;
    let target = board(app, &link.to_project_id, &link.to_team_id)?;
    let receiver = target["manager"]["id"]
        .as_str()
        .filter(|_| {
            target["state"] == "active"
                && source["state"] == "active"
                && source["manager"]["id"] == sender
        })
        .ok_or("A team manager is unavailable")?
        .to_owned();
    let data = app.data.lock().await;
    if !data
        .projects
        .iter()
        .any(|p| p.id == link.to_project_id && !p.archived && p.backup_folder.is_none())
        || !data.chats.iter().any(|c| {
            c.id == receiver && !c.archived && c.project_id.as_deref() == Some(&link.to_project_id)
        })
    {
        return Err("The destination manager or project is unavailable".into());
    }
    drop(data);
    let hash = Sha256::digest(format!("{sender}/{request}").as_bytes());
    let mut uuid = [0; 16];
    uuid.copy_from_slice(&hash[..16]);
    let key = format!("peer:{}", Uuid::from_bytes(uuid));
    let registry = app.engine.native_registry();
    let path = registry
        .directory(&receiver)
        .map_err(|e| e.to_string())?
        .join("mail")
        .join(tiller_native_sessions::mail_filename::envelope(&key));
    if let Ok(bytes) = fs::read(&path) {
        let row: Value =
            serde_json::from_slice(&bytes).map_err(|_| "Invalid existing manager message")?;
        if row["source"] != sender
            || row["origin_entry"] != entry
            || row["text"] != body
            || row["delivery"]["managerLink"] != json!(link)
        {
            return Err("This request ID was already used for a different message".into());
        }
    } else {
        registry.enqueue_with(&receiver,&key,sender,Some(entry),body,json!({"managerLink":link,"permission":"review","mode":"review","expires_at":evidence_now()+86_400_000}),false).map_err(|e|e.to_string())?;
        ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_mail","action":"manager message","id":key,"chat":sender,"entry":entry,"target":receiver,"project":project,"team":team})]).map_err(|e|e.to_string())?;
    }
    drop(_lock);
    native_sessions::wake_addressed(app, &receiver).await;
    Ok(json!({"status":"queued","delivery":key,"to":receiver}))
}

pub(super) fn reply_valid(app: &App, recipient: &str, key: &str) -> Option<bool> {
    let id = key
        .strip_prefix("reply:peer:")
        .and_then(|s| Uuid::parse_str(s).ok())?;
    let registry = app.engine.native_registry();
    let Some(reply) = registry
        .directory(recipient)
        .ok()
        .and_then(|dir| {
            fs::read(
                dir.join("mail")
                    .join(tiller_native_sessions::mail_filename::envelope(&key)),
            )
            .ok()
        })
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return Some(false);
    };
    let Some(sender) = reply["source"].as_str() else {
        return Some(false);
    };
    let original = format!("peer:{id}");
    let Some(mail) = registry
        .directory(sender)
        .ok()
        .and_then(|dir| {
            fs::read(
                dir.join("mail")
                    .join(tiller_native_sessions::mail_filename::envelope(&original)),
            )
            .ok()
        })
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    else {
        return Some(false);
    };
    if !mail["delivery"]["managerLink"].is_object() {
        return None;
    }
    Some(
        reply["target"] == recipient
            && reply["key"] == key
            && valid_mail(app, sender, recipient, &original, &mail),
    )
}

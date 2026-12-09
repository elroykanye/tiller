use super::*;
use std::io::Write;
use tiller_channel::{Channel, Letter};

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Worker {
    name: String,
    assignment: String,
    deadline: String,
    checkpoint: String,
}
#[derive(Default, Serialize, Deserialize)]
struct StateFile {
    seen: String,
    workers: BTreeMap<String, Worker>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Inbox,
    Read {
        id: String,
    },
    Reply {
        to: String,
        kind: String,
        ticket: String,
        text: String,
    },
    Worker {
        worker: Worker,
    },
}

pub(super) fn ledger_deadlines(root: &FsPath, project: &str) -> io::Result<Vec<Worker>> {
    Ok(roster(root, project)?
        .into_iter()
        .filter(|w| !w.deadline.trim().is_empty())
        .collect())
}
pub(super) fn roster(root: &FsPath, project: &str) -> io::Result<Vec<Worker>> {
    let path = root
        .join("external-mail")
        .join(format!("{:x}", Sha256::digest(project.as_bytes())))
        .join("mail.json");
    match fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice::<StateFile>(&bytes)?
            .workers
            .into_values()
            .collect()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

fn operate(root: PathBuf, folder: PathBuf, action: Action) -> io::Result<Value> {
    fs::create_dir_all(&folder)?;
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(folder.join("mail.lock"))?;
    lock.lock()?;
    let path = folder.join("mail.json");
    let mut state: StateFile = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => StateFile::default(),
        Err(e) => return Err(e),
    };
    let channel = match Channel::project(&root, matches!(action, Action::Reply { .. })) {
        Ok(v) => Some(v),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    if let Action::Reply {
        to,
        kind,
        ticket,
        text,
    } = &action
    {
        channel
            .as_ref()
            .ok_or_else(|| io::Error::other("Channel unavailable"))?
            .send(&Letter {
                from: "MGR".into(),
                to: to.clone(),
                kind: kind.clone(),
                ticket: ticket.clone(),
                text: text.clone(),
            })?;
    }
    let entries = channel
        .as_ref()
        .map(|c| c.inbox("MGR"))
        .transpose()?
        .unwrap_or_default();
    let changed = match action {
        Action::Read { id } => {
            if !entries.iter().any(|e| e.id == id) {
                return Err(io::Error::other(
                    "Refresh the mailbox before marking it read.",
                ));
            }
            if id > state.seen {
                state.seen = id;
                true
            } else {
                false
            }
        }
        Action::Worker { worker } => {
            if !["W1", "W2", "W3", "Reviewer"].contains(&worker.name.as_str())
                || [&worker.assignment, &worker.deadline, &worker.checkpoint]
                    .iter()
                    .any(|s| {
                        s.len() > 700
                            || s.chars().any(char::is_control)
                            || tiller_channel::private(s)
                    })
            {
                return Err(io::Error::other("Invalid worker or roster field."));
            }
            state.workers.insert(worker.name.clone(), worker);
            true
        }
        _ => false,
    };
    if changed {
        let mut file = tempfile::NamedTempFile::new_in(&folder)?;
        serde_json::to_writer(&mut file, &state)?;
        file.flush()?;
        file.as_file().sync_all()?;
        file.persist(path)?;
    }
    Ok(
        json!({"entries":entries,"seen":state.seen,"workers":state.workers,"folder":channel.map(|c|c.relative_path).unwrap_or(".tiller/channel")}),
    )
}

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let project = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == id && !c.archived && c.role == tiller_core::SessionRole::Manager)
        .and_then(|c| c.project_id.clone())
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "Use a manager chat in an open project.",
            )
        })?;
    let root = super::pi_runtime::project_root(&app, &project).await?;
    let folder = app
        .runtime
        .join("external-mail")
        .join(format!("{:x}", Sha256::digest(project.as_bytes())));
    let audit = match &action {
        Action::Inbox => None,
        Action::Worker { worker } => Some(("external worker", "updated", worker.name.clone())),
        Action::Read { id } => Some(("external mail", "read", id.clone())),
        Action::Reply { ticket, .. } => Some(("external mail", "replied", ticket.clone())),
    };
    let result = tokio::task::spawn_blocking(move || operate(root, folder, action))
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Mailbox operation interrupted.",
            )
        })?
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    if let Some((entity, change, key)) = audit {
        ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":entity,"action":change,"id":key,"project":project,"chat":id})])
            .map_err(|e|error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))?;
    }
    Ok(Json(result))
}

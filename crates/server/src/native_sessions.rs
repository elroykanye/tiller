use super::*;
use std::ffi::OsString;
use tiller_native_sessions::Registry;
#[cfg(windows)]
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

pub(super) async fn list(State(app): State<Arc<App>>, Path(pid): Path<String>) -> ResultJson {
    let cwd = project_root(&app, &pid).await?;
    let registry = Registry::at(&app.runtime);
    let sessions = if pid == "no-project" && !cwd.is_dir() {
        Vec::new()
    } else {
        registry.list(&cwd).map_err(native_error)?
    };
    Ok(Json(json!({"version":1,"sessions":sessions})))
}

fn native_error(e: io::Error) -> (StatusCode, Json<Value>) {
    error(
        if e.kind() == io::ErrorKind::NotFound {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::CONFLICT
        },
        e.to_string(),
    )
}

async fn project_root(app: &App, pid: &str) -> Result<PathBuf, (StatusCode, Json<Value>)> {
    if pid == "no-project" {
        return Ok(app.runtime.join("no-project"));
    }
    app.data
        .lock()
        .await
        .projects
        .iter()
        .find(|p| p.id == pid)
        .map(|p| PathBuf::from(&p.root))
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Project not found."))
}

async fn registry_for(
    app: &App,
    pid: &str,
    id: &str,
) -> Result<Registry, (StatusCode, Json<Value>)> {
    let cwd = project_root(app, pid).await?;
    let registry = Registry::at(&app.runtime);
    if registry.get(id).map_err(native_error)?.cwd != cwd {
        let bound = registry
            .directory(id)
            .ok()
            .and_then(|dir| fs::read_to_string(dir.join("project-id")).ok())
            .is_some_and(|project| project == pid);
        let member =
            app.data.lock().await.chats.iter().any(|chat| {
                chat.id == id && !chat.archived && chat.project_id.as_deref() == Some(pid)
            });
        if !bound || !member {
            return Err(error(
                StatusCode::NOT_FOUND,
                "Session belongs to another project.",
            ));
        }
    }
    Ok(registry)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum NativeHistoryAction {
    Tree {
        #[serde(default)]
        retained_offset: u32,
    },
    Label {
        entry: String,
        label: String,
    },
}

pub(super) async fn history(
    State(app): State<Arc<App>>,
    Path((project, session)): Path<(String, String)>,
    headers: HeaderMap,
    Json(action): Json<NativeHistoryAction>,
) -> ResultJson {
    origin(&app, &headers)?;
    registry_for(&app, &project, &session).await?;
    let cwd = super::pi_runtime::project_root(&app, &project).await?;
    let operation = match action {
        NativeHistoryAction::Tree { retained_offset } => {
            json!({"action":"tree","retained_offset":retained_offset})
        }
        NativeHistoryAction::Label { entry, label }
            if !entry.is_empty()
                && entry.len() <= 80
                && entry
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
                && label.len() <= 300
                && !label.chars().any(char::is_control) =>
        {
            json!({"action":"label","entry":entry,"label":label.trim()})
        }
        _ => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Choose a Pi history entry and a short checkpoint label.",
            ));
        }
    };
    app.engine
        .session_history(&cwd, &session, operation)
        .await
        .map(Json)
        .map_err(|message| error(StatusCode::CONFLICT, message))
}

#[derive(Deserialize)]
pub(super) struct Cursor {
    pub(super) revision: Option<String>,
    pub(super) entry: Option<String>,
}

pub(super) fn live_input_receipts(
    entries: &[Value],
    session: &str,
    owner: Option<&Value>,
) -> Vec<Value> {
    let mut receipts = Vec::new();
    let mut outcomes = std::collections::HashMap::new();
    for entry in entries {
        match (entry["type"].as_str(), entry["customType"].as_str()) {
            (Some("custom"), Some("tiller.live-input")) if entry["data"]["session"] == session => {
                receipts.push(&entry["data"]);
            }
            (Some("message"), _) if entry["message"]["role"] == "user" => {
                if let Some(id) = entry["message"]["tillerInputId"].as_str() {
                    outcomes.insert(id, "consumed");
                }
            }
            (Some("custom"), Some("tiller.live-input-interrupted")) => {
                for id in entry["data"]["ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    outcomes.entry(id).or_insert("interrupted");
                }
            }
            _ => (),
        }
    }
    receipts.into_iter().filter_map(|receipt| {
        let id = receipt["id"].as_str()?;
        let active = owner.is_some_and(|owner| owner["busy"] == true && owner["epoch"] == receipt["epoch"]);
        let status = outcomes.get(id).copied().unwrap_or(if active {"queued"} else {"interrupted"});
        Some(json!({"id":id,"text":receipt["text"],"action":receipt["action"],"status":status,"epoch":receipt["epoch"]}))
    }).collect()
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum SessionInput {
    Send { text: String, request_id: String },
    Steer { text: String, request_id: String },
    FollowUp { text: String, request_id: String },
}

pub(super) async fn input(
    State(app): State<Arc<App>>,
    Path((pid, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<SessionInput>,
) -> ResultJson {
    origin(&app, &headers)?;
    registry_for(&app, &pid, &id).await?;
    let live = match input {
        SessionInput::Send { text, request_id } => {
            let model = app
                .data
                .lock()
                .await
                .chats
                .iter()
                .find(|c| c.id == id)
                .ok_or_else(|| error(StatusCode::NOT_FOUND, "Chat not found"))?
                .model
                .clone();
            return super::send(
                State(app),
                Path(id),
                headers,
                Json(Input {
                    text,
                    chat_model: model.clone(),
                    run_model: model,
                    auto: false,
                    manual: false,
                    mode: None,
                    review_model: None,
                    references: Vec::new(),
                    request_id: Some(request_id),
                    resume_live_input: false,
                    delivery: None,
                    context_version: None,
                    recovery_run_id: None,
                }),
            )
            .await;
        }
        SessionInput::Steer { text, request_id } => pi_runtime::ChatLiveInput::Steer {
            text,
            request_id: Some(request_id),
        },
        SessionInput::FollowUp { text, request_id } => pi_runtime::ChatLiveInput::FollowUp {
            text,
            request_id: Some(request_id),
        },
    };
    pi_runtime::chat_input(State(app), Path(id), headers, Json(live)).await
}

fn conversation_context(
    registry: &Registry,
    id: &str,
    owner: Option<&Value>,
) -> io::Result<Option<Value>> {
    if let Some(owner) = owner {
        return Ok(owner["context"].as_object().map(|context| json!({
            "source": "live", "tokens": context.get("tokens"), "window": context.get("window"),
            "percent": context.get("percent"), "model": owner["model"], "at": owner["updated_ms"]
        })));
    }
    let file = match fs::File::open(registry.directory(id)?.join("context-usage.json")) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let sample: Value = serde_json::from_reader(file)?;
    Ok(Some(json!({
        "source": "last_settled", "tokens": sample["tokens"], "window": sample["window"],
        "percent": sample["percent"], "model": sample["model"], "at": sample["at"]
    })))
}

/// Report bounded recovery facts without exposing message contents or nonce values.
fn mail_recovery_status(
    registry: &Registry,
    id: &str,
    owner: Option<&Value>,
) -> io::Result<Option<Value>> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let directory = registry.directory(id)?.join("mail").join("recovery");
    let team_bound = match fs::symlink_metadata(registry.directory(id)?.join("team-binding.json")) {
        Ok(_) => true,
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(error),
    };
    let entries = match fs::read_dir(&directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut admissions = 0usize;
    let mut unknown = 0usize;
    let mut active = 0usize;
    let mut settlements = 0usize;
    let mut no_redelivery = 0usize;
    let mut later_evidence = 0usize;
    let mut unknown_deliveries = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.ends_with(".json") {
            continue;
        }
        if name.starts_with("settlement-") {
            let confirmed = (|| -> Option<bool> {
                let saved: Value =
                    serde_json::from_reader(fs::File::open(entry.path()).ok()?.take(1024 * 1024))
                        .ok()?;
                let request = saved["request"].as_str()?;
                if saved["version"] != 1
                    || saved["session"] != id
                    || name != format!("settlement-{:x}.json", Sha256::digest(request.as_bytes()))
                {
                    return None;
                }
                let path = directory.join(format!(
                    "completed-{:x}.json",
                    Sha256::digest(request.as_bytes())
                ));
                let done: Value =
                    serde_json::from_reader(fs::File::open(path).ok()?.take(1024 * 1024)).ok()?;
                Some(
                    done["version"] == 1
                        && done["session"] == id
                        && done["request"] == request
                        && done["key"] == saved["key"]
                        && done["nonce"] == saved["nonce"],
                )
            })()
            .unwrap_or(false);
            if !confirmed {
                settlements += 1;
            }
            continue;
        }
        if !name.starts_with("admission-") {
            continue;
        }
        admissions += 1;
        let admission = entry
            .file_type()
            .ok()
            .filter(|kind| kind.is_file())
            .and_then(|_| fs::File::open(entry.path()).ok())
            .and_then(|file| {
                let mut bytes = Vec::new();
                file.take(4097).read_to_end(&mut bytes).ok()?;
                Some(bytes)
            })
            .filter(|bytes| bytes.len() <= 4096)
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
        let valid = admission.as_ref().is_some_and(|item| {
            item["session"] == id
                && item["nonce"]
                    .as_str()
                    .is_some_and(|nonce| !nonce.is_empty())
                && item["key"].as_str().is_some_and(|key| {
                    name == format!("admission-{:x}.json", Sha256::digest(key.as_bytes()))
                })
        });
        if valid
            && let Some(key) = admission.as_ref().and_then(|item| item["key"].as_str())
            && registry.no_redelivery(id, key)?
        {
            no_redelivery += 1;
            let received = directory
                .parent()
                .unwrap()
                .join(tiller_native_sessions::mail_filename::receipt(&key));
            let observed = directory.join(format!(
                "observed-{:x}.json",
                Sha256::digest(key.as_bytes())
            ));
            for path in [received, observed] {
                match fs::symlink_metadata(path) {
                    Ok(_) => {
                        later_evidence += 1;
                        break;
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            continue;
        }
        let uncertain = admission
            .as_ref()
            .and_then(|item| item["key"].as_str())
            .map(|key| {
                let path = directory.join(format!(
                    "uncertain-{:x}.json",
                    Sha256::digest(key.as_bytes())
                ));
                match fs::File::open(path) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => false,
                    // Any existing or unreadable marker requires inspection.
                    _ => true,
                }
            })
            .unwrap_or(true);
        let claim_needs_decision = admission
            .as_ref()
            .and_then(|item| item["key"].as_str())
            .and_then(|key| key.strip_prefix("peer:").map(|claim| (key, claim)))
            .filter(|(_, claim)| Uuid::parse_str(claim).is_ok())
            .is_some_and(|(key, claim)| {
                let proof = directory
                    .parent()
                    .and_then(|mail| mail.parent())
                    .is_some_and(|session| {
                        session.join(format!("claim-cleanup-{claim}.json")).exists()
                    });
                let _ = key;
                proof
            });
        let matched = !claim_needs_decision
            && admission
                .as_ref()
                .and_then(|item| {
                    let key = item["key"].as_str()?;
                    let nonce = item["nonce"].as_str()?;
                    if item["session"] != id
                        || name != format!("admission-{:x}.json", Sha256::digest(key.as_bytes()))
                    {
                        return None;
                    }
                    let observed = directory.join(format!(
                        "observed-{:x}.json",
                        Sha256::digest(key.as_bytes())
                    ));
                    let mut bytes = Vec::new();
                    fs::File::open(observed)
                        .ok()?
                        .take(4097)
                        .read_to_end(&mut bytes)
                        .ok()?;
                    if bytes.len() > 4096 {
                        return None;
                    }
                    let value: Value = serde_json::from_slice(&bytes).ok()?;
                    Some(
                        value["session"] == id
                            && value["key"] == key
                            && value["nonce"] == nonce
                            && value["operationId"]
                                .as_str()
                                .is_some_and(|operation| !operation.is_empty()),
                    )
                })
                .unwrap_or(false);
        if !matched {
            if valid
                && !uncertain
                && admission
                    .as_ref()
                    .and_then(|item| item["epoch"].as_str())
                    .is_some_and(|epoch| {
                        owner.and_then(|writer| writer["epoch"].as_str()) == Some(epoch)
                            && admission
                                .as_ref()
                                .and_then(|item| item["at"].as_u64())
                                .is_some_and(|at| {
                                    let now = evidence_now();
                                    at <= now && now - at < 30_000
                                })
                    })
            {
                active += 1;
            } else {
                unknown += 1;
                if valid
                    && unknown_deliveries.len() < 10
                    && let Some(key) = admission.as_ref().and_then(|item| item["key"].as_str())
                    && key.len() <= 180
                    && key.bytes().all(|byte| {
                        byte.is_ascii_alphanumeric() || b"-_: .".contains(&byte) && byte != b' '
                    })
                {
                    let path = directory
                        .parent()
                        .unwrap()
                        .join(tiller_native_sessions::mail_filename::envelope(&key));
                    let source = fs::File::open(path)
                        .ok()
                        .and_then(|file| {
                            let mut bytes = Vec::new();
                            file.take(4097).read_to_end(&mut bytes).ok()?;
                            if bytes.len() > 4096 {
                                return None;
                            }
                            serde_json::from_slice::<Value>(&bytes).ok()
                        })
                        .and_then(|value| {
                            if value["key"] != key || value["target"] != id {
                                return None;
                            }
                            value["source"]
                                .as_str()
                                .filter(|source| {
                                    source.len() <= 180 && !source.chars().any(char::is_control)
                                })
                                .map(str::to_owned)
                        });
                    let nonce = admission
                        .as_ref()
                        .and_then(|item| item["nonce"].as_str())
                        .filter(|nonce| {
                            Uuid::parse_str(nonce).is_ok_and(|value| value.to_string() == *nonce)
                        });
                    let supported = !team_bound
                        || key.starts_with("team-letter-")
                        || key.starts_with("team-decision-")
                        || claim_needs_decision;
                    unknown_deliveries.push(json!({"key":key,"source":source,"nonce":nonce,"canDecide":supported && nonce.is_some()}));
                }
            }
        }
    }
    if admissions == 0 && settlements == 0 {
        return Ok(None);
    }
    Ok(Some(
        json!({"pendingAdmissions":admissions,"activeAdmissions":active,"unknownAdmissions":unknown,"noRedeliveryDecisions":no_redelivery,"laterEvidence":later_evidence,"pendingSettlements":settlements,"unknownDeliveries":unknown_deliveries}),
    ))
}

pub(super) async fn inspect(
    State(app): State<Arc<App>>,
    Path((pid, id)): Path<(String, String)>,
    Query(cursor): Query<Cursor>,
) -> ResultJson {
    let registry = registry_for(&app, &pid, &id).await?;
    let (stop_turn_id, unknown_recovery) = {
        let jobs = app.chat_jobs.lock().await;
        let data = app.data.lock().await;
        let stop_turn_id = jobs
            .iter()
            .find(|(chat_id, job)| {
                job.live_session.as_deref() == Some(id.as_str())
                    && data
                        .chats
                        .iter()
                        .find(|chat| &chat.id == *chat_id)
                        .and_then(|chat| chat.pending_attempt.as_ref())
                        .is_some_and(|attempt| {
                            attempt.transcript_id == id && attempt.dispatch_id == job.turn_id
                        })
            })
            .and_then(|(_, job)| {
                (app.engine.pi_live_registration_id(&id).as_deref() == Some(job.turn_id.as_str()))
                    .then(|| app.engine.pi_live_turn_id(&id))
                    .flatten()
            });
        let unknown_recovery = data.chats.iter().find_map(|chat| {
            chat.pending_attempt
                .as_ref()
                .filter(|attempt| {
                    attempt.transcript_id == id && attempt.local_cleanup_verified && !chat.busy
                })
                .map(|attempt| json!({"chatId":chat.id,"dispatchId":attempt.dispatch_id}))
        });
        (stop_turn_id, unknown_recovery)
    };
    let result=tokio::task::spawn_blocking(move||{
        let history_revision=registry.revision(&id)?;
        let owner=registry.owner(&id)?;
        let state = match owner.as_ref() {
            None => "idle",
            Some(owner) if owner["epoch"].is_null() => "starting",
            Some(owner) if owner["busy"] == true => "working",
            Some(_) => "idle",
        };
        let context = conversation_context(&registry, &id, owner.as_ref())?;
        let mail_recovery = mail_recovery_status(&registry, &id, owner.as_ref())?;
        // Queued input becomes interrupted when its busy writer exits, even if Pi
        // never appended another entry. Invalidate cached receipts on that transition.
        let epoch = owner.as_ref().and_then(|writer| writer["epoch"].as_str()).unwrap_or("");
        let revision = format!("{history_revision}:{state}:{epoch}");
        let approvals=pending(&registry,&id)?;
        let held=held_messages(&registry,&id)?;
        if cursor.entry.is_none() && cursor.revision.as_ref()==Some(&revision){
            return Ok(json!({"version":1,"session":id,"revision":revision,"state":state,"context":context,"owner":owner,"held":held,"approvals":approvals,"mailRecovery":mail_recovery}));
        }
        let entries=registry.entries(&id)?;
        let live_inputs=live_input_receipts(&entries,&id,owner.as_ref()).into_iter()
            .filter(|input| input["status"] != "consumed").collect::<Vec<_>>();
        if let Some(key)=cursor.entry {
            let row=entries.iter().find(|row|row["type"]!="session" && row["id"]==key)
                .ok_or_else(||io::Error::new(io::ErrorKind::NotFound,"Pi entry not found."))?;
            let message=&row["message"];
            let text=if row["type"]=="message"{entry_text(row)}else{
                row["summary"].as_str().or_else(||row["content"].as_str()).unwrap_or_default().to_owned()
            };
            let calls=message["content"].as_array().into_iter().flatten().filter(|b|b["type"]=="toolCall").map(|b|json!({"call":b["id"],"name":b["name"],"path":b["arguments"]["path"]})).collect::<Vec<_>>();
            return Ok(json!({"version":1,"session":id,"entry":key,"kind":row["type"],"role":message["role"],"toolCallId":message["toolCallId"],"model":message["model"],"tool":message["toolName"],"calls":calls,"text":text,"at":row["timestamp"]}));
        }
        let inherited=registry.inherited_entries(&id)?;
        let mut ancestors=std::collections::HashSet::new();
        let mut leaf=entries.iter().rev().find_map(|e|e["id"].as_str().filter(|_|e["type"]!="session"));
        for entry in entries.iter().rev(){
            if leaf.is_some() && entry["id"].as_str()==leaf{
                ancestors.insert(leaf.unwrap());
                leaf=entry["parentId"].as_str();
            }
        }
        let mut tool_calls=std::collections::BTreeMap::new();
        for row in entries.iter().filter(|e|e["id"].as_str().is_some_and(|key|ancestors.contains(key))){
            let m=&row["message"];
            if m["role"]=="assistant"{
                for call in m["content"].as_array().into_iter().flatten().filter(|b|b["type"]=="toolCall"){
                    if let Some(key)=call["id"].as_str(){tool_calls.insert(key,json!({"entry":row["id"],"call":key,"tool":call["name"],"path":call["arguments"]["path"]}));}
                }
            }else if let Some(key)=m["toolCallId"].as_str(){tool_calls.remove(key);}
        }
        let branch=entries.iter().filter(|e|e["id"].as_str().is_some_and(|id|ancestors.contains(id))).cloned().collect::<Vec<_>>();
        let saved_steps=tiller_providers::live_steps::saved_turn_steps(&branch);
        let rows=branch.iter().filter_map(|e| {
            let mut row=session_entry_row(e,&inherited)?;
            if let Some(steps)=e["id"].as_str().and_then(|id|saved_steps.get(id)) { row["steps"]=json!(steps); }
            Some(row)
        }).collect::<Vec<_>>();
        Ok::<_,io::Error>(json!({"version":1,"session":id,"revision":revision,"state":state,"context":context,"owner":owner,"entries":rows,"unresolved":tool_calls.into_values().collect::<Vec<_>>(),"held":held,"approvals":approvals,"live_inputs":live_inputs,"mailRecovery":mail_recovery}))
    }).await.map_err(|_|error(StatusCode::INTERNAL_SERVER_ERROR,"Could not read the Pi session."))?.map_err(native_error)?;
    let mut result = result;
    result["stopTurnId"] = json!(stop_turn_id);
    result["unknownRecovery"] = json!(unknown_recovery);
    Ok(Json(result))
}

fn session_entry_row(
    e: &Value,
    inherited: &std::collections::HashMap<String, String>,
) -> Option<Value> {
    let m = &e["message"];
    if e["type"] != "message" && e["type"] != "custom_message" {
        return None;
    }
    let content = if e["type"] == "custom_message" {
        &e["content"]
    } else {
        &m["content"]
    };
    let mut text = content.as_str().map(str::to_owned).unwrap_or_else(|| {
        content
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    });
    let assistant_failed =
        m["role"] == "assistant" && matches!(m["stopReason"].as_str(), Some("error" | "aborted"));
    if assistant_failed {
        let reason = m["errorMessage"]
            .as_str()
            .filter(|reason| !reason.trim().is_empty())
            .unwrap_or(if m["stopReason"] == "aborted" {
                "The run was stopped."
            } else {
                "Pi reported an error."
            });
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(reason);
        if tiller_channel::private(&text) {
            text = "The Pi reply contains protected content. Open the session to view it.".into();
        }
    }
    let error = if assistant_failed {
        json!(true)
    } else {
        m["isError"].clone()
    };
    let calls = m["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["type"] == "toolCall")
        .map(|b| json!({"call":b["id"],"name":b["name"],"path":b["arguments"]["path"]}))
        .collect::<Vec<_>>();
    Some(
        json!({"inherited_from":e["id"].as_str().and_then(|k|inherited.get(k)),"calls":calls,"entry":e["id"],"role":m["role"],"toolCallId":m["toolCallId"],"tool":m["toolName"],"error":error,"stopReason":m["stopReason"],"provider":m["provider"],"model":m["model"],"verified":m["details"]["verified"],"delivery_key":e["details"]["key"],"origin":e["details"]["source"],"origin_entry":e["details"]["origin_entry"],"text":text,"type":e["type"],"at":e["timestamp"]}),
    )
}

#[derive(Deserialize)]
pub(super) struct Release {
    epoch: String,
    #[serde(default)]
    turn_id: Option<String>,
}
pub(super) async fn release(
    State(app): State<Arc<App>>,
    Path((pid, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<Release>,
) -> ResultJson {
    origin(&app, &headers)?;
    registry_for(&app, &pid, &id)
        .await?
        .request_release(&id, &input.epoch, "desktop")
        .map_err(native_error)?;
    Ok(Json(json!({"version":1,"requested":true})))
}

pub(super) fn pending(registry: &Registry, id: &str) -> io::Result<Vec<Value>> {
    let folder = registry.directory(id)?.join("approvals");
    let Some(owner) = registry.owner(id)? else {
        return Ok(Vec::new());
    };
    let listing = match fs::read_dir(folder) {
        Ok(files) => files,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut requests = Vec::new();
    for file in listing {
        let file = file?;
        if !file
            .file_name()
            .to_string_lossy()
            .ends_with(".pending.json")
            || !file.file_type()?.is_file()
        {
            continue;
        }
        let value: Value = serde_json::from_reader(fs::File::open(file.path())?)?;
        if value["session"] == id
            && value["epoch"] == owner["epoch"]
            && value["expires_ms"]
                .as_u64()
                .is_none_or(|expiry| evidence_now() < expiry)
        {
            requests.push(value);
        }
    }
    Ok(requests)
}
#[derive(Deserialize)]
pub(super) struct EditAnswer {
    approved: bool,
    epoch: String,
}
pub(super) async fn edit_answer(
    State(app): State<Arc<App>>,
    Path((pid, id, request)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(answer): Json<EditAnswer>,
) -> ResultJson {
    origin(&app, &headers)?;
    let registry = registry_for(&app, &pid, &id).await?;
    let key = Uuid::parse_str(&request)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid edit request."))?;
    let item = pending(&registry, &id)
        .map_err(native_error)?
        .into_iter()
        .find(|v| v["id"] == request && v["epoch"] == answer.epoch)
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "The edit request expired or changed ownership.",
            )
        })?;
    let dir = registry
        .directory(&id)
        .map_err(native_error)?
        .join("approvals");
    let mut stage = tempfile::NamedTempFile::new_in(&dir).map_err(native_error)?;
    serde_json::to_writer(&mut stage,&json!({"version":1,"session":id,"entry":item["entry"],"id":request,"epoch":answer.epoch,"approved":answer.approved,"at":evidence_now()}))
        .map_err(|_|error(StatusCode::INTERNAL_SERVER_ERROR,"Could not store edit decision."))?;
    stage.as_file().sync_all().map_err(native_error)?;
    stage
        .persist_noclobber(dir.join(format!("{key}.answer.json")))
        .map_err(|e| native_error(e.error))?;
    Ok(Json(json!({"recorded":true})))
}

pub(super) fn entry_text(value: &Value) -> String {
    let content = &value["message"]["content"];
    content.as_str().map(str::to_owned).unwrap_or_else(|| {
        content
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    })
}

/// The last writer surface is presentation metadata; it grants no tool access.
pub(super) fn last_writer_surface(registry: &Registry, id: &str) -> Option<String> {
    if let Ok(Some(owner)) = registry.owner(id) {
        return owner["surface"].as_str().map(str::to_owned);
    }
    let directory = registry.directory(id).ok()?;
    let owner: Value =
        serde_json::from_slice(&fs::read(directory.join("owner.json")).ok()?).ok()?;
    owner["surface"].as_str().map(str::to_owned)
}

pub(super) fn entry_speaker(chat: &Chat, entry: &Value) -> Option<String> {
    match entry["message"]["role"].as_str()? {
        "user" => Some("You".into()),
        "assistant" => Some(match entry["message"]["provider"].as_str() {
            Some("openai-codex") => "GPT".into(),
            Some("claude-code-cli" | "anthropic") => "Claude".into(),
            Some(provider) if !provider.is_empty() => provider.into(),
            _ => chat.model.clone(),
        }),
        _ => None,
    }
}

/// Find the first terminal turn on the current Pi branch without guessing from legacy text.
pub(super) fn external_history_start(chat: &Chat, branch: &[Value]) -> Option<usize> {
    let marker = branch.iter().position(|entry| {
        entry["type"] == "custom" && entry["customType"] == "tiller.terminal-turn"
    });
    if let Some(marker) = marker {
        // Pi emits agent_start before appending the prompt. The marker therefore
        // precedes the terminal's user entry, sometimes with a system entry between.
        return branch
            .iter()
            .enumerate()
            .skip(marker + 1)
            .take_while(|(_, entry)| entry["message"]["role"] != "assistant")
            .find_map(|(index, entry)| (entry["message"]["role"] == "user").then_some(index));
    }
    (chat.messages.is_empty()
        || chat
            .messages
            .iter()
            .any(|message| message.native_entry.is_some()))
    .then_some(0)
}

/// Record references to completed Pi messages before the desktop continues an external session.
/// The core store clears the message text for every native reference; Pi remains the only history.
pub(super) fn bind_external_history(chat: &mut Chat, entries: &[Value]) {
    let mut ancestors = std::collections::HashSet::new();
    let mut leaf = entries
        .iter()
        .rev()
        .find_map(|entry| entry["id"].as_str().filter(|_| entry["type"] != "session"));
    for entry in entries.iter().rev() {
        if leaf.is_some() && entry["id"].as_str() == leaf {
            ancestors.insert(leaf.unwrap().to_owned());
            leaf = entry["parentId"].as_str();
        }
    }
    let branch = entries
        .iter()
        .filter(|entry| {
            entry["id"]
                .as_str()
                .is_some_and(|id| ancestors.contains(id))
        })
        .cloned()
        .collect::<Vec<_>>();
    let Some(start) = external_history_start(chat, &branch) else {
        return;
    };
    let known: std::collections::HashSet<String> = chat
        .messages
        .iter()
        .filter_map(|message| message.native_entry.clone())
        .collect();
    for entry in branch.iter().skip(start) {
        let Some(id) = entry["id"].as_str().filter(|id| !known.contains(*id)) else {
            continue;
        };
        if entry["type"] != "message" {
            continue;
        }
        let Some(speaker) = entry_speaker(chat, entry) else {
            continue;
        };
        let text = entry_text(entry);
        if text.is_empty() {
            continue;
        }
        add_message(chat, &speaker, text, None);
        if let Some(message) = chat.messages.last_mut() {
            message.native_entry = Some(id.to_owned());
        }
    }
}

/// Bind only entries from this particular invocation, with matching role and content.
pub(super) fn bind_turn(chat: &mut Chat, entries: &[Value], request_index: usize) {
    let mut native = entries.iter().filter(|e| e["type"] == "message");
    let Some(user) = native.find(|e| e["message"]["role"] == "user") else {
        return;
    };
    let Some(request) = chat.messages.get_mut(request_index) else {
        return;
    };
    if request.speaker != "You" || !entry_text(user).starts_with(&request.text) {
        return;
    }
    request.native_entry = user["id"].as_str().map(str::to_owned);
    request.native_text_bytes = Some(request.text.len());
    let Some(reply) = chat.messages.last_mut() else {
        return;
    };
    if reply.native_entry.is_some() || matches!(reply.speaker.as_str(), "You" | "Tiller") {
        return;
    }
    if let Some(entry) = native
        .filter(|e| e["message"]["role"] == "assistant")
        .filter(|e| {
            model(&reply.speaker)
                || e["message"]["provider"].as_str() == Some(reply.speaker.as_str())
        })
        .find(|e| entry_text(e) == reply.text)
    {
        reply.native_entry = entry["id"].as_str().map(str::to_owned);
    }
}
/// Resolve an exact provider terminal through tool entries to one tagged input.
pub(super) fn tagged_input_for_terminal(
    entries: &[Value],
    pending: &tiller_core::ChatPendingAttempt,
    terminal_id: &str,
    stop_reason: &str,
) -> Option<String> {
    let mut lookup = HashMap::new();
    for entry in entries {
        if let Some(id) = entry["id"].as_str()
            && lookup.insert(id, entry).is_some()
        {
            return None;
        }
    }
    let terminal = lookup.get(terminal_id)?;
    if terminal["message"]["role"] != "assistant"
        || terminal["message"]["stopReason"] != stop_reason
    {
        return None;
    }
    let inputs: Vec<_> = entries
        .iter()
        .filter(|entry| {
            entry["message"]["role"] == "user"
                && entry["message"]["tillerRequestId"] == pending.request_id
                && entry["message"]["tillerAttemptId"] == pending.dispatch_id
        })
        .collect();
    let [input] = inputs.as_slice() else {
        return None;
    };
    let input_id = input["id"].as_str()?;
    let mut parent = terminal["parentId"].as_str();
    let mut seen = std::collections::HashSet::new();
    while let Some(id) = parent {
        if id == input_id {
            return Some(input_id.to_owned());
        }
        if !seen.insert(id) {
            return None;
        }
        let previous = lookup.get(id)?;
        if previous["message"]["role"] == "user" {
            return None;
        }
        parent = previous["parentId"].as_str();
    }
    None
}

pub(super) fn hydrate(registry: &Registry, data: &mut Workbench) -> io::Result<()> {
    for chat in &mut data.chats {
        let has_native = chat.messages.iter().any(|m| m.native_entry.is_some());
        let pending_native = chat.pending_attempt.as_ref().is_some_and(|attempt| {
            attempt.transcript_id == chat.id && registry.get(&chat.id).is_ok()
        });
        if !has_native && !pending_native {
            continue;
        }
        let entries = registry.entries(&chat.id)?;
        let lookup: HashMap<_, _> = entries
            .iter()
            .filter_map(|e| Some((e["id"].as_str()?, e)))
            .collect();
        for message in &mut chat.messages {
            if let Some(id) = message.native_entry.as_deref() {
                let Some(entry) = lookup.get(id) else {
                    continue;
                };
                let text = entry_text(entry);
                message.text = match message.native_text_bytes {
                    Some(max) => text.get(..max).unwrap_or(&text).into(),
                    None => text,
                };
            }
        }
        // Recover visible text only when the saved request and attempt identify
        // one user entry and one non-empty assistant entry on its current branch.
        // This does not establish provider settlement or authorize Retry.
        if let Some(pending) = &chat.pending_attempt
            && pending.transcript_id == chat.id
            && chat
                .messages
                .get(pending.message_index)
                .is_some_and(|message| {
                    message.speaker == "You"
                        && message.request_id.as_deref() == Some(pending.request_id.as_str())
                })
        {
            let inputs: Vec<_> = entries
                .iter()
                .filter(|entry| {
                    entry["message"]["role"] == "user"
                        && entry["message"]["tillerRequestId"] == pending.request_id
                        && entry["message"]["tillerAttemptId"] == pending.dispatch_id
                })
                .collect();
            if let [input] = inputs.as_slice()
                && let Some(input_id) = input["id"].as_str()
            {
                let mut branch = std::collections::HashSet::new();
                let mut cursor = entries.iter().rev().find_map(|entry| entry["id"].as_str());
                while let Some(id) = cursor {
                    if !branch.insert(id) {
                        break;
                    }
                    cursor = lookup.get(id).and_then(|entry| entry["parentId"].as_str());
                }
                let replies: Vec<_> = entries
                    .iter()
                    .filter(|entry| {
                        let Some(id) = entry["id"].as_str() else {
                            return false;
                        };
                        if !branch.contains(id)
                            || entry["message"]["role"] != "assistant"
                            || entry_text(entry).is_empty()
                        {
                            return false;
                        }
                        let mut parent = entry["parentId"].as_str();
                        let mut visited = std::collections::HashSet::new();
                        while let Some(id) = parent {
                            if !visited.insert(id) {
                                return false;
                            }
                            if id == input_id {
                                return true;
                            }
                            let Some(ancestor) = lookup.get(id) else {
                                return false;
                            };
                            if ancestor["message"]["role"] == "user" {
                                return false;
                            }
                            parent = ancestor["parentId"].as_str();
                        }
                        false
                    })
                    .collect();
                if let [reply] = replies.as_slice()
                    && let Some(entry_id) = reply["id"].as_str()
                    && !chat
                        .messages
                        .iter()
                        .any(|message| message.native_entry.as_deref() == Some(entry_id))
                {
                    let text = entry_text(reply);
                    let prior: Vec<_> = chat
                        .messages
                        .iter()
                        .enumerate()
                        .filter(|(_, message)| {
                            message.attempt_id.as_deref() == Some(pending.dispatch_id.as_str())
                        })
                        .map(|(i, _)| i)
                        .collect();
                    if let [index] = prior.as_slice() {
                        if chat.messages[*index].text == text {
                            chat.messages[*index].native_entry = Some(entry_id.to_owned());
                        }
                    } else if prior.is_empty() {
                        let attempt_id = pending.dispatch_id.clone();
                        let speaker = chat.model.clone();
                        add_message(chat, &speaker, text, None);
                        if let Some(message) = chat.messages.last_mut() {
                            message.native_entry = Some(entry_id.to_owned());
                            message.attempt_id = Some(attempt_id);
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

pub(super) async fn activate(
    State(app): State<Arc<App>>,
    Path((project, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    registry_for(&app, &project, &id).await?;
    let now = evidence_now();
    {
        let mut visible = app.native_views.lock().unwrap();
        visible.retain(|_, expires| *expires > now);
        visible.insert(id.clone(), now + 45_000);
    }
    wake_visible(&app, &id).await;
    Ok(Json(json!({"active":true})))
}

/// Ordinary turns keep their own RPC worker. An open tab without a writer can
/// receive a durable notification through a short-lived, read-only Pi client.
pub(super) async fn wake_visible(app: &Arc<App>, id: &str) {
    if !app
        .native_views
        .lock()
        .unwrap()
        .get(id)
        .is_some_and(|until| *until > evidence_now())
    {
        return;
    }
    wake_addressed(app, id).await;
}

/// Explicit cross-session work can wake an unattended lane in its own project.
pub(super) enum WakeSignal {
    Wake(String),
    Schedule,
}

struct WakeReservation {
    app: Arc<App>,
    id: String,
    armed: bool,
    child_may_live: bool,
}

#[cfg(target_os = "linux")]
struct ClaimSupervisor {
    review: bool,
    claim: String,
    attempt: String,
    receipt: tiller_providers::attempt_supervisor::ParentReceipt,
}

#[cfg(not(target_os = "linux"))]
struct ClaimSupervisor;

#[cfg(target_os = "linux")]
fn save_claim_cleanup(
    registry: &Registry,
    mail: &FsPath,
    session: &str,
    claim: &str,
    attempt: &str,
) -> io::Result<()> {
    use std::io::{Read, Write};
    use std::os::unix::fs::OpenOptionsExt;
    let key = format!("peer:{claim}");
    let dir = mail
        .parent()
        .ok_or_else(|| io::Error::other("Missing session directory"))?;
    let _admission = registry.lock_admission(session)?;
    let writer = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join("writer.lock"))?;
    if !writer.metadata()?.is_file() {
        return Err(io::Error::other("Invalid writer lock"));
    }
    writer
        .try_lock()
        .map_err(|_| io::Error::other("A transcript writer acquired the session"))?;
    let read = |path: &FsPath| -> io::Result<Vec<u8>> {
        let file = fs::File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::other("Invalid claim evidence"));
        }
        let mut bytes = Vec::new();
        file.take(1024 * 1024 + 1).read_to_end(&mut bytes)?;
        if bytes.len() > 1024 * 1024 {
            return Err(io::Error::other("Claim evidence too large"));
        }
        Ok(bytes)
    };
    let intent: Value =
        serde_json::from_slice(&read(&dir.join(format!("claim-attempt-{claim}.json")))?)?;
    let envelope = read(&mail.join(tiller_native_sessions::mail_filename::envelope(&key)))?;
    let admission = read(&mail.join("recovery").join(format!(
        "admission-{:x}.json",
        Sha256::digest(key.as_bytes())
    )))?;
    let saved: Value = serde_json::from_slice(&admission)?;
    if intent["version"] != 1
        || intent["session"] != session
        || intent["claim"] != claim
        || intent["attempt"] != attempt
        || intent["envelopeSha256"] != format!("{:x}", Sha256::digest(&envelope))
        || saved["session"] != session
        || saved["key"] != key
        || saved["attempt"] != attempt
        || saved["nonce"]
            .as_str()
            .and_then(|n| Uuid::parse_str(n).ok())
            .is_none()
    {
        return Err(io::Error::other("Claim cleanup evidence does not match"));
    }
    let proof = json!({"version":1,"session":session,"claim":claim,"attempt":attempt,
        "nonce":saved["nonce"],"admissionSha256":format!("{:x}",Sha256::digest(&admission)),
        "envelopeSha256":format!("{:x}",Sha256::digest(&envelope)),"localDescendantsReaped":true});
    let path = dir.join(format!("claim-cleanup-{claim}.json"));
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(proof.to_string().as_bytes())?;
    file.as_file().sync_all()?;
    match file.persist_noclobber(&path) {
        Ok(_) => {}
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
            let existing = fs::File::options()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)?;
            if !existing.metadata()?.is_file() {
                return Err(io::Error::other("Invalid claim cleanup evidence"));
            }
            let existing: Value = serde_json::from_reader(existing)?;
            if existing != proof {
                return Err(io::Error::other("Claim cleanup evidence changed"));
            }
        }
        Err(error) => return Err(error.error),
    }
    fs::File::open(dir)?.sync_all()
}

impl WakeReservation {
    fn release(&mut self) {
        if !self.armed || self.child_may_live {
            return;
        }
        let dirty = self
            .app
            .native_wakes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.id)
            .unwrap_or(false);
        self.armed = false;
        if dirty {
            request_wake(&self.app, &self.id);
        }
        if self.app.native_wake_tx.send(WakeSignal::Schedule).is_err() {
            eprintln!("Could not schedule queued runs after native wake.");
        }
    }
}

impl Drop for WakeReservation {
    fn drop(&mut self) {
        self.release();
    }
}

pub(super) fn request_wake(app: &App, id: &str) {
    // Record notifications at the point they arrive, including while the
    // scheduler is awaiting wake preparation. Waiting for the scheduler to
    // receive this signal can miss the reservation's release entirely.
    {
        let mut wakes = app.native_wakes.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dirty) = wakes.get_mut(id) {
            *dirty = true;
            return;
        }
    }
    if app
        .native_wake_tx
        .send(WakeSignal::Wake(id.to_owned()))
        .is_err()
    {
        eprintln!("Native mail wake scheduler is unavailable; mail remains on disk.");
    }
}

pub(super) fn start_wake_scheduler(app: &Arc<App>) {
    let Some(mut rx) = app
        .native_wake_rx
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    else {
        return;
    };
    let app = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Some(signal) = rx.recv().await {
            let Some(app) = app.upgrade() else { break };
            // A failed wake must not drop the receiver and strand all later
            // notifications. The mail files remain authoritative on disk.
            let action_app = Arc::clone(&app);
            let action = tokio::spawn(async move {
                match signal {
                    WakeSignal::Wake(id) => wake_addressed(&action_app, &id).await,
                    WakeSignal::Schedule => super::schedule(action_app).await,
                }
            });
            if action.await.is_err() {
                eprintln!("Native mail wake failed; rechecking durable mail.");
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                let chats: Vec<_> = app
                    .data
                    .lock()
                    .await
                    .chats
                    .iter()
                    .map(|chat| chat.id.clone())
                    .collect();
                for chat in chats {
                    request_wake(&app, &chat);
                }
                if app.native_wake_tx.send(WakeSignal::Schedule).is_err() {
                    eprintln!("Could not re-arm queued runs after native wake failure.");
                }
            }
        }
    });
}

async fn report_premium_review_start_failure(app: &App, id: &str, retryable: bool) {
    let registry = app.engine.native_registry();
    let Some(scope) = registry.directory(id).ok().and_then(|dir| fs::read(dir.join("team-review.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<super::chat_workflow::TeamReviewScope>(&bytes).ok()) else { return };
    if scope.premium_decision.is_none() { return; }
    let mut data = app.data.lock().await;
    let mut next = data.clone();
    let message = if retryable {
        "The approved review could not start. This attempt made no provider request. Check that the project still matches the approved checkpoint, then ask the Manager to try again."
    } else {
        "The approved review could not start. This attempt made no provider request, but Tiller could not verify its local state. Open the reviewer session before continuing."
    };
    for target in [&scope.manager, &scope.reviewer] {
        if let Some(chat) = next.chats.iter_mut().find(|chat| &chat.id == target && !chat.archived) {
            add_message(chat, "Tiller", message, None);
        }
    }
    if persist(app, &mut next).is_ok() { *data = next; }
}

async fn report_premium_review_unknown(app: &App, id: &str, key: &str) {
    use sha2::{Digest, Sha256};
    let registry = app.engine.native_registry();
    let Ok(dir) = registry.directory(id) else { return };
    let Some(scope) = fs::read(dir.join("team-review.json")).ok()
        .and_then(|bytes| serde_json::from_slice::<super::chat_workflow::TeamReviewScope>(&bytes).ok()) else { return };
    let Some(decision) = scope.premium_decision.as_deref() else { return };
    let observed = dir.join("mail/recovery").join(format!("observed-{:x}.json", Sha256::digest(key.as_bytes())));
    let marker = dir.join("premium-recovery-notified");
    if scope.delivery != key || observed.exists() || marker.exists() { return; }
    let active = tiller_teams::Store::open(&app.runtime.join("teams")).and_then(|store| store.team(&scope.team_project, &scope.team))
        .ok().is_some_and(|team| team["inbox"].as_array().into_iter().flatten().any(|item| item["id"] == decision && item["admission"]["state"] == "active"));
    if !active { return; }
    let mut data = app.data.lock().await;
    let mut next = data.clone();
    let message = "The approved review may have started before Tiller stopped, but its outcome is unknown. No second provider request was sent. Open the reviewer session to inspect the saved work before continuing.";
    for target in [&scope.manager, &scope.reviewer] {
        if let Some(chat) = next.chats.iter_mut().find(|chat| &chat.id == target && !chat.archived) { add_message(chat, "Tiller", message, None); }
    }
    if persist(app, &mut next).is_ok() {
        *data = next;
        let mut options = fs::OpenOptions::new(); options.write(true).create_new(true);
        #[cfg(unix)] { use std::os::unix::fs::OpenOptionsExt; options.mode(0o600); }
        if let Ok(file) = options.open(marker) { let _ = file.sync_all(); }
    }
}

pub(super) async fn wake_addressed(app: &Arc<App>, id: &str) {
    {
        // All server-owned chat starts hold chat_jobs while checking or
        // reserving this set, closing the prepare-to-spawn race.
        let jobs = app.chat_jobs.lock().await;
        let data = app.data.lock().await;
        if jobs.contains_key(id)
            || data.runs.iter().any(|run| {
                run.chat_id == id && (super::run_queue::working(&run.status) || run.cleanup_unknown)
            })
            || !data.chats.iter().any(|chat| {
                chat.id == id
                    && !chat.archived
                    && !chat.busy
                    && chat.pending_attempt.is_none()
                    && chat.imported_interruption.is_none()
            })
        {
            return;
        }
        let mut wakes = app.native_wakes.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dirty) = wakes.get_mut(id) {
            *dirty = true;
            return;
        }
        wakes.insert(id.into(), false);
    }
    let reservation = WakeReservation {
        app: Arc::clone(app),
        id: id.to_owned(),
        armed: true,
        child_may_live: false,
    };
    let Some(prepared) = addressed_command(app, id).await else {
        return;
    };
    let app = app.clone();
    let id = id.to_owned();
    tokio::spawn(async move {
        let mut reservation = reservation;
        let mut next = Some(prepared);
        let mut drained = false;
        while let Some((mut command, addressed, mail, _connectors, supervisor, key_frame)) = next {
            let mut fresh_premium_intent = false;
            match super::teams::premium_review_dispatch_ready(&app, &id).await {
                Ok(Some(key)) => {
                    if supervisor.is_some() || _connectors.is_some() { request_wake(&app, &id); break; }
                    report_premium_review_unknown(&app, &id, &key).await;
                    command.env("TILLER_NATIVE_RECOVERY_ONLY", key);
                }
                Ok(None) => {
                    #[cfg(target_os="linux")]
                    let attempt = supervisor.as_ref().filter(|s| s.review).map(|s|s.attempt.as_str());
                    #[cfg(not(target_os="linux"))]
                    let attempt = None;
                    match super::teams::reserve_premium_review_attempt(&app, &id, attempt) {
                        Ok(created) => fresh_premium_intent = created,
                        Err(problem) => { report_premium_review_start_failure(&app, &id, false).await; let _ = super::teams::launch_failed(&app, &id, &problem, false); break; }
                    }
                }
                Err(problem) => { report_premium_review_start_failure(&app, &id, false).await; let _ = super::teams::launch_failed(&app, &id, &problem, false); break; }
            }
            if fresh_premium_intent {
                if let Err(problem) = super::teams::verify_premium_review_start(&app, &id).await {
                    let retryable = super::teams::undo_unstarted_premium_review(&app, &id).is_ok();
                    report_premium_review_start_failure(&app, &id, retryable).await;
                    let _ = super::teams::launch_failed(&app, &id, &problem, false);
                    break;
                }
            }
            app.native_wake_processes.lock().await.insert(id.clone());
            let spawned = command.spawn();
            // Release the parent's duplicate after the helper has inherited
            // it. The helper then owns admission until local cleanup ends.
            drop(command);
            let clean_exit = if let Ok(mut child) = spawned {
                reservation.child_may_live = true;
                // Pi RPC treats EOF as shutdown. Keep stdin open across the turn.
                let _keep_rpc_open = child.stdin.take();
                #[cfg(windows)]
                let mut _keep_rpc_open = _keep_rpc_open;
                #[cfg(windows)]
                if let Some(mut frame) = key_frame {
                    let sent = match _keep_rpc_open.as_mut() {
                        Some(input) => matches!(
                            tokio::time::timeout(Duration::from_secs(10), input.write_all(&frame))
                                .await,
                            Ok(Ok(()))
                        ),
                        None => false,
                    };
                    frame.fill(0);
                    if !sent {
                        let _ = child.start_kill();
                        return;
                    }
                }
                #[cfg(not(windows))]
                let _ = key_frame;
                let pid = child.id();
                let status = child.wait().await;
                if status.is_err() {
                    // No confirmed exit: retain the reservation if this task ends.
                    return;
                }
                reservation.child_may_live = false;
                app.native_wake_processes.lock().await.remove(&id);
                if let Ok(status) = &status
                    && !status.success()
                {
                    let exit = status.code().map_or_else(
                        || "was terminated before it reported a normal exit".to_owned(),
                        |code| format!("exited with status {code}"),
                    );
                    let _ = super::teams::launch_failed(
                        &app,
                        &id,
                        &format!(
                            "Pi {exit}. Inspect the conversation and subscription connection before retrying."
                        ),
                        true,
                    );
                }
                #[cfg(target_os = "linux")]
                let supervised_exit = if let Some(supervisor) = supervisor {
                    let verified = status.as_ref().is_ok_and(|status| status.success())
                        && supervisor.receipt.validate().await.is_ok();
                    let mut saved = verified && supervisor.review;
                    if verified && !supervisor.review {
                        for retry in 0..3 {
                            if save_claim_cleanup(
                                &app.engine.native_registry(),
                                &mail,
                                &id,
                                &supervisor.claim,
                                &supervisor.attempt,
                            )
                            .is_ok()
                            {
                                saved = true;
                                break;
                            }
                            if retry < 2 {
                                tokio::time::sleep(Duration::from_millis(250)).await;
                            }
                        }
                    }
                    Some(saved)
                } else {
                    None
                };
                #[cfg(not(target_os = "linux"))]
                let supervised_exit: Option<bool> = {
                    let _ = supervisor;
                    None
                };
                supervised_exit.unwrap_or_else(|| {
                    status.is_ok_and(|status| status.success())
                        && mail.parent().is_some_and(|dir| {
                            let owner = fs::File::open(dir.join("owner.json"))
                                .ok()
                                .and_then(|file| serde_json::from_reader::<_, Value>(file).ok());
                            owner
                                .filter(|owner| pid.is_some_and(|pid| owner["pid"] == pid))
                                .and_then(|owner| Uuid::parse_str(owner["epoch"].as_str()?).ok())
                                .is_some_and(|epoch| {
                                    !dir.join(format!("stop-{epoch}")).exists()
                                        && !dir.join(format!("release-{epoch}")).exists()
                                })
                        })
                })
            } else {
                app.native_wake_processes.lock().await.remove(&id);
                if fresh_premium_intent {
                    let retryable = match super::teams::undo_unstarted_premium_review(&app, &id) {
                        Ok(()) => true,
                        Err(problem) => { eprintln!("Could not reconcile the unstarted review: {problem}"); false }
                    };
                    report_premium_review_start_failure(&app, &id, retryable).await;
                }
                let _ = super::teams::launch_failed(
                    &app,
                    &id,
                    "Could not start the bundled Pi process. Inspect runtime diagnostics before retrying.",
                    false,
                );
                false
            };
            // A notify during shutdown shares this reservation. Recheck under the
            // same lock that new notifications use to claim a writer.
            let finished = {
                let _wakes = app.native_wakes.lock().unwrap_or_else(|e| e.into_inner());
                let pending = match pending_addressed(&app.engine.native_registry(), &id, &mail) {
                    Ok(pending) => pending,
                    Err(error) => {
                        eprintln!("Could not validate a mail disposition: {}", error.kind());
                        return;
                    }
                };
                let finished = !clean_exit || pending.is_empty() || pending == addressed;
                if finished {
                    drained = clean_exit && pending.is_empty();
                }
                finished
            };
            if finished {
                break;
            }
            next = addressed_command(&app, &id).await;
        }
        drop(reservation);
        if drained {
            let mut jobs = app.chat_jobs.lock().await;
            let mut data = app.data.lock().await;
            super::chat_workflow::dispatch_queued(&app, &mut jobs, &mut data, &id);
        }
    });
}

#[cfg(target_os = "linux")]
fn admissions_allow_launch(registry: &Registry, id: &str, recovery: &FsPath) -> io::Result<bool> {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let entries = match fs::read_dir(recovery) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(true),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Ok(false);
        };
        if !name.starts_with("admission-") {
            continue;
        }
        let file = fs::File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(entry.path())?;
        if !file.metadata()?.is_file() {
            return Ok(false);
        }
        let mut bytes = Vec::new();
        file.take(4097).read_to_end(&mut bytes)?;
        if bytes.len() > 4096 {
            return Ok(false);
        }
        let saved: Value = serde_json::from_slice(&bytes)?;
        let Some(key) = saved["key"].as_str() else {
            return Ok(false);
        };
        if saved["version"] != 1
            || saved["session"] != id
            || name != format!("admission-{:x}.json", Sha256::digest(key.as_bytes()))
            || !registry.no_redelivery(id, key)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn pending_addressed(
    registry: &Registry,
    id: &str,
    mail: &FsPath,
) -> io::Result<HashSet<OsString>> {
    let mut pending = HashSet::new();
    let mail_entries = match fs::read_dir(mail) {
        Ok(entries) => Some(entries),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    for entry in mail_entries.into_iter().flatten() {
        let entry = entry?;
        if entry.path().extension().is_none_or(|s| s != "json")
            || entry.path().with_extension("received").exists()
        {
            continue;
        }
        let name = entry.file_name();
        #[cfg(not(windows))]
        let Some(key) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
            continue;
        };
        #[cfg(windows)]
        let envelope: Value = {
            use std::io::Read;
            if !entry.file_type()?.is_file() {
                return Err(io::Error::other("Invalid saved mail envelope"));
            }
            let mut bytes = Vec::new();
            fs::File::open(entry.path())?
                .take(1_048_577)
                .read_to_end(&mut bytes)?;
            if bytes.len() > 1_048_576 {
                return Err(io::Error::other("Saved mail envelope is too large"));
            }
            serde_json::from_slice(&bytes)?
        };
        #[cfg(windows)]
        let key = envelope["key"]
            .as_str()
            .filter(|key| {
                envelope["target"] == id
                    && name.to_str()
                        == Some(tiller_native_sessions::mail_filename::envelope(key).as_str())
            })
            .ok_or_else(|| io::Error::other("Invalid saved mail envelope"))?;
        if !registry.no_redelivery(id, key)? {
            pending.insert(name);
        }
    }
    let recovery_entries = match fs::read_dir(mail.join("recovery")) {
        Ok(entries) => Some(entries),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    for entry in recovery_entries.into_iter().flatten() {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if !name.ends_with(".json") {
            continue;
        }
        if name.starts_with("settlement-") {
            pending.insert(OsString::from("tiller-mail-recovery"));
            continue;
        }
        if name.starts_with("admission-") {
            let record: Value = serde_json::from_reader(fs::File::open(entry.path())?)?;
            let key = record["key"]
                .as_str()
                .ok_or_else(|| io::Error::other("Invalid saved mail admission"))?;
            if !registry.no_redelivery(id, key)? {
                pending.insert(OsString::from("tiller-mail-recovery"));
            }
        }
    }
    Ok(pending)
}

async fn addressed_command(
    app: &App,
    id: &str,
) -> Option<(
    Command,
    HashSet<OsString>,
    PathBuf,
    Option<super::connectors::McpOperation>,
    Option<ClaimSupervisor>,
    Option<Vec<u8>>,
)> {
    if operations::held(app).is_some() {
        return None;
    }
    let registry = app.engine.native_registry();
    let session = registry.get(id).ok()?;
    if !matches!(registry.owner(id), Ok(None)) {
        return None;
    }
    let mail = registry.directory(id).ok()?.join("mail");
    let addressed = pending_addressed(&registry, id, &mail).ok()?;
    if addressed.is_empty() {
        return None;
    }
    let premium_recovery = match super::teams::premium_review_dispatch_ready(app, id).await {
        Ok(value) => value.is_some(),
        Err(problem) => { report_premium_review_start_failure(app, id, false).await; let _ = super::teams::launch_failed(app, id, &problem, false); return None; }
    };
    let (provider, mode, projectless_pa, project) = {
        let data = app.data.lock().await;
        let chat = data
            .chats
            .iter()
            .find(|c| c.id == id && !c.archived && !c.busy)?;
        let open = data.projects.iter().any(|p| {
            Some(&p.id) == chat.project_id.as_ref() && !p.archived && p.backup_folder.is_none()
        });
        let projectless_pa = chat.project_id.is_none()
            && session.cwd == app.runtime.join("no-project")
            && personal_assistant::load(app)
                .ok()
                .flatten()
                .is_some_and(|config| config.session_id == id);
        if !open && !projectless_pa {
            return None;
        }
        (
            chat.model.clone(),
            chat.mode,
            projectless_pa,
            chat.project_id.clone(),
        )
    };
    let recovery_claim = super::teams::pending_claim_settlement(app, id);
    let (ready, team_edits) = super::teams::headless_access(app, id).await.ok()?;
    if !ready && recovery_claim.is_none() {
        return None;
    }
    let is_team = registry
        .directory(id)
        .ok()?
        .join("team-binding.json")
        .exists();
    let allow_edits = if is_team {
        team_edits
    } else {
        mode != tiller_core::ChatMode::Plan
    };
    let policy_project = match super::teams::connector_project(app, id) {
        Ok(team_project) => team_project.or(project),
        Err(problem) => {
            let _ = super::teams::launch_failed(app, id, &problem, false);
            return None;
        }
    };
    let connectors = if premium_recovery { None } else {
        match super::connectors::operation(app, policy_project.as_deref(), id, "chat").await {
            Ok(operation) => operation,
            Err(problem) => {
                let _ = super::teams::launch_failed(app, id, &problem, false);
                return None;
            }
        }
    };
    #[cfg(target_os = "linux")]
    let lane_claim = if recovery_claim.is_none() {
        super::teams::active_lane_claim(app, id).ok()?
    } else {
        None
    };
    #[cfg(not(target_os = "linux"))]
    let lane_claim: Option<String> = None;
    #[cfg(target_os = "linux")]
    let (mut command, supervisor) = if let Some(claim) = lane_claim {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let key = format!("peer:{claim}");
        if !addressed.contains(&OsString::from(
            tiller_native_sessions::mail_filename::envelope(&key),
        )) {
            return None;
        }
        let decision = app.decision_update.lock().await;
        let dir = mail.parent()?;
        let admission = registry.lock_admission(id).ok()?;
        let writer = fs::File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .custom_flags(libc::O_NOFOLLOW)
            .open(dir.join("writer.lock"))
            .ok()?;
        if !writer.metadata().ok()?.is_file() || writer.try_lock().is_err() {
            return None;
        }
        if super::teams::active_lane_claim(app, id).ok()?.as_deref() != Some(claim.as_str()) {
            return None;
        }
        if matches!(session.cwd.try_exists(), Ok(false)) {
            let _ = super::teams::block_missing_lane_folder(app, id, &claim);
            return None;
        }
        if !admissions_allow_launch(&registry, id, &mail.join("recovery")).ok()? {
            return None;
        }
        let envelope =
            fs::read(mail.join(tiller_native_sessions::mail_filename::envelope(&key))).ok()?;
        let attempt = Uuid::new_v4().to_string();
        let (mut command, receipt) = app
            .engine
            .terminal_session_resolved_for_claim(
                &session.cwd,
                id,
                &provider,
                allow_edits,
                super::connectors::session(app, connectors.as_ref()),
                &attempt,
            )
            .await
            .ok()?;
        let transfer = json!({"version":1,"session":id,"claim":claim,"attempt":attempt,
            "envelopeSha256":format!("{:x}",Sha256::digest(&envelope))});
        let mut reservation = tempfile::NamedTempFile::new_in(dir).ok()?;
        reservation
            .write_all(transfer.to_string().as_bytes())
            .ok()?;
        reservation.as_file().sync_all().ok()?;
        reservation
            .persist_noclobber(dir.join("claim-reservation.json"))
            .ok()?;
        fs::File::open(dir).ok()?.sync_all().ok()?;
        let mut intent = tempfile::NamedTempFile::new_in(dir).ok()?;
        let record = json!({"version":1,"session":id,"claim":claim,"attempt":attempt,
            "envelopeSha256":format!("{:x}",Sha256::digest(&envelope))});
        intent.write_all(record.to_string().as_bytes()).ok()?;
        intent.as_file().sync_all().ok()?;
        intent
            .persist_noclobber(dir.join(format!("claim-attempt-{claim}.json")))
            .ok()?;
        fs::File::open(dir).ok()?.sync_all().ok()?;
        tiller_providers::attempt_supervisor::attach_claim_admission(&mut command, admission)
            .ok()?;
        drop(writer);
        drop(decision);
        command.env("TILLER_NATIVE_CLAIM_KEY", &key);
        (
            command,
            Some(ClaimSupervisor {
                review: false,
                claim,
                attempt,
                receipt,
            }),
        )
    } else if !premium_recovery && mail.parent()?.join("team-review.json").try_exists().ok()?
        && serde_json::from_slice::<super::chat_workflow::TeamReviewScope>(&fs::read(mail.parent()?.join("team-review.json")).ok()?).ok()?.premium_decision.is_some() {
        let attempt = Uuid::new_v4().to_string();
        let (mut command, receipt) = app.engine.terminal_session_resolved_for_claim(
            &session.cwd, id, &provider, allow_edits, super::connectors::session(app, connectors.as_ref()), &attempt
        ).await.ok()?;
        command.env("TILLER_REVIEW_NAMESPACE", "1");
        (command, Some(ClaimSupervisor {review:true, claim:String::new(), attempt, receipt}))
    } else {
        (
            app.engine
                .terminal_session_resolved(
                    &session.cwd,
                    id,
                    &provider,
                    allow_edits,
                    super::connectors::session(app, connectors.as_ref()),
                )
                .await
                .ok()?,
            None,
        )
    };
    #[cfg(all(not(target_os = "linux"), not(windows)))]
    let (mut command, supervisor) = (
        app.engine
            .terminal_session_resolved(
                &session.cwd,
                id,
                &provider,
                allow_edits,
                super::connectors::session(app, connectors.as_ref()),
            )
            .await
            .ok()?,
        None,
    );
    #[cfg(windows)]
    let (mut command, key_frame) = app
        .engine
        .terminal_session_resolved_framed(
            &session.cwd,
            id,
            &provider,
            allow_edits,
            super::connectors::session(app, connectors.as_ref()),
        )
        .await
        .ok()?;
    #[cfg(windows)]
    let supervisor: Option<ClaimSupervisor> = None;
    #[cfg(not(windows))]
    let key_frame: Option<Vec<u8>> = None;
    command
        .args(["--mode", "rpc"])
        .env("TILLER_NATIVE_SURFACE", "headless")
        .env(
            "TILLER_TOOL_ACCESS",
            if projectless_pa {
                "unscoped"
            } else {
                "project"
            },
        )
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(supervisor.is_none());
    if let Some(key) = recovery_claim {
        command.env("TILLER_NATIVE_RECOVERY_ONLY", key);
    }
    Some((command, addressed, mail, connectors, supervisor, key_frame))
}

pub(super) fn held_messages(registry: &Registry, id: &str) -> io::Result<Vec<Value>> {
    let dir = registry.directory(id)?.join("mail/held");
    let files = match fs::read_dir(&dir) {
        Ok(v) => v,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    files
        .filter_map(|file| match file {
            Ok(file) if file.path().extension().is_some_and(|x| x == "json") => {
                Some(fs::File::open(file.path()).and_then(|f| Ok(serde_json::from_reader(f)?)))
            }
            Err(e) => Some(Err(e)),
            _ => None,
        })
        .collect()
}

#[derive(Deserialize)]
pub(super) struct MailDecision {
    approved: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MailRecoveryDecision {
    action: String,
    nonce: String,
}

pub(super) async fn decide_mail_recovery(
    State(app): State<Arc<App>>,
    Path((pid, id, key)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(decision): Json<MailRecoveryDecision>,
) -> ResultJson {
    origin(&app, &headers)?;
    if decision.action != "continue_without_redelivery" {
        return Err(error(StatusCode::BAD_REQUEST, "Choose a recovery action."));
    }
    let registry = registry_for(&app, &pid, &id).await?;
    {
        let _serial = app.decision_update.lock().await;
        match fs::symlink_metadata(
            registry
                .directory(&id)
                .map_err(native_error)?
                .join("team-binding.json"),
        ) {
            Ok(_) => super::teams::decide_team_mail(&app, &id, &key, &decision.nonce)
                .map_err(|message| error(StatusCode::CONFLICT, message))?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => registry
                .record_no_redelivery(&id, &key, &decision.nonce, &decision.nonce)
                .map_err(native_error)?,
            Err(e) => return Err(native_error(e)),
        }
    }
    wake_addressed(&app, &id).await;
    Ok(Json(json!({"recorded":true,"redelivery":"disabled"})))
}
pub(super) async fn release_mail(
    State(app): State<Arc<App>>,
    Path((pid, id, key)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(decision): Json<MailDecision>,
) -> ResultJson {
    origin(&app, &headers)?;
    let registry = registry_for(&app, &pid, &id).await?;
    if key
        .strip_prefix("peer:")
        .is_none_or(|s| Uuid::parse_str(s).is_err())
    {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid delivery identity"));
    }
    let _serial = app.decision_update.lock().await;
    let dir = registry.directory(&id).map_err(native_error)?.join("mail");
    let held = dir
        .join("held")
        .join(tiller_native_sessions::mail_filename::envelope(&key));
    let mail: Value = serde_json::from_reader(fs::File::open(&held).map_err(native_error)?)
        .map_err(|e| native_error(e.into()))?;
    let source = mail["source"]
        .as_str()
        .ok_or_else(|| error(StatusCode::CONFLICT, "Missing sender"))?;
    let expired = mail["delivery"]["expires_at"]
        .as_u64()
        .is_some_and(|expires| expires < evidence_now());
    let allowed = decision.approved && !expired;
    let outcome = if expired {
        "expired"
    } else if allowed {
        "approved"
    } else {
        "refused"
    };
    // Persist the immutable decision first so retry after interruption cannot reverse it.
    let receipt = held.with_extension("decision");
    let mut record =
        tempfile::NamedTempFile::new_in(held.parent().unwrap()).map_err(native_error)?;
    serde_json::to_writer(&mut record, &outcome).map_err(|e| native_error(e.into()))?;
    record.as_file().sync_all().map_err(native_error)?;
    if let Err(e) = record.persist_noclobber(&receipt) {
        if e.error.kind() != io::ErrorKind::AlreadyExists {
            return Err(native_error(e.error));
        }
        let saved: String =
            serde_json::from_reader(fs::File::open(&receipt).map_err(native_error)?)
                .map_err(|e| native_error(e.into()))?;
        if saved != outcome {
            return Err(error(
                StatusCode::CONFLICT,
                "A decision for this delivery was already recorded.",
            ));
        }
    }
    let summary = format!("Session message {key} was {outcome}.");
    registry
        .enqueue(source, &format!("decision:{key}"), &id, None, &summary)
        .map_err(native_error)?;
    if allowed {
        fs::rename(
            &held,
            dir.join(tiller_native_sessions::mail_filename::envelope(&key)),
        )
        .map_err(native_error)?;
    } else {
        fs::rename(
            &held,
            held.with_extension(if expired { "expired" } else { "closed" }),
        )
        .map_err(native_error)?;
    }
    wake_addressed(&app, source).await;
    if allowed {
        wake_addressed(&app, &id).await
    }
    Ok(Json(json!({"status":outcome})))
}

/// Held letters have no running recipient to notice their deadline.
fn expire_held_letters(
    registry: &Registry,
    id: &str,
    now: u64,
) -> io::Result<Vec<(String, String)>> {
    let held = registry.directory(id)?.join("mail/held");
    let files = match fs::read_dir(&held) {
        Ok(files) => files,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut expired = Vec::new();
    for file in files {
        let path = file?.path();
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if path.extension().and_then(|s| s.to_str()) != Some("json")
            || !stem.starts_with(&tiller_native_sessions::mail_filename::stem("peer:"))
        {
            continue;
        }
        #[cfg(not(windows))]
        if !stem
            .strip_prefix("peer:")
            .is_some_and(|s| Uuid::parse_str(s).is_ok())
        {
            continue;
        }
        let mail: Value = serde_json::from_reader(fs::File::open(&path)?)?;
        let Some(key) = mail["key"].as_str() else {
            continue;
        };
        if path.file_name().and_then(|s| s.to_str())
            != Some(tiller_native_sessions::mail_filename::envelope(key).as_str())
            || !key
                .strip_prefix("peer:")
                .is_some_and(|s| Uuid::parse_str(s).is_ok())
            || mail["target"] != id
            || mail["delivery"]["expires_at"]
                .as_u64()
                .is_none_or(|until| until > now)
        {
            continue;
        }
        let sender = mail["source"]
            .as_str()
            .ok_or(io::Error::other("Missing sender"))?;
        registry.enqueue(
            sender,
            &format!("expired:{key}"),
            id,
            None,
            "The session message expired while waiting for approval.",
        )?;
        fs::rename(&path, path.with_extension("expired"))?;
        expired.push((sender.to_owned(), key.to_owned()));
    }
    Ok(expired)
}

pub(super) async fn expire_held(app: &Arc<App>) {
    let sessions: Vec<_> = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .filter(|c| Uuid::parse_str(&c.id).is_ok())
        .map(|c| (c.id.clone(), c.project_id.clone()))
        .collect();
    let registry = app.engine.native_registry();
    let mut senders = std::collections::BTreeSet::new();
    {
        let _guard = app.decision_update.lock().await;
        for (id, project) in sessions {
            #[cfg(target_os="linux")]
            if registry.directory(&id).is_ok_and(|d| d.join("premium-dispatch-intent.json").exists())
                && matches!(super::teams::recover_interrupted_review(app,&id), Ok(true)) {
                let mut data = app.data.lock().await;
                let mut next = data.clone();
                if let Some(chat) = next.chats.iter_mut().find(|c| c.id==id) {
                    add_message(chat,"Tiller","The local reviewer stopped. The provider outcome is unknown. This approval will not be used again. The task can continue.",None);
                    if persist(app,&mut next).is_ok() { *data=next; }
                }
            }
            match expire_held_letters(&registry, &id, evidence_now()) {
                Ok(expired) => {
                    for (sender, key) in expired {
                        let _ = ledger::append(
                            &app.runtime,
                            &[
                                json!({"at":evidence_now(),"entity":"session_mail","action":"expired","id":key,"chat":id,"target":sender,"project":project}),
                            ],
                        );
                        senders.insert(sender);
                    }
                }
                Err(e) => eprintln!("Unable to reconcile held session mail for {id}: {e}"),
            }
        }
    }
    for sender in senders {
        wake_addressed(app, &sender).await;
    }
}

pub(super) async fn resume_mail(app: &Arc<App>) {
    let ids = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .filter(|chat| !chat.archived)
        .map(|chat| chat.id.clone())
        .collect::<Vec<_>>();
    let registry = app.engine.native_registry();
    for id in ids {
        let Ok(dir) = registry.directory(&id) else {
            continue;
        };
        let mail = dir.join("mail");
        if mail.is_dir() {
            let _ = continuity::atomic(&mail.join(".wake"), b"resume");
            wake_addressed(app, &id).await;
        }
    }
}

/// A released lease is evidence of past activity only. Never present its PID as a current writer.
pub(super) fn lane_activity(
    registry: &Registry,
    id: &str,
    owner: Option<&Value>,
    busy: bool,
    waiting: bool,
) -> io::Result<Value> {
    let dir = registry.directory(id)?;
    let last: Option<Value> = if owner.is_none() {
        match fs::read(dir.join("owner.json")) {
            Ok(bytes) => Some(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        }
    } else {
        None
    };
    let record = owner.or(last.as_ref());
    let stopped = record
        .and_then(|r| r["epoch"].as_str())
        .and_then(|e| Uuid::parse_str(e).ok())
        .is_some_and(|epoch| dir.join(format!("stop-{epoch}")).is_file());
    let state = if waiting {
        "waiting-for-human"
    } else if stopped {
        "stopped"
    } else if busy || owner.is_some_and(|v| v["busy"] == true) {
        "busy"
    } else if last.as_ref().is_some_and(|v| v["busy"] == true)
        || record.is_some_and(|v| v["last_error"] == true)
    {
        "errored"
    } else {
        "idle"
    };
    Ok(
        json!({"state":state,"ref":id.get(..8),"last_activity_ms":record.and_then(|r|r["updated_ms"].as_u64()),
        "model":record.and_then(|r|r["model"].as_str()),"mode":record.map(|r|&r["edit_mode"]),
        "context":record.map(|r|&r["context"]),"task":owner.map(|r|&r["task"])}),
    )
}

/// A cross-project snapshot. History and patch bodies are read only on drill-down.
pub(super) async fn overview(State(app): State<Arc<App>>) -> ResultJson {
    let (chats, projects) = {
        let data = app.data.lock().await;
        (data.chats.iter().map(|c| (c.id.clone(), json!({"id":c.id,"title":chat_titles::shown(&c.title),"role":c.role,"model":c.model,"archived":c.archived,"busy":c.busy,"project_id":c.project_id}))).collect::<Vec<_>>(),data.projects.iter().filter(|p|!p.archived).map(|p|p.id.clone()).collect::<Vec<_>>())
    };
    let registry = Registry::at(&app.runtime);
    let rows = tokio::task::spawn_blocking(move || -> io::Result<Vec<Value>> {
        let mut rows = Vec::new();
        for (id, mut row) in chats {
            if Uuid::parse_str(&id).is_err() {
                continue;
            }
            let session = match registry.get(&id) {
                Ok(session) => session,
                Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
                Err(err) => return Err(err),
            };
            let owner = registry.owner(&id)?;
            let edits = pending(&registry, &id)?
                .into_iter()
                .map(|v| json!({"id":v["id"],"entry":v["entry"],"path":v["path"],"tool":v["tool"]}))
                .collect::<Vec<_>>();
            let held = held_messages(&registry, &id)?.into_iter().map(|v|
                json!({"id":v["key"],"source":v["source"],"title":v["delivery"]["summary"]})
            ).collect::<Vec<_>>();
            row["activity"] = lane_activity(
                &registry,
                &id,
                owner.as_ref(),
                row["busy"] == true,
                !edits.is_empty() || !held.is_empty(),
            )?;
            row["usage"] = json!(registry.usage(&id)?);
            row["cwd"] = json!(session.cwd);
            row["owner"] = json!(owner);
            row["edits"] = json!(edits);
            row["held"] = json!(held);
            rows.push(row);
        }
        Ok(rows)
    })
    .await
    .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(native_error)?;
    let mut workers = Vec::new();
    let mut ci = BTreeMap::new();
    for project in projects {
        for worker in external_mail::roster(&app.runtime, &project).map_err(native_error)? {
            workers.push(json!({"project":project,"worker":worker}));
        }
        if let Ok(file) = fs::File::open(ci_snapshot_path(&app, &project)) {
            let value: Value = serde_json::from_reader(file).map_err(|e| native_error(e.into()))?;
            ci.insert(project, value);
        }
    }
    Ok(Json(
        json!({"version":1,"sessions":rows,"hold":operations::held(&app),"workers":workers,"ci":ci}),
    ))
}

pub(super) async fn send_from_directory(
    app: &Arc<App>,
    source: &str,
    target: &str,
    text: &str,
    notify: bool,
    assignment: Option<&str>,
    reply_to: Option<&str>,
) -> ResultJson {
    operations::gate(app)?;
    let settings = app.engine.harness_settings();
    if !settings.cross_chat || assignment.is_some() && settings.pause_assignments {
        return Err(error(
            StatusCode::CONFLICT,
            "Session messaging or new assignments are paused.",
        ));
    }
    if source == target || text.is_empty() || text.len() > 8000 || tiller_channel::private(text) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose another session and enter a message without credentials.",
        ));
    }
    let registry = app.engine.native_registry();
    let sender = registry.get(source).map_err(native_error)?;
    let recipient = registry.get(target).map_err(native_error)?;
    let data = app.data.lock().await;
    let chat = |id: &str| data.chats.iter().find(|c| c.id == id && !c.archived);
    let (Some(from), Some(to)) = (chat(source), chat(target)) else {
        return Err(error(StatusCode::NOT_FOUND, "Session unavailable."));
    };
    if from.project_id.is_none()
        || ((from.project_id != to.project_id || sender.cwd != recipient.cwd)
            && !registry.worktree_peers(source, target))
        || [from, to].iter().any(|chat| {
            !data.projects.iter().any(|p| {
                Some(&p.id) == chat.project_id.as_ref() && !p.archived && p.backup_folder.is_none()
            })
        })
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Choose two sessions in the same open project.",
        ));
    }
    if let Some(mode) = assignment
        && (from.role != tiller_core::SessionRole::Manager
            || to.role != tiller_core::SessionRole::Lane
            || !matches!(mode, "Build" | "Plan" | "Review"))
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Assignments require a manager and a lane.",
        ));
    }
    let project = from.project_id.clone();
    drop(data);
    if let Some(parent) = reply_to {
        if !parent
            .strip_prefix("peer:")
            .is_some_and(|v| Uuid::parse_str(v).is_ok())
        {
            return Err(error(StatusCode::BAD_REQUEST, "Invalid reply reference."));
        }
        let belongs_to_pair =
            [(source, target), (target, source)]
                .iter()
                .any(|(recipient, sender)| {
                    let Ok(dir) = registry.directory(recipient) else {
                        return false;
                    };
                    ["", "held"].iter().any(|folder| {
                        ["json", "closed", "expired"].iter().any(|ext| {
                            let file = dir.join("mail").join(folder).join(format!(
                                "{}.{ext}",
                                tiller_native_sessions::mail_filename::stem(parent)
                            ));
                            fs::File::open(file)
                                .ok()
                                .and_then(|f| serde_json::from_reader::<_, Value>(f).ok())
                                .is_some_and(|mail| {
                                    mail["source"] == *sender
                                        && mail["target"] == *recipient
                                        && mail["key"] == parent
                                })
                        })
                    })
                });
        if !belongs_to_pair {
            return Err(error(
                StatusCode::CONFLICT,
                "This message belongs to a different conversation.",
            ));
        }
    }
    let entries = registry.entries(source).map_err(native_error)?;
    let entry = entries
        .last()
        .filter(|e| e["type"] != "session")
        .and_then(|e| e["id"].as_str());
    let key = format!("peer:{}", Uuid::new_v4());
    let at = evidence_now();
    let mut delivery = json!({"reply_to":reply_to,"summary":text.lines().next().unwrap_or("").chars().take(180).collect::<String>(),"assignment":assignment.is_some(),"allow_review_edits":assignment==Some("Build"),"sent_at":at,"expires_at":at+86_400_000,"notify_when_idle":notify,"human_dispatch":true});
    if assignment == Some("Build") {
        delivery["authority"] =
            json!({"root":recipient.cwd,"scope":"reviewed_edits","origin":entry.unwrap_or(&key)});
    }
    registry
        .enqueue_with(target, &key, source, entry, text, delivery, false)
        .map_err(native_error)?;
    ledger::append(&app.runtime,&[json!({"at":at,"entity":"session_mail","action":"sent","id":key,"chat":source,"entry":entry,"target":target,"project":project})]).map_err(native_error)?;
    wake_addressed(app, target).await;
    Ok(Json(
        json!({"exchange_id":key,"chat_id":target,"queued":true}),
    ))
}

pub(super) async fn inbox(State(app): State<Arc<App>>, Path(pid): Path<String>) -> ResultJson {
    let root = project_root(&app, &pid).await?;
    let registry = app.engine.native_registry();
    let rows=tokio::task::spawn_blocking(move||->io::Result<Vec<Value>>{
        let mut rows=Vec::new();
        for recipient in registry.inbox_sessions(&root)? {
            let dir=registry.directory(&recipient.id)?.join("mail");
            for (folder,held) in [(dir.clone(),false),(dir.join("held"),true)]{
                let files=match fs::read_dir(folder){Ok(files)=>files,Err(e) if e.kind()==io::ErrorKind::NotFound=>continue,Err(e)=>return Err(e)};
                for file in files{
                    let path=file?.path();
                    if !path.file_name().and_then(|s|s.to_str()).is_some_and(|s|s.starts_with(&tiller_native_sessions::mail_filename::stem("peer:"))) || !matches!(path.extension().and_then(|s|s.to_str()),Some("json"|"closed"|"expired")){continue}
                    let mail:Value=serde_json::from_reader(fs::File::open(&path)?)?;
                    let Some(sender)=mail["source"].as_str() else{continue};
                    if recipient.cwd != root && (!registry.worktree_peers(sender, &recipient.id) || registry.get(sender)?.cwd != root) {
                        continue;
                    }
                    let Some(key)=mail["key"].as_str() else{continue};
                    if path.file_stem().and_then(|s|s.to_str())!=Some(tiller_native_sessions::mail_filename::stem(key).as_str()) || !key.starts_with("peer:"){continue}
                    let sender_mail=registry.directory(sender)?.join("mail");
                    let mut reply:Option<Value>=None;
                    for prefix in ["result","reply"] {
                        match fs::File::open(sender_mail.join(tiller_native_sessions::mail_filename::envelope(format!("{prefix}:{key}")))) {
                            Ok(file) => {
                                reply=Some(serde_json::from_reader(file)?);
                                break;
                            }
                            Err(e) if e.kind()==io::ErrorKind::NotFound => (),
                            Err(e) => return Err(e),
                        }
                    }
                    let idle_file=registry.directory(sender)?.join("mail").join(tiller_native_sessions::mail_filename::envelope(format!("idle:{key}")));
                    let idle:Option<Value>=match fs::File::open(idle_file){Ok(f)=>Some(serde_json::from_reader(f)?),Err(e) if e.kind()==io::ErrorKind::NotFound=>None,Err(e)=>return Err(e)};
                    let state=match path.extension().and_then(|s|s.to_str()){
                        Some("closed")=>"Refused",Some("expired")=>"Expired",_ if held=>"Held",_ if reply.is_some()=>"Replied",_ if path.with_extension("received").exists()=>"Received",_=>"Queued"
                    };
                    rows.push(json!({"id":key,"from":sender,"to":recipient.id,"entry":mail["origin_entry"],"at":mail["delivery"]["sent_at"],"reply_to":mail["delivery"]["reply_to"],"question":mail["text"],"summary":mail["delivery"]["summary"],"sender_mode":mail["delivery"]["mode"],"status":state,"reply":reply.as_ref().map(|r|&r["text"]),"reply_entry":reply.as_ref().map(|r|&r["origin_entry"]),"idle_at":idle.as_ref().map(|r|&r["delivery"]["sent_at"]),"idle_entry":idle.as_ref().map(|r|&r["origin_entry"])}));
                }
            }
        }
        rows.sort_by_key(|r|std::cmp::Reverse(r["at"].as_u64()));
        Ok(rows)
    }).await.map_err(|e|error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))?.map_err(native_error)?;
    Ok(Json(json!({"version":1,"messages":rows})))
}

pub(super) async fn stop_owner(
    State(app): State<Arc<App>>,
    Path((pid, id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<Release>,
) -> ResultJson {
    origin(&app, &headers)?;
    let registry = registry_for(&app, &pid, &id).await?;
    let mut jobs = app.chat_jobs.lock().await;
    let owner = registry.owner(&id).map_err(native_error)?;
    if Uuid::parse_str(&input.epoch).is_err()
        || owner.as_ref().is_none_or(|v| v["epoch"] != input.epoch)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "The session owner changed. Refresh before stopping it.",
        ));
    }
    let dir = registry.directory(&id).map_err(native_error)?;
    let data = app.data.lock().await;
    let has_pending = data.chats.iter().any(|chat| {
        chat.pending_attempt
            .as_ref()
            .is_some_and(|attempt| attempt.transcript_id == id)
    });
    let chat_job = jobs
        .iter()
        .find(|(chat_id, job)| {
            job.live_session.as_deref() == Some(id.as_str())
                && data
                    .chats
                    .iter()
                    .find(|chat| &chat.id == *chat_id)
                    .and_then(|chat| chat.pending_attempt.as_ref())
                    .is_some_and(|attempt| {
                        attempt.transcript_id == id && attempt.dispatch_id == job.turn_id
                    })
        })
        .map(|(chat, _)| chat.clone());
    drop(data);
    if let Some(chat) = chat_job {
        let turn_id = input.turn_id.ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "The reply changed. Refresh before stopping it.",
            )
        })?;
        drop(jobs);
        return super::stop_chat_turn(
            State(app),
            Path(chat),
            headers,
            Json(super::ChatTurnStop { turn_id, expected_dispatch_id: None }),
        )
        .await;
    }
    if input.turn_id.is_some() || has_pending {
        return Err(error(
            StatusCode::CONFLICT,
            "The reply changed. Refresh before stopping it.",
        ));
    }
    let job = jobs
        .values_mut()
        .find(|job| job.live_session.as_deref() == Some(&id));
    let preview = job.as_ref().map(|job| {
        job.preview
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    });
    continuity::atomic(&dir.join(format!("stop-{}", input.epoch)), b"stop")
        .map_err(native_error)?;
    if let (Some(job), Some(preview)) = (job, preview) {
        job.interrupted_preview.get_or_insert(preview);
    }
    drop(jobs);
    ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session","chat":id,"project":pid,"action":"stop requested"})]).map_err(native_error)?;
    Ok(Json(json!({"requested":true})))
}

pub(super) async fn review_history(State(app): State<Arc<App>>) -> ResultJson {
    let ids = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .map(|c| c.id.clone())
        .collect::<Vec<_>>();
    let registry = app.engine.native_registry();
    let rows=tokio::task::spawn_blocking(move||->io::Result<Vec<Value>>{
        let mut rows=Vec::new();
        for id in ids {
            let Ok(dir)=registry.directory(&id) else{continue};
            let files=match fs::read_dir(dir.join("approvals")){Ok(files)=>files,Err(e) if e.kind()==io::ErrorKind::NotFound=>continue,Err(e)=>return Err(e)};
            let owner=registry.owner(&id)?;
            for file in files{
                let file=file?;let name=file.file_name();
                let Some(stem)=name.to_str().and_then(|s|s.strip_suffix(".closed.json").or_else(||s.strip_suffix(".pending.json"))) else{continue};
                if Uuid::parse_str(stem).is_err(){continue}
                let item:Value=serde_json::from_reader(fs::File::open(file.path())?)?;
                let answer=match fs::File::open(dir.join("approvals").join(format!("{stem}.answer.json"))){Ok(f)=>Some(serde_json::from_reader::<_,Value>(f)?),Err(e) if e.kind()==io::ErrorKind::NotFound=>None,Err(e)=>return Err(e)};
                let status=match answer.as_ref(){
                    Some(a) if a["approved"]==true=>"Approved",Some(_)=>"Denied",
                    None if name.to_string_lossy().ends_with(".pending.json") && owner.as_ref().is_some_and(|o|o["epoch"]==item["epoch"])=>continue,
                    None=>"Expired"
                };
                rows.push(json!({"id":stem,"chat":id,"entry":item["entry"],"path":item["path"],"tool":item["tool"],"status":status,"at":answer.as_ref().and_then(|a|a["at"].as_u64()).or(item["requested_ms"].as_u64())}));
            }
        }
        rows.sort_by_key(|r|std::cmp::Reverse(r["at"].as_u64()));
        Ok(rows)
    }).await.map_err(|e|error(StatusCode::INTERNAL_SERVER_ERROR,e.to_string()))?.map_err(native_error)?;
    Ok(Json(json!({"reviews":rows})))
}

#[cfg(test)]
mod mail_expiry_tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn launch_skips_only_an_exact_disposed_admission() {
        let temp = tempfile::tempdir().unwrap();
        let registry = Registry::at(temp.path());
        let session = registry.create(temp.path()).unwrap();
        let mail = registry.directory(&session.id).unwrap().join("mail");
        let recovery = mail.join("recovery");
        fs::create_dir_all(&recovery).unwrap();
        let key = format!("peer:{}", Uuid::new_v4());
        let nonce = Uuid::new_v4().to_string();
        let name = format!("admission-{:x}.json", Sha256::digest(key.as_bytes()));
        fs::write(
            mail.join(tiller_native_sessions::mail_filename::envelope(&key)),
            json!({"version":1,"target":session.id,"key":key}).to_string(),
        )
        .unwrap();
        fs::write(
            recovery.join(&name),
            json!({"version":1,"session":session.id,"key":key,"nonce":nonce}).to_string(),
        )
        .unwrap();
        assert!(!admissions_allow_launch(&registry, &session.id, &recovery).unwrap());
        registry
            .record_no_redelivery(&session.id, &key, &nonce, &nonce)
            .unwrap();
        assert!(admissions_allow_launch(&registry, &session.id, &recovery).unwrap());
        assert!(
            recovery.join(&name).exists(),
            "the disposed admission is retained"
        );
        fs::write(recovery.join("admission-malformed.json"), b"not-json").unwrap();
        assert!(!admissions_allow_launch(&registry, &session.id, &recovery).unwrap_or(false));
    }

    #[test]
    fn recovery_status_reports_unknown_and_observed_without_message_contents() {
        use sha2::{Digest, Sha256};
        let temp = tempfile::tempdir().unwrap();
        let registry = Registry::at(temp.path());
        let session = registry.create(temp.path()).unwrap();
        let dir = registry
            .directory(&session.id)
            .unwrap()
            .join("mail/recovery");
        fs::create_dir_all(&dir).unwrap();
        let key = "peer:example";
        let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
        fs::write(
            dir.join(format!("admission-{digest}.json")),
            json!({"session":session.id,"key":key,"nonce":"private-nonce"}).to_string(),
        )
        .unwrap();
        fs::write(dir.join("settlement-one.json"), "private message").unwrap();
        let unknown = mail_recovery_status(&registry, &session.id, None)
            .unwrap()
            .unwrap();
        assert_eq!(unknown["unknownAdmissions"], 1);
        assert_eq!(unknown["pendingSettlements"], 1);
        assert!(!unknown.to_string().contains("private"));
        fs::write(
            dir.parent()
                .unwrap()
                .join(tiller_native_sessions::mail_filename::envelope(&key)),
            json!({"key":key,"target":session.id,"source":"service"}).to_string(),
        )
        .unwrap();
        assert_eq!(
            mail_recovery_status(&registry, &session.id, None)
                .unwrap()
                .unwrap()["unknownDeliveries"][0]["source"],
            "service"
        );
        fs::write(
            dir.parent()
                .unwrap()
                .join(tiller_native_sessions::mail_filename::envelope(&key)),
            json!({"key":key,"target":"other","source":"wrong"}).to_string(),
        )
        .unwrap();
        assert!(
            mail_recovery_status(&registry, &session.id, None)
                .unwrap()
                .unwrap()["unknownDeliveries"][0]["source"]
                .is_null()
        );
        fs::write(dir.join(format!("admission-{digest}.json")),
            json!({"session":session.id,"key":key,"nonce":"private-nonce","epoch":"owner-a","at":evidence_now()}).to_string()).unwrap();
        let active = mail_recovery_status(
            &registry,
            &session.id,
            Some(&json!({"epoch":"owner-a","busy":true})),
        )
        .unwrap()
        .unwrap();
        assert_eq!(active["activeAdmissions"], 1);
        assert_eq!(active["unknownAdmissions"], 0);
        assert_eq!(
            mail_recovery_status(&registry, &session.id, Some(&json!({"epoch":"owner-b"})))
                .unwrap()
                .unwrap()["unknownAdmissions"],
            1
        );
        fs::write(dir.join(format!("observed-{digest}.json")),
            json!({"session":session.id,"key":key,"nonce":"private-nonce","operationId":"operation"}).to_string()).unwrap();
        assert_eq!(
            mail_recovery_status(&registry, &session.id, None)
                .unwrap()
                .unwrap()["unknownAdmissions"],
            0
        );
    }

    #[test]
    fn held_message_expires_once_and_the_sender_gets_its_receipt() {
        let temp = tempfile::tempdir().unwrap();
        let registry = Registry::at(temp.path());
        let sender = registry.create(temp.path()).unwrap();
        let receiver = registry.create(temp.path()).unwrap();
        let key = format!("peer:{}", Uuid::new_v4());
        registry
            .enqueue_with(
                &receiver.id,
                &key,
                &sender.id,
                None,
                "Question",
                json!({"expires_at":100}),
                true,
            )
            .unwrap();
        assert!(
            expire_held_letters(&registry, &receiver.id, 99)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            expire_held_letters(&registry, &receiver.id, 100).unwrap(),
            [(sender.id.clone(), key.clone())]
        );
        assert!(
            expire_held_letters(&registry, &receiver.id, 101)
                .unwrap()
                .is_empty()
        );
        assert!(
            registry
                .directory(&receiver.id)
                .unwrap()
                .join("mail/held")
                .join(format!(
                    "{}.expired",
                    tiller_native_sessions::mail_filename::stem(&key)
                ))
                .is_file()
        );
        let receipt = registry.directory(&sender.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!("expired:{key}")),
        );
        let envelope: Value = serde_json::from_reader(fs::File::open(receipt).unwrap()).unwrap();
        assert_eq!(envelope["source"], receiver.id);
        assert_eq!(envelope["target"], sender.id);
    }
}

#[cfg(test)]
mod manager_defect_tests {
    use super::*;

    #[test]
    fn configured_pi_provider_keeps_saved_tool_steps_with_its_reply() {
        let runtime = tempfile::tempdir().unwrap();
        let registry = Registry::at(runtime.path());
        let session = registry.create(runtime.path()).unwrap();
        let entries = [
            json!({"type":"session","id":session.id,"version":3,"cwd":session.cwd}),
            json!({"type":"message","id":"u","message":{"role":"user","content":"Check the team."}}),
            json!({"type":"message","id":"c","parentId":"u","message":{"role":"assistant","provider":"openai-codex","content":[{"type":"toolCall","id":"call","name":"pa_status","arguments":{}}]}}),
            json!({"type":"message","id":"r","parentId":"c","message":{"role":"toolResult","toolName":"pa_status","toolCallId":"call","content":[{"type":"text","text":"Build is ready."}]}}),
            json!({"type":"message","id":"a","parentId":"r","message":{"role":"assistant","provider":"openai-codex","content":[{"type":"text","text":"The build is ready."}]}}),
        ];
        fs::write(
            registry
                .directory(&session.id)
                .unwrap()
                .join(format!("fixture_{}.jsonl", session.id)),
            entries
                .iter()
                .map(|entry| format!("{entry}\n"))
                .collect::<String>(),
        )
        .unwrap();
        let mut chat = new_chat(session.id, None);
        add_message(&mut chat, "You", "Check the team.", None);
        add_message(&mut chat, "openai-codex", "The build is ready.", None);
        bind_turn(&mut chat, &entries, 0);

        let projected = super::super::project_chat(&chat, &registry, &HashSet::new());
        let reply = &projected["messages"][1];
        assert_eq!(reply["native_entry"], "a");
        assert_eq!(reply["steps"][0]["tool"], "pa_status");
        assert_eq!(reply["steps"][0]["output"], "Build is ready.");
    }

    #[test]
    fn external_history_is_bound_once_with_native_ids_and_correct_providers() {
        let mut chat = super::super::new_chat("session".into(), None);
        let entries = vec![
            json!({"type":"message","id":"u","parentId":null,"message":{"role":"user","content":"hello"}}),
            json!({"type":"message","id":"a","parentId":"u","message":{"role":"assistant","provider":"claude-code-cli","content":[{"type":"text","text":"answer"}]}}),
        ];
        bind_external_history(&mut chat, &entries);
        assert_eq!(chat.messages.len(), 2);
        assert_eq!(chat.messages[0].native_entry.as_deref(), Some("u"));
        assert_eq!(chat.messages[1].native_entry.as_deref(), Some("a"));
        assert_eq!(chat.messages[1].speaker, "Claude");
        bind_external_history(&mut chat, &entries);
        assert_eq!(chat.messages.len(), 2);
        let mut legacy = super::super::new_chat("legacy".into(), None);
        add_message(&mut legacy, "You", "Existing legacy content", None);
        bind_external_history(&mut legacy, &entries);
        assert_eq!(legacy.messages.len(), 1);
        assert_eq!(legacy.messages[0].text, "Existing legacy content");
        let terminal = vec![
            json!({"type":"message","id":"old","parentId":null,"message":{"role":"user","content":"Existing legacy content"}}),
            json!({"type":"custom","id":"terminal-marker","parentId":"old","customType":"tiller.terminal-turn","data":{"version":1}}),
            json!({"type":"message","id":"terminal-user","parentId":"terminal-marker","message":{"role":"user","content":"Terminal question"}}),
            json!({"type":"message","id":"terminal-answer","parentId":"terminal-user","message":{"role":"assistant","provider":"openai-codex","content":[{"type":"text","text":"Terminal answer"}]}}),
        ];
        bind_external_history(&mut legacy, &terminal);
        assert_eq!(legacy.messages.len(), 3);
        assert_eq!(legacy.messages[0].text, "Existing legacy content");
        assert_eq!(
            legacy.messages[1].native_entry.as_deref(),
            Some("terminal-user")
        );
        assert_eq!(
            legacy.messages[2].native_entry.as_deref(),
            Some("terminal-answer")
        );
        bind_external_history(&mut legacy, &terminal);
        assert_eq!(legacy.messages.len(), 3);
    }
    #[test]
    fn failed_assistant_reply_keeps_its_error_in_session_history() {
        let entry = json!({"id":"entry","type":"message","timestamp":"2026-12-07T23:14:00Z","message":{"role":"assistant","stopReason":"error","errorMessage":"Model unavailable","content":[]}});
        let row = session_entry_row(&entry, &std::collections::HashMap::new()).unwrap();
        assert_eq!(row["error"], true);
        assert_eq!(row["stopReason"], "error");
        assert_eq!(row["text"], "Model unavailable");
        let succeeded = json!({"id":"ok","type":"message","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"recovered"}]}});
        let successful_row =
            session_entry_row(&succeeded, &std::collections::HashMap::new()).unwrap();
        assert_eq!(successful_row["stopReason"], "stop");
        let sensitive = json!({"id":"entry","type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"api_key=01234567890123456789","content":[]}});
        let hidden = session_entry_row(&sensitive, &std::collections::HashMap::new()).unwrap();
        assert!(
            !hidden["text"]
                .as_str()
                .unwrap()
                .contains("01234567890123456789")
        );
    }
    #[test]
    fn reply_row_preserves_pi_entry_timestamp() {
        let entry = json!({"id":"entry","type":"message","timestamp":"2026-12-07T23:14:00Z","message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}});
        let row = session_entry_row(&entry, &std::collections::HashMap::new()).unwrap();
        assert_eq!(row["at"], "2026-12-07T23:14:00Z");
    }
}

#[cfg(test)]
mod shown_title_tests {
    use super::*;

    #[tokio::test]
    async fn the_command_center_never_shows_a_key_kept_in_an_old_title() {
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::open(root.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let session = app.engine.native_registry().create(root.path()).unwrap();
        let mut chat = new_chat(session.id.clone(), None);
        chat.title = "Deploy with 0123456789abcdef0123456789abcdefFixture today".into();
        app.data.lock().await.chats.push(chat);
        let Json(board) = overview(State(app.clone())).await.unwrap();
        assert!(!board.to_string().contains("0123456789abcdef"), "{board}");
        assert!(
            board.to_string().contains("Deploy with [hidden] today"),
            "{board}"
        );
    }
}

//! Versioned extension service. Never expose the human desktop router on this socket.
use super::*;
#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
#[cfg(unix)]
use tokio::net::UnixStream;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{Duration, timeout},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    v: u8,
    session: String,
    epoch: String,
    entry: String,
    operation: String,
    request: String,
    args: Value,
}

// All of these records are saved by the native mail owner. The caller must
// also establish that `terminal` is on the branch after `delivery`.
fn premium_settlement_evidence(
    source: &str, entry: &str, saved: &Value, admission: &Value, observed: &Value,
    completed: &Value, delivery: &Value, terminal: &Value,
) -> Result<(), String> {
    let key = saved["key"].as_str().filter(|key| key.starts_with("peer:")).ok_or("Invalid premium delivery")?;
    let nonce = saved["nonce"].as_str().filter(|nonce| Uuid::parse_str(nonce).is_ok()).ok_or("Invalid premium admission nonce")?;
    let epoch = saved["epoch"].as_str().filter(|epoch| Uuid::parse_str(epoch).is_ok()).ok_or("Invalid premium admission epoch")?;
    let operation = observed["operationId"].as_str().filter(|value| Uuid::parse_str(value).is_ok()).ok_or("Invalid premium operation")?;
    let reason = terminal["message"]["stopReason"].as_str().ok_or("Missing terminal provider result")?;
    if saved["version"] != 1 || admission["version"] != 1 || observed["version"] != 1 || completed["version"] != 1
        || saved["session"] != source || admission["session"] != source || observed["session"] != source || completed["session"] != source
        || saved["entry"] != entry || saved["operation"] != "delivery_settled"
        || saved["key"] != key || admission["key"] != key || observed["key"] != key || completed["key"] != key
        || admission["nonce"] != nonce || observed["nonce"] != nonce || completed["nonce"] != nonce || admission["epoch"] != epoch
        || completed["request"] != saved["request"] || saved["args"]["key"] != key
        || saved["args"]["delivery_entry"] != saved["deliveryEntry"]
        || delivery["type"] != "custom_message" || delivery["customType"] != "tiller.delivery"
        || delivery["id"] != saved["deliveryEntry"] || delivery["details"]["key"] != key
        || delivery["details"]["tillerMailNonce"] != nonce
        || terminal["type"] != "message" || terminal["message"]["role"] != "assistant"
        || !matches!(reason, "stop" | "error" | "aborted")
        || saved["args"]["aborted"].as_bool() != Some(reason == "aborted")
        || operation.is_empty()
    {
        return Err("Saved premium review settlement does not match its terminal operation".into());
    }
    Ok(())
}

#[test]
fn premium_settlement_rejects_forged_delivery_operation_and_terminal_records() {
    let nonce = "00000000-0000-4000-8000-000000000001";
    let epoch = "00000000-0000-4000-8000-000000000002";
    let operation = "00000000-0000-4000-8000-000000000003";
    let key = "peer:00000000-0000-4000-8000-000000000004";
    let saved = json!({"version":1,"session":"reviewer","entry":"leaf","deliveryEntry":"delivery","key":key,"nonce":nonce,"epoch":epoch,"operation":"delivery_settled","request":"request","args":{"key":key,"delivery_entry":"delivery","aborted":false}});
    let admission = json!({"version":1,"session":"reviewer","key":key,"nonce":nonce,"epoch":epoch});
    let observed = json!({"version":1,"session":"reviewer","key":key,"nonce":nonce,"operationId":operation});
    let completed = json!({"version":1,"session":"reviewer","request":"request","key":key,"nonce":nonce});
    let delivery = json!({"type":"custom_message","id":"delivery","customType":"tiller.delivery","details":{"key":key,"tillerMailNonce":nonce}});
    let terminal = json!({"type":"message","message":{"role":"assistant","stopReason":"stop"}});
    let verify = |saved:&Value, admission:&Value, observed:&Value, completed:&Value, delivery:&Value, terminal:&Value| {
        premium_settlement_evidence("reviewer", "leaf", saved, admission, observed, completed, delivery, terminal)
    };
    assert!(verify(&saved,&admission,&observed,&completed,&delivery,&terminal).is_ok());
    let mut bad = observed.clone(); bad["nonce"] = json!("other");
    assert!(verify(&saved,&admission,&bad,&completed,&delivery,&terminal).is_err());
    bad = observed.clone(); bad["operationId"] = json!("not-an-operation");
    assert!(verify(&saved,&admission,&bad,&completed,&delivery,&terminal).is_err());
    bad = delivery.clone(); bad["id"] = json!("other");
    assert!(verify(&saved,&admission,&observed,&completed,&bad,&terminal).is_err());
    bad = terminal.clone(); bad["message"]["stopReason"] = json!("toolUse");
    assert!(verify(&saved,&admission,&observed,&completed,&delivery,&bad).is_err());
    bad = admission.clone(); bad["epoch"] = json!("00000000-0000-4000-8000-000000000005");
    assert!(verify(&saved,&bad,&observed,&completed,&delivery,&terminal).is_err());
    bad = completed.clone(); bad["request"] = json!("other");
    assert!(verify(&saved,&admission,&observed,&bad,&delivery,&terminal).is_err());
}

fn approved_exact(
    directory: &FsPath,
    call: &Call,
    context: &Value,
    tool: &str,
) -> Result<(), String> {
    let folder = directory.join("approvals");
    let files = fs::read_dir(&folder).map_err(|_| "Dependency approval is unavailable")?;
    for file in files.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        let Some(id) = name
            .strip_suffix(".closed.json")
            .filter(|id| Uuid::parse_str(id).is_ok())
        else {
            continue;
        };
        if !file.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(request) = fs::read(file.path())
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(io::Error::other))
        else {
            continue;
        };
        if request["id"] != id
            || request["session"] != call.session
            || request["epoch"] != call.epoch
            || request["entry"] != call.entry
            || request["tool"] != tool
            || request["call"] != call.request
            || request["input"] != call.args
            || request["approval_context"] != *context
        {
            continue;
        }
        let Ok(answer) = fs::read(folder.join(format!("{id}.answer.json")))
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(io::Error::other))
        else {
            continue;
        };
        if answer["approved"] == true
            && answer["session"] == call.session
            && answer["entry"] == call.entry
            && answer["epoch"] == call.epoch
            && (answer["id"].is_null() || answer["id"] == id)
        {
            return Ok(());
        }
    }
    Err("Approve this exact request before proceeding.".into())
}

#[test]
fn team_dependency_approval_binds_call_input_epoch_and_lockfile() {
    let dir = tempfile::tempdir().unwrap();
    let approvals = dir.path().join("approvals");
    fs::create_dir(&approvals).unwrap();
    let id = Uuid::new_v4().to_string();
    let call = Call {
        v: 1,
        session: "session".into(),
        epoch: "epoch".into(),
        entry: "entry".into(),
        operation: "prepare_npm_dependencies".into(),
        request: "tool-call".into(),
        args: json!({}),
    };
    let context = json!({"sha256":"hash","archives":0,"packages":[],"morePackages":false});
    fs::write(approvals.join(format!("{id}.closed.json")),json!({"id":id,"session":"session","epoch":"epoch","entry":"entry","tool":"prepare_npm_dependencies","call":"tool-call","input":{},"approval_context":context}).to_string()).unwrap();
    fs::write(
        approvals.join(format!("{id}.answer.json")),
        json!({"id":id,"session":"session","epoch":"epoch","entry":"entry","approved":true})
            .to_string(),
    )
    .unwrap();
    assert!(approved_exact(dir.path(), &call, &context, "prepare_npm_dependencies").is_ok());
    fs::write(
        approvals.join(format!("{id}.answer.json")),
        json!({"id":id,"session":"session","epoch":"epoch","entry":"entry","approved":false})
            .to_string(),
    )
    .unwrap();
    assert!(approved_exact(dir.path(), &call, &context, "prepare_npm_dependencies").is_err());
    fs::write(
        approvals.join(format!("{id}.answer.json")),
        json!({"id":id,"session":"session","epoch":"epoch","entry":"entry","approved":true})
            .to_string(),
    )
    .unwrap();
    assert!(
        approved_exact(
            dir.path(),
            &call,
            &json!({"sha256":"changed"}),
            "prepare_npm_dependencies"
        )
        .is_err()
    );
    let wrong = Call {
        request: "other-call".into(),
        ..call
    };
    assert!(approved_exact(dir.path(), &wrong, &context, "prepare_npm_dependencies").is_err());
}

#[cfg(unix)]
pub(super) fn start(app: &Arc<App>) -> io::Result<()> {
    let dir = app.runtime.join("native-v1");
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    // Bind both private services without replacing a live listener or an unrelated file.
    // If the second bind fails, dropping the first listener leaves only a stale socket,
    // which the next attempt can safely recognize and remove.
    let live = super::native_live::bind(app)?;
    let listener = super::native_live::bind_socket(&dir.join("service.sock"))?;
    super::native_live::listen(app, live);
    let app = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let Some(app) = app.upgrade() else { break };
            tokio::spawn(async move {
                let _ = serve(stream, app).await;
            });
        }
    });
    Ok(())
}

#[cfg(windows)]
pub(super) fn start(app: &Arc<App>) -> io::Result<()> {
    use tiller_native_sessions::{
        windows_pipe,
        windows_private_dir::{NativeEndpoint, native_endpoint},
    };
    let live = super::native_live::bind(app)?;
    let service = windows_pipe::bind(&native_endpoint(&app.runtime, NativeEndpoint::Service)?)?;
    super::native_live::listen(app, live);
    let weak = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Ok(stream) = windows_pipe::accept(&service).await {
            let Some(app) = weak.upgrade() else { break };
            tokio::spawn(async move {
                let _ = serve_windows(stream, app).await;
            });
        }
    });
    Ok(())
}

#[cfg(unix)]
async fn serve(stream: UnixStream, app: Arc<App>) -> io::Result<()> {
    let pid = stream
        .peer_cred()?
        .pid()
        .ok_or_else(|| io::Error::other("Missing local peer PID"))?;
    serve_authenticated(stream, pid, None, app).await
}

#[cfg(windows)]
async fn serve_windows(
    stream: tiller_native_sessions::windows_pipe::ServerStream,
    app: Arc<App>,
) -> io::Result<()> {
    let pid = tiller_native_sessions::windows_pipe::client_process_id(&stream)?;
    let (guard, start) = tiller_native_sessions::windows_process_identity::guard_process(pid)?;
    if tiller_native_sessions::windows_pipe::client_process_id(&stream)? != pid {
        return Err(io::Error::other("Native pipe client changed"));
    }
    let pid = i32::try_from(pid).map_err(io::Error::other)?;
    let result = serve_authenticated(stream, pid, Some(&start), app).await;
    drop(guard);
    result
}

// Only a transport that has obtained the peer PID from the kernel may call
// this shared request handler.
async fn serve_authenticated(
    mut stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
    pid: i32,
    expected_start: Option<&str>,
    app: Arc<App>,
) -> io::Result<()> {
    let mut line = Vec::new();
    let mut reader = BufReader::new((&mut stream).take(32769));
    timeout(Duration::from_secs(3), reader.read_until(b'\n', &mut line)).await??;
    let result = if line.len() > 32768 || line.last() != Some(&b'\n') {
        Err("Invalid native protocol frame".into())
    } else {
        match serde_json::from_slice::<Call>(&line) {
            Ok(call)
                if expected_start.is_some_and(|start| {
                    !app.engine
                        .native_registry()
                        .owner(&call.session)
                        .ok()
                        .flatten()
                        .is_some_and(|owner| {
                            super::native_peer::matches(&owner, pid, &call.epoch, Some(start))
                        })
                }) =>
            {
                Err("Writer process identity changed".into())
            }
            Ok(call)
                if matches!(
                    call.operation.as_str(),
                    "prepare_npm_dependencies" | "script_run"
                ) =>
            {
                let mut disconnect = [0; 1];
                tokio::select! {
                    response = handle(&app, pid, call) => response,
                    _ = stream.read(&mut disconnect) => return Ok(()),
                }
            }
            Ok(call) => handle(&app, pid, call).await,
            Err(_) => Err("Invalid native protocol request".into()),
        }
    };
    let reply = match result {
        Ok(result) => json!({"v":1,"result":result}),
        Err(problem) => json!({"v":1,"error":problem}),
    };
    let mut bytes = serde_json::to_vec(&reply)?;
    bytes.push(b'\n');
    stream.write_all(&bytes).await
}

fn allows_reviewed_assignment(
    mail: &Value,
    entry: &Value,
    session: &str,
    cwd: &FsPath,
    now: u64,
) -> bool {
    let delivery = &mail["delivery"];
    let bound = delivery.get("authority").is_some_and(|authority| {
        authority["root"]
            .as_str()
            .is_some_and(|root| FsPath::new(root) == cwd)
            && authority["scope"] == "reviewed_edits"
            && authority["origin"]
                .as_str()
                .is_some_and(|entry| !entry.is_empty())
            && entry["details"]["origin_entry"] == mail["origin_entry"]
            && (authority["origin"] == mail["origin_entry"]
                || (mail["origin_entry"].is_null() && authority["origin"] == mail["key"]))
    });
    bound
        && mail["target"] == session
        && mail["source"] == entry["details"]["source"]
        && delivery["assignment"] == true
        && delivery["allow_review_edits"] == true
        && delivery["expires_at"].as_u64().is_some_and(|v| v > now)
}

fn session_profile_allows_bash(directory: &FsPath) -> bool {
    session_profile_allows(directory, "bash")
}

fn session_profile_allows(directory: &FsPath, tool: &str) -> bool {
    match fs::read(directory.join("allowed-tools.json")) {
        Ok(bytes) => serde_json::from_slice::<Vec<String>>(&bytes)
            .is_ok_and(|tools| tools.iter().any(|name| name == tool)),
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

fn peer_key(key: &str) -> bool {
    key.strip_prefix("peer:")
        .is_some_and(|id| Uuid::parse_str(id).is_ok())
}

fn reply_request(key: &str) -> Option<&str> {
    key.strip_prefix("result:")
        .or_else(|| key.strip_prefix("reply:"))
        .filter(|request| peer_key(request))
}

fn read_delivery(
    registry: &tiller_native_sessions::Registry,
    session: &str,
    key: &str,
) -> Result<Value, String> {
    let path = registry
        .directory(session)
        .map_err(|e| e.to_string())?
        .join("mail")
        .join(tiller_native_sessions::mail_filename::envelope(&key));
    let file = fs::File::open(path).map_err(|_| "The original delivery receipt is unavailable")?;
    serde_json::from_reader(file).map_err(|_| "Could not read the delivery receipt".into())
}

fn assignment_is_current(
    registry: &tiller_native_sessions::Registry,
    mail: &Value,
    entry: &Value,
    session: &str,
    cwd: &FsPath,
    now: u64,
) -> bool {
    if !allows_reviewed_assignment(mail, entry, session, cwd, now) {
        return false;
    }
    let delivery = &mail["delivery"];
    // Older, initial assignments predate the stable task field.
    if delivery["task"].is_null() || delivery["task"] == mail["key"] {
        return delivery["return_of"].is_null();
    }
    let Some(task) = delivery["task"].as_str().filter(|key| peer_key(key)) else {
        return false;
    };
    read_delivery(registry, session, task).is_ok_and(|root| {
        root["key"] == task
            && root["delivery"]["task"] == task
            && root["delivery"]["return_of"].is_null()
            && root["delivery"]["authority"] == delivery["authority"]
            && root["delivery"]["expires_at"] == delivery["expires_at"]
            && allows_reviewed_assignment(&root, entry, session, cwd, now)
    })
}

struct AssignmentResult {
    author: String,
    receipt: String,
    result: Value,
    assignment: Value,
}

fn assignment_result(
    registry: &tiller_native_sessions::Registry,
    manager: &str,
    cwd: &FsPath,
    result_key: &str,
    now: u64,
) -> Result<AssignmentResult, String> {
    let prior_key =
        reply_request(result_key).ok_or("This turn is not a result from an existing assignment")?;
    let result = read_delivery(registry, manager, result_key)?;
    let author = result["source"]
        .as_str()
        .ok_or("The assignment result has no author")?;
    if result["key"] != result_key
        || result["target"] != manager
        || result["delivery"]["assignment_result"] != prior_key
    {
        return Err("The current message is not a bound assignment result".into());
    }
    let original = read_delivery(registry, author, prior_key)?;
    let origin = json!({"details":{"source":manager,"origin_entry":original["origin_entry"]}});
    if original["key"] != prior_key
        || !assignment_is_current(registry, &original, &origin, author, cwd, now)
        || !original["delivery"]["task"].as_str().is_some_and(peer_key)
        || original["delivery"]["task"] != result["delivery"]["task"]
        || registry.get(author).map_err(|e| e.to_string())?.cwd != cwd
    {
        return Err(
            "The original assignment is expired or no longer matches the author and project".into(),
        );
    }
    Ok(AssignmentResult {
        author: author.to_owned(),
        receipt: result_key.to_owned(),
        result,
        assignment: original,
    })
}

fn assignment_review_result(
    registry: &tiller_native_sessions::Registry,
    manager: &str,
    reviewer: &str,
    cwd: &FsPath,
    request: &str,
    mail: &Value,
    now: u64,
) -> Result<AssignmentResult, String> {
    let key = mail["delivery"]["review_of"]
        .as_str()
        .ok_or("No assignment review request")?;
    let result = assignment_result(registry, manager, cwd, key, now)?;
    if mail["key"] != request
        || mail["source"] != manager
        || mail["target"] != reviewer
        || mail["delivery"]["task"] != result.assignment["delivery"]["task"]
        || mail["delivery"]["expires_at"] != result.assignment["delivery"]["expires_at"]
        || reviewer == result.author
        || registry.get(reviewer).map_err(|e| e.to_string())?.cwd != cwd
    {
        return Err("This review does not match the current assignment".into());
    }
    Ok(result)
}

fn bound_result(
    registry: &tiller_native_sessions::Registry,
    manager: &str,
    cwd: &FsPath,
    key: &str,
    now: u64,
) -> Result<(Value, Value), String> {
    let request = key
        .strip_prefix("result:")
        .filter(|key| peer_key(key))
        .ok_or("This delivery is not an assignment or review result")?;
    let mail = read_delivery(registry, manager, key)?;
    if mail["key"] != key || mail["target"] != manager {
        return Err("The result does not belong to this Manager".into());
    }
    let result = if mail["delivery"]["review_result"] == request {
        let reviewer = mail["source"].as_str().ok_or("The review has no author")?;
        let review = read_delivery(registry, reviewer, request)?;
        assignment_review_result(registry, manager, reviewer, cwd, request, &review, now)?
    } else {
        assignment_result(registry, manager, cwd, key, now)?
    };
    if mail["delivery"]["task"] != result.assignment["delivery"]["task"] {
        return Err("The result belongs to a different assignment".into());
    }
    Ok((mail, result.assignment))
}

fn queued_assignment_delivery(
    registry: &tiller_native_sessions::Registry,
    recipient: &str,
    key: &str,
) -> Result<Option<Value>, String> {
    let mail = registry
        .directory(recipient)
        .map_err(|e| e.to_string())?
        .join("mail");
    for dir in [mail.clone(), mail.join("held")] {
        for extension in ["json", "closed", "expired"] {
            match fs::File::open(dir.join(format!(
                "{}.{extension}",
                tiller_native_sessions::mail_filename::stem(key)
            ))) {
                Ok(file) => {
                    return serde_json::from_reader(file)
                        .map(Some)
                        .map_err(|_| "Could not read the existing assignment delivery".into());
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error.to_string()),
            }
        }
    }
    Ok(None)
}

#[test]
fn worker_authority_requires_a_current_bound_assignment() {
    let entry = json!({"details":{"source":"manager","origin_entry":"human"}});
    let mut mail = json!({"source":"manager","target":"lane","origin_entry":"human",
        "delivery":{"assignment":true,"allow_review_edits":true,"expires_at":11,
        "authority":{"root":"/fixture","origin":"human","scope":"reviewed_edits"}}});
    let root = FsPath::new("/fixture");
    assert!(allows_reviewed_assignment(&mail, &entry, "lane", root, 10));
    assert!(!allows_reviewed_assignment(&mail, &entry, "lane", root, 11));
    assert!(!allows_reviewed_assignment(
        &mail, &entry, "other", root, 10
    ));
    assert!(!allows_reviewed_assignment(
        &mail,
        &entry,
        "lane",
        FsPath::new("/other"),
        10
    ));
    let scope = mail["delivery"]
        .as_object_mut()
        .unwrap()
        .remove("authority")
        .unwrap();
    assert!(!allows_reviewed_assignment(&mail, &entry, "lane", root, 10));
    mail["delivery"]["authority"] = scope;
    mail["delivery"]["assignment"] = json!(false);
    assert!(!allows_reviewed_assignment(&mail, &entry, "lane", root, 10));
}

#[tokio::test]
#[cfg(unix)]
async fn team_manager_can_request_exact_script_approval_from_a_delivered_message() {
    let fixture = tempfile::tempdir().unwrap();
    let project_root = fixture.path().join("project");
    fs::create_dir(&project_root).unwrap();
    let runner = Runner::open(&fixture.path().join("state"), "tiller://app".into()).unwrap();
    let app = &runner.app;
    let registry = app.engine.native_registry();
    let manager = registry.create(&project_root).unwrap();
    {
        let mut data = app.data.lock().await;
        data.projects.push(
            serde_json::from_value(json!({"id":"project","name":"Fixture","root":project_root}))
                .unwrap(),
        );
        let mut chat = new_chat(manager.id.clone(), Some("project".into()));
        chat.role = tiller_core::SessionRole::Manager;
        data.chats.push(chat);
    }
    let team = json!({"id":manager.id,"projectId":"project","state":"active","manager":{"id":manager.id},"lanes":[],"tasks":[],"rules":{"cmd":"ask"}});
    rusqlite::Connection::open(app.runtime.join("teams/teams-v1.sqlite3"))
        .unwrap()
        .execute(
            "INSERT INTO teams(project,id,data) VALUES(?1,?2,?3)",
            rusqlite::params!["project", manager.id, team.to_string()],
        )
        .unwrap();
    let dir = registry.directory(&manager.id).unwrap();
    fs::write(
        dir.join("team-binding.json"),
        json!({"project":"project","team":manager.id,"lane":null}).to_string(),
    )
    .unwrap();
    fs::write(
        dir.join("allowed-tools.json"),
        "[\"team_status\",\"script_run\"]",
    )
    .unwrap();
    let writer = fs::File::create(dir.join("writer.lock")).unwrap();
    writer.lock().unwrap();
    let pid = std::process::id() as i32;
    fs::write(
        dir.join("owner.json"),
        json!({"epoch":"fixture","pid":pid,"permission":"project","edit_mode":"direct"})
            .to_string(),
    )
    .unwrap();
    let history = [
        json!({"type":"session","id":manager.id,"cwd":manager.cwd}),
        json!({"type":"custom_message","id":"delivery","customType":"tiller.delivery","details":{"key":"team-message"}}),
    ];
    fs::write(
        dir.join(format!("fixture_{}.jsonl", manager.id)),
        history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    tiller_connectors::scripts::Catalog::at(app.connectors.root())
        .save(tiller_connectors::scripts::Script {
            name: "fixture".into(),
            command: "/usr/bin/true".into(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        })
        .unwrap();
    let input = json!({"name":"fixture","arguments":["sample"]});
    let call = |operation: &str, args: Value| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: "delivery".into(),
        operation: operation.into(),
        request: "call-1".into(),
        args,
    };
    let gate = handle(
        app,
        pid,
        call(
            "check_effect",
            json!({"tool":"script_run","tool_input":input}),
        ),
    )
    .await
    .unwrap();
    assert_eq!(gate["command_review_required"], true);
    assert_eq!(gate["approval_context"]["arguments"], json!(["sample"]));
    let execution = call("script_run", input.clone());
    assert!(
        handle(app, pid, call("script_run", input.clone()))
            .await
            .unwrap_err()
            .contains("approval")
    );
    let approval = Uuid::new_v4().to_string();
    let approvals = dir.join("approvals");
    fs::create_dir_all(&approvals).unwrap();
    fs::write(approvals.join(format!("{approval}.closed.json")), json!({"id":approval,"session":manager.id,"epoch":"fixture","entry":"delivery","tool":"script_run","call":"call-1","input":input,"approval_context":gate["approval_context"]}).to_string()).unwrap();
    fs::write(approvals.join(format!("{approval}.answer.json")), json!({"id":approval,"session":manager.id,"epoch":"fixture","entry":"delivery","approved":true}).to_string()).unwrap();
    assert!(approved_exact(&dir, &execution, &gate["approval_context"], "script_run").is_ok());
    let mut settings = app.connectors.load().unwrap();
    settings.script_defaults.insert("fixture".into(), false);
    app.connectors.save(&settings).unwrap();
    assert!(
        handle(app, pid, call("script_run", input.clone()))
            .await
            .unwrap_err()
            .contains("disabled for this project")
    );
    settings
        .project_scripts
        .entry("project".into())
        .or_default()
        .insert("fixture".into(), true);
    app.connectors.save(&settings).unwrap();
    assert_eq!(handle(app, pid, execution).await.unwrap()["exitCode"], 0);
    use std::os::unix::fs::PermissionsExt;
    let slow_tool = fixture.path().join("slow-script");
    let side_effect = fixture.path().join("simulated-remote-effect");
    fs::write(
        &slow_tool,
        format!(
            "#!/bin/sh\nprintf done > '{}'\nsleep 5\n",
            side_effect.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&slow_tool, fs::Permissions::from_mode(0o700)).unwrap();
    tiller_connectors::scripts::Catalog::at(app.connectors.root())
        .save(tiller_connectors::scripts::Script {
            name: "slow".into(),
            command: slow_tool.display().to_string(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        })
        .unwrap();
    let slow = json!({"name":"slow","arguments":[],"timeout_seconds":1});
    let slow_gate = handle(
        app,
        pid,
        call(
            "check_effect",
            json!({"tool":"script_run","tool_input":slow}),
        ),
    )
    .await
    .unwrap();
    assert_eq!(slow_gate["approval_context"]["timeout_seconds"], 1);
    let slow_approval = Uuid::new_v4().to_string();
    fs::write(approvals.join(format!("{slow_approval}.closed.json")), json!({"id":slow_approval,"session":manager.id,"epoch":"fixture","entry":"delivery","tool":"script_run","call":"call-1","input":slow,"approval_context":slow_gate["approval_context"]}).to_string()).unwrap();
    fs::write(approvals.join(format!("{slow_approval}.answer.json")), json!({"id":slow_approval,"session":manager.id,"epoch":"fixture","entry":"delivery","approved":true}).to_string()).unwrap();
    let timed_out = handle(app, pid, call("script_run", slow)).await.unwrap();
    assert_eq!(timed_out["timedOut"], true);
    assert!(
        timed_out["warning"]
            .as_str()
            .unwrap()
            .contains("remote outcome is unknown")
    );
    assert_eq!(fs::read_to_string(&side_effect).unwrap(), "done");

    // Closing Pi's request socket must cancel the running operation promptly.
    fs::remove_file(&side_effect).unwrap();
    let cancelled = json!({"name":"slow","arguments":[],"timeout_seconds":10});
    let cancel_gate = handle(
        app,
        pid,
        call(
            "check_effect",
            json!({"tool":"script_run","tool_input":cancelled}),
        ),
    )
    .await
    .unwrap();
    let cancel_approval = Uuid::new_v4().to_string();
    fs::write(approvals.join(format!("{cancel_approval}.closed.json")), json!({"id":cancel_approval,"session":manager.id,"epoch":"fixture","entry":"delivery","tool":"script_run","call":"call-1","input":cancelled,"approval_context":cancel_gate["approval_context"]}).to_string()).unwrap();
    fs::write(approvals.join(format!("{cancel_approval}.answer.json")), json!({"id":cancel_approval,"session":manager.id,"epoch":"fixture","entry":"delivery","approved":true}).to_string()).unwrap();
    let (mut client, server) = UnixStream::pair().unwrap();
    let server_app = Arc::clone(app);
    let server_task = tokio::spawn(async move { serve(server, server_app).await });
    let frame = json!({"v":1,"session":manager.id,"epoch":"fixture","entry":"delivery","operation":"script_run","request":"call-1","args":cancelled});
    client
        .write_all(format!("{frame}\n").as_bytes())
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while !side_effect.exists() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the approved script did not start");
    drop(client);
    tokio::time::timeout(Duration::from_secs(2), server_task)
        .await
        .expect("disconnect did not cancel the script")
        .unwrap()
        .unwrap();
    let db = rusqlite::Connection::open(app.runtime.join("teams/teams-v1.sqlite3")).unwrap();
    let mut blocked = team.clone();
    blocked["rules"]["cmd"] = json!("never");
    db.execute(
        "UPDATE teams SET data=?1 WHERE project=?2 AND id=?3",
        rusqlite::params![blocked.to_string(), "project", manager.id],
    )
    .unwrap();
    assert!(
        handle(
            app,
            pid,
            call(
                "check_effect",
                json!({"tool":"script_run","tool_input":input})
            )
        )
        .await
        .unwrap_err()
        .contains("command policy")
    );
    blocked["rules"]["cmd"] = json!("ask");
    blocked["state"] = json!("paused");
    db.execute(
        "UPDATE teams SET data=?1 WHERE project=?2 AND id=?3",
        rusqlite::params![blocked.to_string(), "project", manager.id],
    )
    .unwrap();
    assert!(
        handle(app, pid, call("script_run", input.clone()))
            .await
            .unwrap_err()
            .contains("current state")
    );
    db.execute(
        "UPDATE teams SET data=?1 WHERE project=?2 AND id=?3",
        rusqlite::params![team.to_string(), "project", manager.id],
    )
    .unwrap();
    app.data
        .lock()
        .await
        .chats
        .iter_mut()
        .find(|chat| chat.id == manager.id)
        .unwrap()
        .mode = tiller_core::ChatMode::Plan;
    assert!(
        handle(
            app,
            pid,
            call(
                "check_effect",
                json!({"tool":"script_run","tool_input":input})
            )
        )
        .await
        .unwrap_err()
        .contains("Plan mode")
    );
    assert!(
        handle(app, pid, call("script_run", input.clone()))
            .await
            .unwrap_err()
            .contains("Plan mode")
    );
    assert!(
        approved_exact(
            &dir,
            &call(
                "script_run",
                json!({"name":"fixture","arguments":["changed"]})
            ),
            &gate["approval_context"],
            "script_run"
        )
        .is_err()
    );
}

#[tokio::test]
async fn manager_assigns_an_existing_lane_from_a_human_task_only() {
    let fixture = tempfile::tempdir().unwrap();
    let project_root = fixture.path().join("project");
    fs::create_dir(&project_root).unwrap();
    let runner = Runner::open(
        &fixture.path().join("state"),
        "http://127.0.0.1:8790".into(),
    )
    .unwrap();
    let app = &runner.app;
    let registry = app.engine.native_registry();
    let manager = registry.create(&project_root).unwrap();
    let lane = registry.create(&project_root).unwrap();
    let reviewer = registry.create(&project_root).unwrap();
    {
        let mut workbench = app.data.lock().await;
        let project =
            serde_json::from_value(json!({"id":"project","name":"Fixture","root":project_root}))
                .unwrap();
        workbench.projects.push(project);
        for (session, title, role) in [
            (&manager, "Manager", tiller_core::SessionRole::Manager),
            (&lane, "Existing worker", tiller_core::SessionRole::Lane),
            (
                &reviewer,
                "Existing reviewer",
                tiller_core::SessionRole::Lane,
            ),
        ] {
            let mut chat = new_chat(session.id.clone(), Some("project".into()));
            chat.title = title.into();
            chat.role = role;
            if session.id == reviewer.id {
                chat.agent_kind = Some("reviewer".into());
            }
            workbench.chats.push(chat);
        }
    }
    let dir = registry.directory(&manager.id).unwrap();
    let writer = fs::File::create(dir.join("writer.lock")).unwrap();
    writer.lock().unwrap();
    let pid = std::process::id() as i32;
    fs::write(
        dir.join("owner.json"),
        json!({"epoch":"fixture","pid":pid,"permission":"project","edit_mode":"direct"})
            .to_string(),
    )
    .unwrap();
    let history = [
        json!({"type":"session","id":manager.id,"cwd":manager.cwd}),
        json!({"type":"message","id":"human","message":{"role":"user","content":"Ask Existing worker to propose the fixture edit and run its local read-only check."}}),
        json!({"type":"custom_message","id":"peer","parentId":"human","customType":"tiller.delivery","details":{"key":"background:note"}}),
    ];
    fs::write(
        dir.join(format!("fixture_{}.jsonl", manager.id)),
        history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let call = |entry: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "assign_session".into(),
        request: entry.into(),
        args: json!({"to":"Existing worker","message":"Propose the fixture edit to index.html and run its check.","sandbox_checks":true}),
    };
    assert!(
        handle(app, pid, call("peer"))
            .await
            .unwrap_err()
            .contains("human turn")
    );
    let git_effect = |entry: &str, tool: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "check_effect".into(),
        request: format!("{tool}-{entry}"),
        args: json!({"tool":tool,"command":"true"}),
    };
    for tool in ["git_stage", "git_commit"] {
        assert!(handle(app, pid, git_effect("peer", tool)).await.is_err());
        assert_eq!(
            handle(app, pid, git_effect("human", tool)).await.unwrap()["allowed"],
            true
        );
    }
    fs::write(
        dir.join("owner.json"),
        json!({"epoch":"fixture","pid":pid,"permission":"project","edit_mode":"review"})
            .to_string(),
    )
    .unwrap();
    assert!(
        handle(app, pid, git_effect("human", "git_commit"))
            .await
            .unwrap_err()
            .contains("direct edit permissions")
    );
    fs::write(
        dir.join("owner.json"),
        json!({"epoch":"fixture","pid":pid,"permission":"project","edit_mode":"direct"})
            .to_string(),
    )
    .unwrap();
    fs::write(
        project_root.join("package-lock.json"),
        r#"{"lockfileVersion":3,"packages":{}}"#,
    )
    .unwrap();
    let prepare = |entry: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "prepare_npm_dependencies".into(),
        request: format!("npm-{entry}"),
        args: json!({}),
    };
    assert!(handle(app, pid, prepare("peer")).await.is_err());
    assert_eq!(
        handle(app, pid, prepare("human")).await.unwrap()["archives"],
        0
    );
    fs::write(dir.join("allowed-tools.json"), "[\"assign_session\"]").unwrap();
    assert!(
        handle(app, pid, git_effect("human", "git_stage"))
            .await
            .is_err()
    );
    assert!(
        handle(app, pid, prepare("human"))
            .await
            .unwrap_err()
            .contains("Bash access")
    );
    let mut restricted = call("human");
    restricted.request = "restricted".into();
    assert!(
        handle(app, pid, restricted)
            .await
            .unwrap_err()
            .contains("session profile")
    );
    fs::write(
        dir.join("allowed-tools.json"),
        "[\"assign_session\",\"bash\"]",
    )
    .unwrap();
    let receipt = handle(app, pid, call("human")).await.unwrap();
    assert_eq!(receipt["to"], lane.id);
    let key = receipt["delivery"].as_str().unwrap();
    let mail: Value = serde_json::from_slice(
        &fs::read(
            registry
                .directory(&lane.id)
                .unwrap()
                .join("mail")
                .join(tiller_native_sessions::mail_filename::envelope(&key)),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        mail["delivery"]["authority"],
        json!({"origin":"human","root":project_root,"scope":"reviewed_edits","checks":"read_only_local"})
    );
    let lane_dir = registry.directory(&lane.id).unwrap();
    let lane_lock = fs::File::create(lane_dir.join("writer.lock")).unwrap();
    lane_lock.lock().unwrap();
    fs::write(
        lane_dir.join("owner.json"),
        json!({"epoch":"lane-epoch","pid":pid,"permission":"project","edit_mode":"direct"})
            .to_string(),
    )
    .unwrap();
    let lane_history = [
        json!({"type":"session","id":lane.id,"cwd":lane.cwd}),
        json!({"type":"custom_message","id":"assigned","customType":"tiller.delivery",
            "details":{"key":key,"source":manager.id,"origin_entry":"human"}}),
        json!({"type":"custom_message","id":"ordinary","parentId":"assigned","customType":"tiller.delivery",
            "details":{"key":"background:notice","source":manager.id,"origin_entry":"human"}}),
        json!({"type":"message","id":"worker-answer","parentId":"assigned",
            "message":{"role":"assistant","stopReason":"stop","content":[
                {"type":"text","text":"The fixture still lacks its expected heading."}]}}),
    ];
    fs::write(
        lane_dir.join(format!("fixture_{}.jsonl", lane.id)),
        lane_history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let effect = |entry: &str, tool: &str| Call {
        v: 1,
        session: lane.id.clone(),
        epoch: "lane-epoch".into(),
        entry: entry.into(),
        operation: "check_effect".into(),
        request: format!("{entry}-{tool}"),
        args: json!({"tool":tool,"command":"true"}),
    };
    assert_eq!(
        handle(app, pid, effect("assigned", "bash")).await.unwrap()["allowed"],
        true
    );
    assert_eq!(
        handle(app, pid, effect("assigned", "write")).await.unwrap()["review_required"],
        true
    );
    assert!(
        handle(app, pid, effect("assigned", "background_start"))
            .await
            .is_err()
    );
    assert!(handle(app, pid, effect("ordinary", "bash")).await.is_err());
    let settled = handle(
        app,
        pid,
        Call {
            v: 1,
            session: lane.id.clone(),
            epoch: "lane-epoch".into(),
            entry: "worker-answer".into(),
            operation: "delivery_settled".into(),
            request: "fixture-result".into(),
            args: json!({"key":key,"reply":"The fixture still lacks its expected heading.",
            "delivery_entry":"assigned","aborted":false}),
        },
    )
    .await
    .unwrap();
    let result_key = settled["delivery"].as_str().unwrap();
    let mut manager_history = history.to_vec();
    manager_history.push(json!({"type":"custom_message","id":"result","parentId":"human",
        "customType":"tiller.delivery","details":{"key":result_key,"source":lane.id,"origin_entry":"worker-answer"}}));
    manager_history.push(
        json!({"type":"custom_message","id":"result-in-turn","parentId":"human",
        "customType":"tiller.delivery","details":{"key":result_key,"source":lane.id,
            "origin_entry":"worker-answer","in_turn":"human"}}),
    );
    manager_history.push(
        json!({"type":"custom_message","id":"forged-in-turn","parentId":"human",
        "customType":"tiller.delivery","details":{"key":result_key,"source":lane.id,
            "origin_entry":"other-entry","in_turn":"human"}}),
    );
    manager_history.push(
        json!({"type":"custom_message","id":"ordinary-in-turn","parentId":"human",
        "customType":"tiller.delivery","details":{"key":"background:note","source":lane.id,
            "origin_entry":"worker-answer","in_turn":"human"}}),
    );
    manager_history.push(
        json!({"type":"message","id":"other-human","parentId":"human",
        "message":{"role":"user","content":"Unrelated task."}}),
    );
    manager_history.push(
        json!({"type":"custom_message","id":"late-in-turn","parentId":"other-human",
        "customType":"tiller.delivery","details":{"key":result_key,"source":lane.id,
            "origin_entry":"worker-answer","in_turn":"human"}}),
    );
    manager_history.push(json!({"type":"custom_message","id":"spoofed","parentId":"human",
        "customType":"tiller.delivery","details":{"key":result_key,"source":lane.id,"origin_entry":"other-entry"}}));
    manager_history.push(json!({"type":"custom","id":"denied","parentId":"result",
        "customType":"tiller.permission-denied","data":{"tool":"write"}}));
    fs::write(
        dir.join(format!("fixture_{}.jsonl", manager.id)),
        manager_history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let return_task = |entry: &str, request: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "return_assignment".into(),
        request: request.into(),
        args: json!({"message":"Add the missing fixture heading and rerun the authorized check."}),
    };
    assert!(
        handle(app, pid, return_task("peer", "ordinary-return"))
            .await
            .is_err()
    );
    assert!(
        handle(app, pid, return_task("spoofed", "spoofed-return"))
            .await
            .is_err()
    );
    assert!(
        handle(app, pid, return_task("denied", "denied-return"))
            .await
            .is_err()
    );
    // Receiving a result must not restore arbitrary project effects.
    let mut unrelated = return_task("result", "unrelated");
    unrelated.operation = "check_effect".into();
    unrelated.args = json!({"tool":"bash"});
    assert!(handle(app, pid, unrelated).await.is_err());
    let receive = |entry: &str, key: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "delivery_gate".into(),
        request: format!("receive-{entry}-{key}"),
        args: json!({"key":key,"at_tool_boundary":true}),
    };
    assert_eq!(
        handle(app, pid, receive("human", result_key))
            .await
            .unwrap()["in_turn"],
        "human"
    );
    assert!(
        handle(app, pid, receive("other-human", result_key))
            .await
            .unwrap()["in_turn"]
            .is_null()
    );
    assert!(
        handle(app, pid, receive("human", "background:note"))
            .await
            .unwrap()["in_turn"]
            .is_null()
    );
    let bash = |entry: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: entry.into(),
        operation: "check_effect".into(),
        request: format!("bash-{entry}"),
        args: json!({"tool":"bash","command":"true"}),
    };
    assert_eq!(
        handle(app, pid, bash("result-in-turn")).await.unwrap()["allowed"],
        true
    );
    assert_eq!(
        handle(app, pid, bash("late-in-turn")).await.unwrap()["allowed"],
        true
    );
    assert!(
        handle(app, pid, return_task("late-in-turn", "late-return"))
            .await
            .is_err()
    );
    assert!(handle(app, pid, bash("forged-in-turn")).await.is_err());
    assert!(handle(app, pid, bash("ordinary-in-turn")).await.is_err());
    let review_dir = registry.directory(&reviewer.id).unwrap();
    let review_lock = fs::File::create(review_dir.join("writer.lock")).unwrap();
    review_lock.lock().unwrap();
    fs::write(
        review_dir.join("owner.json"),
        json!({"epoch":"reviewer-epoch","pid":pid,
        "permission":"review","edit_mode":"review"})
        .to_string(),
    )
    .unwrap();
    let request_review = |to: &str, request: &str| Call {
        v: 1,
        session: manager.id.clone(),
        epoch: "fixture".into(),
        entry: "result".into(),
        operation: "review_assignment".into(),
        request: request.into(),
        args: json!({"to":to,"message":"Inspect the missing heading and assess the worker result."}),
    };
    assert!(
        handle(
            app,
            pid,
            request_review("Existing worker", "wrong-reviewer")
        )
        .await
        .is_err()
    );
    let review = handle(
        app,
        pid,
        request_review("Existing reviewer", "fixture-review"),
    )
    .await
    .unwrap();
    assert_eq!(review["to"], reviewer.id);
    assert_eq!(review["task"], key);
    let review_key = review["delivery"].as_str().unwrap();
    assert_eq!(
        handle(
            app,
            pid,
            request_review("Existing reviewer", "review-retry")
        )
        .await
        .unwrap()["delivery"],
        review_key
    );
    let review_history = [
        json!({"type":"session","id":reviewer.id,"cwd":reviewer.cwd}),
        json!({"type":"custom_message","id":"reviewed","customType":"tiller.delivery",
            "details":{"key":review_key,"source":manager.id,"origin_entry":"result"}}),
        json!({"type":"message","id":"review-answer","parentId":"reviewed",
            "message":{"role":"assistant","stopReason":"stop","content":[
                {"type":"text","text":"The required heading is missing. Return this to the author."}]}}),
    ];
    fs::write(
        review_dir.join(format!("fixture_{}.jsonl", reviewer.id)),
        review_history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    let review_reply = handle(app,pid,Call {
        v:1,session:reviewer.id.clone(),epoch:"reviewer-epoch".into(),entry:"review-answer".into(),
        operation:"delivery_settled".into(),request:"fixture-review-result".into(),
        args:json!({"key":review_key,"reply":"The required heading is missing. Return this to the author.",
            "delivery_entry":"reviewed","aborted":false}),
    }).await.unwrap();
    manager_history.push(
        json!({"type":"custom_message","id":"review-result","parentId":"result",
        "customType":"tiller.delivery","details":{"key":review_reply["delivery"],
            "source":reviewer.id,"origin_entry":"review-answer"}}),
    );
    fs::write(
        dir.join(format!("fixture_{}.jsonl", manager.id)),
        manager_history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    // A reviewer result points to the original worker, never to the reviewer.
    let correction = handle(app, pid, return_task("review-result", "return-reviewed"))
        .await
        .unwrap();
    assert_eq!(correction["to"], lane.id);
    assert_eq!(correction["task"], key);
    let correction_key = correction["delivery"].as_str().unwrap();
    let corrected: Value = serde_json::from_slice(
        &fs::read(
            lane_dir
                .join("mail")
                .join(tiller_native_sessions::mail_filename::envelope(
                    &correction_key,
                )),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        corrected["delivery"]["authority"],
        mail["delivery"]["authority"]
    );
    assert_eq!(
        corrected["delivery"]["expires_at"],
        mail["delivery"]["expires_at"]
    );
    assert_eq!(
        handle(app, pid, return_task("result", "return-2"))
            .await
            .unwrap()["delivery"],
        correction_key
    );
    let mut conflicting = return_task("result", "conflicting-return");
    conflicting.args = json!({"message":"A different correction."});
    assert!(
        handle(app, pid, conflicting)
            .await
            .unwrap_err()
            .contains("different feedback")
    );
    let mut corrected_history = lane_history.to_vec();
    corrected_history.push(json!({"type":"custom_message","id":"correction","parentId":"assigned",
        "customType":"tiller.delivery","details":{"key":correction_key,"source":manager.id,"origin_entry":"human"}}));
    corrected_history.push(
        json!({"type":"message","id":"provider-error","parentId":"correction",
        "message":{"role":"assistant","stopReason":"error","content":[]}}),
    );
    corrected_history.push(json!({"type":"message","id":"retried-answer","parentId":"correction",
        "message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Corrected and verified."}]}}));
    fs::write(
        lane_dir.join(format!("fixture_{}.jsonl", lane.id)),
        corrected_history
            .iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>(),
    )
    .unwrap();
    assert_eq!(
        handle(app, pid, effect("correction", "bash"))
            .await
            .unwrap()["allowed"],
        true
    );
    assert_eq!(
        handle(app, pid, effect("correction", "write"))
            .await
            .unwrap()["review_required"],
        true
    );
    let failure = handle(app, pid, Call {
        v:1,session:lane.id.clone(),epoch:"lane-epoch".into(),entry:"provider-error".into(),
        operation:"delivery_settled".into(),request:"failed-correction".into(),
        args:json!({"key":correction_key,"reply":"The receiving session ended with a provider error.",
            "delivery_entry":"correction","aborted":false}),
    }).await.unwrap();
    let failed_mail = read_delivery(
        &registry,
        &manager.id,
        failure["delivery"].as_str().unwrap(),
    )
    .unwrap();
    assert!(failed_mail["delivery"]["assignment_result"].is_null());
    let retried = handle(
        app,
        pid,
        Call {
            v: 1,
            session: lane.id.clone(),
            epoch: "lane-epoch".into(),
            entry: "retried-answer".into(),
            operation: "delivery_settled".into(),
            request: "retried-correction".into(),
            args: json!({"key":correction_key,"reply":"Corrected and verified.",
            "delivery_entry":"correction","aborted":false}),
        },
    )
    .await
    .unwrap();
    assert_ne!(retried["delivery"], failure["delivery"]);
    let retried_mail = read_delivery(
        &registry,
        &manager.id,
        retried["delivery"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(
        retried_mail["delivery"]["assignment_result"],
        correction_key
    );
    fs::write(dir.join("allowed-tools.json"), "[\"assign_session\"]").unwrap();
    assert!(handle(app, pid, effect("assigned", "bash")).await.is_err());
    fs::write(
        dir.join("allowed-tools.json"),
        "[\"assign_session\",\"bash\"]",
    )
    .unwrap();
    let mut expired = mail;
    expired["delivery"]["expires_at"] = json!(0);
    fs::write(
        lane_dir
            .join("mail")
            .join(tiller_native_sessions::mail_filename::envelope(&key)),
        expired.to_string(),
    )
    .unwrap();
    assert!(handle(app, pid, effect("assigned", "bash")).await.is_err());
    assert!(
        handle(app, pid, return_task("result", "expired-return"))
            .await
            .is_err()
    );
    assert!(
        handle(app, pid, effect("correction", "bash"))
            .await
            .is_err()
    );
    assert!(
        handle(app, pid, effect("correction", "write"))
            .await
            .is_err()
    );
    assert_eq!(app.data.lock().await.chats.len(), 3);
}

async fn handle(app: &Arc<App>, pid: i32, call: Call) -> Result<Value, String> {
    let registry = app.engine.native_registry();
    let session = registry
        .get(&call.session)
        .map_err(|_| "Unknown managed Pi session")?;
    let owner = registry
        .owner(&call.session)
        .map_err(|_| "Could not inspect the writer")?
        .ok_or("No current writer")?;
    if call.v != 1 || owner["epoch"] != call.epoch || owner["pid"] != pid {
        return Err("Writer identity or protocol version changed".into());
    }
    let history = registry
        .entries(&call.session)
        .map_err(|_| "Could not read Pi history")?;
    let entries: HashMap<_, _> = history
        .iter()
        .filter(|e| e["type"] != "session")
        .filter_map(|e| Some((e["id"].as_str()?, e)))
        .collect();
    if !entries.contains_key(call.entry.as_str()) {
        return Err("Missing native entry anchor".into());
    }
    let mut cursor = Some(call.entry.as_str());
    let mut human_entry = None;
    let mut in_turn_result = None;
    let mut reviewed_assignment = false;
    let mut assignment_checks = false;
    let mut assigned_roots = Vec::<tiller_core::ProjectRoot>::new();
    let mut active_delivery = None;
    let mut last_assistant = None;
    let mut turn_denied = false;
    let mut expired_edit = None;
    let mut other_denial = false;
    for _ in 0..entries.len() {
        let Some(entry) = cursor.and_then(|id| entries.get(id)) else {
            break;
        };
        if entry["type"] == "custom" && entry["customType"] == "tiller.permission-denied" {
            turn_denied = true;
            let detail = &entry["data"];
            if detail["reason"] == "expired"
                && matches!(detail["tool"].as_str(), Some("write" | "edit"))
                && let Some(path) = detail["path"].as_str()
            {
                expired_edit.get_or_insert(path);
            } else {
                other_denial = true;
            }
        }
        if entry["type"] == "message" && entry["message"]["role"] == "assistant" {
            last_assistant.get_or_insert(&entry["message"]);
        }
        if entry["type"] == "custom_message" {
            if entry["customType"] == "tiller.lane-continuation" {
                cursor = entry["parentId"].as_str();
                continue;
            }
            if entry["customType"] == "tiller.delivery" {
                if let Some(origin) = entry["details"]["in_turn"].as_str() {
                    // Result provenance is separate from the effect grant. Match the
                    // stored result and original assignment even after their expiry.
                    if let Some(key) = entry["details"]["key"].as_str()
                        && let Ok((mail, assignment)) =
                            bound_result(&registry, &call.session, &session.cwd, key, 0)
                        && mail["source"] == entry["details"]["source"]
                        && mail["origin_entry"] == entry["details"]["origin_entry"]
                        && assignment["delivery"]["authority"]["origin"] == origin
                    {
                        in_turn_result.get_or_insert((origin, *entry));
                        cursor = entry["parentId"].as_str();
                        continue;
                    }
                    break;
                }
                active_delivery = Some(*entry);
            }
            if entry["customType"] == "tiller.delivery"
                && let Some(key) = entry["details"]["key"].as_str()
                && key
                    .strip_prefix("peer:")
                    .is_some_and(|s| Uuid::parse_str(s).is_ok())
                && let Ok(file) = fs::File::open(
                    registry
                        .directory(&call.session)
                        .map_err(|e| e.to_string())?
                        .join("mail")
                        .join(tiller_native_sessions::mail_filename::envelope(&key)),
                )
                && let Ok(mail) = serde_json::from_reader::<_, Value>(file)
            {
                reviewed_assignment = assignment_is_current(
                    &registry,
                    &mail,
                    entry,
                    &call.session,
                    &session.cwd,
                    evidence_now(),
                );
                if reviewed_assignment {
                    assigned_roots = serde_json::from_value(
                        mail["delivery"]["authority"]["extra_roots"].clone(),
                    )
                    .unwrap_or_default();
                }
                assignment_checks = reviewed_assignment
                    && mail["delivery"]["authority"]["checks"] == "read_only_local"
                    && mail["source"]
                        .as_str()
                        .and_then(|sender| registry.directory(sender).ok())
                        .is_some_and(|directory| session_profile_allows_bash(&directory));
            }
            break;
        }
        if entry["type"] == "message" && entry["message"]["role"] == "user" {
            human_entry = entry["id"].as_str();
            active_delivery = in_turn_result
                .filter(|(origin, _)| Some(*origin) == human_entry)
                .map(|(_, result)| result);
            break;
        }
        cursor = entry["parentId"].as_str();
    }
    let mut human_turn = human_entry.is_some();
    let source = &call.session;
    if call.operation == "mail_settlement_receipt" {
        use std::io::Read;
        let request = call.args["settlementRequest"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 128)
            .ok_or("Invalid saved settlement identity")?;
        let dir = registry
            .directory(source)
            .map_err(|e| e.to_string())?
            .join("mail/recovery");
        let read_saved = |path: &FsPath| -> Result<Value, String> {
            let file =
                tiller_native_sessions::open_evidence_no_follow(path).map_err(|e| e.to_string())?;
            if !file.metadata().map_err(|e| e.to_string())?.is_file() {
                return Err("Invalid saved mail evidence".into());
            }
            let mut bytes = Vec::new();
            file.take(1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes.len() > 1024 * 1024 {
                return Err("Saved mail evidence is too large".into());
            }
            serde_json::from_slice(&bytes).map_err(|e| format!("Invalid saved mail evidence: {e}"))
        };
        let saved = read_saved(&dir.join(format!(
            "settlement-{:x}.json",
            Sha256::digest(request.as_bytes())
        )))?;
        if saved["request"] != request || saved["entry"] != call.entry {
            return Err("Saved settlement identity changed".into());
        }
        let key = saved["key"].as_str().ok_or("Missing saved delivery")?;
        let digest = format!("{:x}", Sha256::digest(key.as_bytes()));
        let admission = read_saved(&dir.join(format!("admission-{digest}.json")))?;
        let observed = read_saved(&dir.join(format!("observed-{digest}.json")))?;
        if admission["version"] != 1
            || observed["version"] != 1
            || admission["session"] != *source
            || observed["session"] != *source
            || admission["key"] != key
            || observed["key"] != key
            || admission["nonce"] != saved["nonce"]
            || observed["nonce"] != saved["nonce"]
            || observed["operationId"].as_str().is_none_or(str::is_empty)
        {
            return Err(
                "Saved settlement does not match its admission and provider completion".into(),
            );
        }
        let delivery_id = saved["deliveryEntry"]
            .as_str()
            .ok_or("Missing saved delivery entry")?;
        let mut ancestor = Some(call.entry.as_str());
        let mut delivery = None;
        let mut terminal = None;
        for _ in 0..entries.len() {
            let Some(entry) = ancestor.and_then(|id| entries.get(id)) else {
                break;
            };
            if entry["id"] == delivery_id {
                delivery = Some(*entry);
                break;
            }
            if terminal.is_none() && entry["type"] == "message" && entry["message"]["role"] == "assistant" {
                terminal = Some(*entry);
            }
            ancestor = entry["parentId"].as_str();
        }
        let delivery =
            delivery.ok_or("The saved settlement has no matching delivery in its history")?;
        let scope_path = registry.directory(source).map_err(|e| e.to_string())?.join("team-review.json");
        if scope_path.try_exists().map_err(|e| e.to_string())? {
            let scope = read_saved(&scope_path)?;
            if scope["premiumDecision"].as_str().is_some_and(|value| !value.is_empty()) {
                if scope["reviewer"] != *source || scope["delivery"] != key {
                    return Err("Premium review settlement has the wrong scope".into());
                }
                let completed = read_saved(&dir.join(format!("completed-{:x}.json", Sha256::digest(request.as_bytes()))))?;
                premium_settlement_evidence(source, &call.entry, &saved, &admission, &observed, &completed, delivery,
                    terminal.ok_or("No terminal reply for this premium review")?)?;
                let confirmed = super::teams::release_premium_review(app, source, &saved, delivery, &observed)?;
                return Ok(json!({"confirmed":confirmed}));
            }
        }
        let confirmed = super::teams::saved_mail_settlement_receipt(app, source, &saved, delivery)?;
        return Ok(json!({"confirmed":confirmed}));
    }
    if call.operation == "pa_status"
        || (call.operation == "check_effect" && call.args["tool"] == "pa_status")
    {
        let status = personal_assistant::status(app, source).await?;
        return if call.operation == "pa_status" {
            Ok(status)
        } else {
            Ok(json!({"allowed":true}))
        };
    }
    if call.operation == "pa_team_details"
        || (call.operation == "check_effect" && call.args["tool"] == "pa_team_details")
    {
        personal_assistant::status(app, source).await?;
        return if call.operation == "pa_team_details" {
            personal_assistant::team_details(app, source, &call.args).await
        } else {
            Ok(json!({"allowed":true}))
        };
    }
    if call.operation == "pa_message"
        || (call.operation == "check_effect" && call.args["tool"] == "pa_message")
    {
        personal_assistant::status(app, source).await?;
        if !human_turn || turn_denied {
            return Err(
                "PA delegation requires a current human request with no denied tool calls".into(),
            );
        }
        return if call.operation == "pa_message" {
            personal_assistant::send(app, source, &call.entry, &call.request, &call.args).await
        } else {
            Ok(json!({"allowed":true}))
        };
    }
    if call.operation == "pa_team_templates"
        || (call.operation == "check_effect" && call.args["tool"] == "pa_team_templates")
    {
        personal_assistant::status(app, source).await?;
        return if call.operation == "pa_team_templates" {
            pa_recommendations::templates(app, source, &call.args).await
        } else {
            Ok(json!({"allowed":true}))
        };
    }
    if call.operation == "pa_recommend_team"
        || (call.operation == "check_effect" && call.args["tool"] == "pa_recommend_team")
    {
        personal_assistant::status(app, source).await?;
        if !human_turn || turn_denied {
            return Err(
                "A team recommendation needs a current human request with no denied tool calls"
                    .into(),
            );
        }
        return if call.operation == "pa_recommend_team" {
            pa_recommendations::propose(app, source, &call.entry, &call.request, &call.args).await
        } else {
            Ok(json!({"allowed":true}))
        };
    }
    if call.operation == "delivery_gate" && session.cwd == app.runtime.join("no-project") {
        personal_assistant::status(app, source).await?;
        if let Some(reason) = operations::held(app) {
            return Ok(json!({"allowed":false,"reason":reason}));
        }
        let key = call.args["key"].as_str().ok_or("Missing delivery ID")?;
        if !personal_assistant::reply_allowed(app, source, key)
            && !pa_recommendations::decision_allowed(app, source, key)
        {
            return Err("This message has no current PA grant".into());
        }
        return Ok(json!({"allowed":true}));
    }
    let project = {
        let mut data = app.data.lock().await;
        let p = data
            .projects
            .iter()
            .find(|p| {
                !p.archived && p.backup_folder.is_none() && FsPath::new(&p.root) == session.cwd
            })
            .ok_or("Open this project in Tiller to enable workspace tools")?
            .id
            .clone();
        if !data.chats.iter().any(|c| &c.id == source) {
            data.chats.push(new_chat(source.clone(), Some(p.clone())));
            if persist(app, &mut data).is_err() {
                data.chats.pop();
                return Err("Could not register session".into());
            }
        }
        if !data
            .chats
            .iter()
            .any(|c| &c.id == source && !c.archived && c.project_id.as_ref() == Some(&p))
        {
            return Err("Session is archived or belongs to another project".into());
        }
        p
    };
    let op = call.operation.as_str();
    let args = &call.args;
    if op == "chat_slot_settled" {
        let key = args["key"]
            .as_str()
            .filter(|s| s.starts_with("chat-") && s.len() <= 140)
            .ok_or("Missing lane turn slot")?;
        return super::teams::board_settled(app, source, key, &call.epoch);
    }
    if op == "board_settled" {
        let key = active_delivery
            .and_then(|d| d["details"]["key"].as_str())
            .filter(|k| k.starts_with("team-letter-") || k.starts_with("team-decision-"))
            .ok_or("Missing addressed team delivery")?;
        return super::teams::board_settled(app, source, key, &call.epoch);
    }
    if op.starts_with("team_") {
        if op == "team_contact" && turn_denied {
            return Err("A denied tool call requires a new human decision before contacting another manager".into());
        }
        if owner["permission"] != "project"
            && !matches!(
                op,
                "team_status"
                    | "team_usage"
                    | "team_request"
                    | "team_cache_warm"
                    | "team_compaction_gate"
                    | "team_boundary"
                    | "team_reply"
                    | "team_stream"
                    | "team_plan_settled"
            )
        {
            return Err("This writer has read-only access".into());
        }
        return super::teams::native(
            app,
            source,
            &call.entry,
            op,
            args,
            &call.request,
            &call.epoch,
            active_delivery,
        )
        .await;
    }
    // General and project script settings limit whether a request can be made; they never grant execution.
    let script_input = if op == "script_run" {
        Some(args)
    } else if op == "check_effect" && args["tool"] == "script_run" {
        Some(&args["tool_input"])
    } else {
        None
    };
    if let Some(input) = script_input
        && let Some(name) = input["name"].as_str()
    {
        let catalog = app
            .connectors
            .load()
            .map_err(|_| "Could not read connector settings")?;
        let policy_project =
            super::teams::connector_project(app, source)?.unwrap_or_else(|| project.clone());
        if !catalog.script_enabled(&policy_project, name) {
            return Err("This script is disabled for this project. Open Settings → Tools & connections → Project settings to change its access, then ask again.".into());
        }
    }
    let session_mode = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|chat| &chat.id == source)
        .map(|chat| chat.mode)
        .unwrap_or_default();
    // A team lane's live policy is read by teams::effect below. Its saved chat
    // metadata can lag a concurrent lane-mode edit, so it must not override it.
    let team_binding = registry
        .directory(source)
        .ok()
        .and_then(|directory| fs::read(directory.join("team-binding.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    let team_lane = team_binding
        .as_ref()
        .is_some_and(|binding| binding["lane"].is_string());
    let team_manager = team_binding
        .as_ref()
        .is_some_and(|binding| binding["lane"].is_null() && binding["team"] == *source);
    if op == "script_run" && !team_lane && session_mode == tiller_core::ChatMode::Plan {
        return Err("Plan mode cannot run a script. Change this chat's mode, then request the script again.".into());
    }
    let team_npm_hash = if op == "prepare_npm_dependencies" && team_lane {
        let policy = super::teams::effect(
            app,
            source,
            "prepare_npm_dependencies",
            active_delivery,
            None,
            &json!({"tool_input":args}),
            &call.entry,
            &call.request,
            &session.cwd,
        )
        .await?
        .ok_or("The team dependency policy is unavailable")?;
        let context = &policy["approval_context"];
        let hash = context["sha256"]
            .as_str()
            .ok_or("The lockfile fingerprint is unavailable")?;
        let directory = registry.directory(source).map_err(|e| e.to_string())?;
        approved_exact(&directory, &call, context, "prepare_npm_dependencies")?;
        Some(hash.to_owned())
    } else {
        None
    };
    let team_script_approved = if op == "script_run" && (team_lane || team_manager) {
        let policy = super::teams::effect(
            app,
            source,
            "script_run",
            active_delivery,
            None,
            &json!({"tool_input":args}),
            &call.entry,
            &call.request,
            &session.cwd,
        )
        .await?
        .ok_or("The team script policy is unavailable")?;
        let context = &policy["approval_context"];
        let directory = registry.directory(source).map_err(|e| e.to_string())?;
        approved_exact(&directory, &call, context, "script_run")?;
        true
    } else {
        false
    };
    if op == "check_effect"
        && session_mode == tiller_core::ChatMode::Plan
        && !team_lane
        && matches!(
            args["tool"].as_str(),
            Some(
                "write"
                    | "edit"
                    | "bash"
                    | "git_stage"
                    | "git_commit"
                    | "prepare_npm_dependencies"
                    | "script_run"
            )
        )
    {
        return Err("Plan mode does not allow edits or command execution. Change this chat's mode to work on the project.".into());
    }
    if op == "check_effect"
        && args["tool"] == "bash"
        && args["command"].as_str().is_none_or(|command| {
            command.trim().is_empty() || command.len() > 8000 || tiller_channel::private(command)
        })
    {
        return Err("Enter a command without protected content.".into());
    }
    if op == "check_effect"
        && let Some(result) = super::teams::effect(
            app,
            source,
            args["tool"].as_str().unwrap_or(""),
            active_delivery,
            args["path"].as_str(),
            args,
            &call.entry,
            &call.request,
            &session.cwd,
        )
        .await?
    {
        if owner["permission"] != "project" && args["tool"] != "team_status" {
            return Err("This writer has read-only access".into());
        }
        return Ok(result);
    }
    let text = |key: &str| -> Result<&str, String> {
        args[key]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 8000 && !tiller_channel::private(s))
            .ok_or_else(|| format!("Invalid {key}"))
    };
    let current_project = |p: &&Project| {
        p.id == project
            && !p.archived
            && p.backup_folder.is_none()
            && FsPath::new(&p.root) == session.cwd
    };
    if op == "review_record" {
        if let Some(reason) = operations::held(app) {
            return Err(reason);
        }
        return reviewer_receipts::record(app, source, &call.entry, args).await;
    }
    if matches!(op, "project_roots" | "read_path_root") {
        if !matches!(owner["permission"].as_str(), Some("project" | "review")) {
            return Err("This session has no project file access".into());
        }
        let data = app.data.lock().await;
        let selected = data
            .projects
            .iter()
            .find(current_project)
            .ok_or("Project closed")?;
        let mut visible_roots = assigned_roots.clone();
        if !human_turn
            && !reviewed_assignment
            && data
                .chats
                .iter()
                .any(|chat| chat.id == *source && chat.agent_kind.as_deref() == Some("reviewer"))
            && let Some(event) = active_delivery
            && let Some(key) = event["details"]["key"].as_str().filter(|key| peer_key(key))
            && let Ok(mail) = read_delivery(&registry, source, key)
            && mail["source"] == event["details"]["source"]
            && mail["origin_entry"] == event["details"]["origin_entry"]
            && let Some(manager) = mail["source"].as_str()
            && let Ok(result) = assignment_review_result(
                &registry,
                manager,
                source,
                &session.cwd,
                key,
                &mail,
                evidence_now(),
            )
        {
            visible_roots = serde_json::from_value(
                result.assignment["delivery"]["authority"]["extra_roots"].clone(),
            )
            .unwrap_or_default();
            for grant in &mut visible_roots {
                grant.edit = false;
                grant.command = false;
            }
        }
        let visible = |grant: &tiller_core::ProjectRoot| {
            human_turn
                || visible_roots
                    .iter()
                    .any(|saved| saved.read && project_roots::same_grant(grant, saved))
        };
        if op == "read_path_root" {
            let path = FsPath::new(text("path")?);
            let grant = project_roots::find(app, selected, path, false)
                .filter(|grant| visible(grant))
                .ok_or("This path is outside the folders granted to the project")?;
            return Ok(json!({"root":grant}));
        }
        let roots = project_roots::current(app,selected).filter(|grant|visible(grant)).map(|grant|json!({
            "id":grant.id,"path":grant.path,"read":grant.read,
            "edit":grant.edit&&(human_turn||visible_roots.iter().any(|saved|saved.edit&&project_roots::same_grant(grant,saved))),
            "command_path":(grant.command&&(human_turn||assignment_checks&&visible_roots.iter()
                .any(|saved|saved.command&&project_roots::same_grant(grant,saved)))).then(||format!("/roots/{}",grant.id))
        })).collect::<Vec<_>>();
        return Ok(json!({"root":session.cwd,"command_path":"/work","additional":roots}));
    }
    let read_only = matches!(
        op,
        "list_agents"
            | "background_list"
            | "background_output"
            | "cron_list"
            | "read_memory"
            | "external_inbox"
            | "script_list"
            | "public_page"
            | "inspect_project"
            | "notebook_list"
            | "artifact_list"
            | "artifact_open"
            | "verdict_show"
            | "version_reservations"
            | "cluster_inventory"
            | "watch_list"
            | "lifecycle_checkpoint"
            | "delivery_settled"
            | "delivery_gate"
            | "delivery_expired"
            | "pace_loop"
    );
    if op == "command_schedule" {
        let entry = entries[call.entry.as_str()];
        if entry["type"] != "custom"
            || entry["customType"] != "tiller.loop-command"
            || entry["data"] != *args
        {
            return Err("The loop requires a matching human command in Pi history".into());
        }
        human_turn = true;
    }
    let mediated_edit = op == "check_effect"
        && matches!(args["tool"].as_str(), Some("write" | "edit"))
        && !human_turn
        && reviewed_assignment;
    // Bash is the managed Pi tool backed by the local read-only project mount.
    // This grant does not authorize other command routes or relax edit approval.
    let delegated_check = op == "check_effect"
        && matches!(args["tool"].as_str(), Some("bash" | "git_inspect"))
        && assignment_checks;
    let requested_effect = if op == "check_effect" {
        args["tool"].as_str().unwrap_or("")
    } else {
        op
    };
    let continuation = if matches!(requested_effect, "return_assignment" | "review_assignment") {
        if turn_denied
            || !app.engine.harness_settings().cross_chat
            || app.engine.harness_settings().pause_assignments
        {
            return Err(
                "Returning work is paused or this turn already contains a permission denial".into(),
            );
        }
        let entry = active_delivery.ok_or("Only a current assignment result can be returned")?;
        let receipt = entry["details"]["key"]
            .as_str()
            .ok_or("No assignment result in this turn")?;
        let request = reply_request(receipt)
            .ok_or("This turn is not a result from an existing assignment")?;
        let result = read_delivery(&registry, source, receipt)?;
        if result["key"] != receipt
            || result["target"] != *source
            || result["source"] != entry["details"]["source"]
            || result["origin_entry"] != entry["details"]["origin_entry"]
        {
            return Err("The current message is not a bound assignment result".into());
        }
        let data = app.data.lock().await;
        let project_chat = |id: &str| {
            data.chats.iter().find(|chat| {
                chat.id == id && !chat.archived && chat.project_id.as_ref() == Some(&project)
            })
        };
        let assignment = if requested_effect == "return_assignment"
            && result["delivery"]["review_result"] == request
        {
            let reviewer = result["source"]
                .as_str()
                .filter(|id| {
                    project_chat(id).is_some_and(|chat| {
                        chat.role == tiller_core::SessionRole::Lane
                            && chat.agent_kind.as_deref() == Some("reviewer")
                    })
                })
                .ok_or("The original reviewer is no longer available in this project")?;
            let review = read_delivery(&registry, reviewer, request)?;
            let assignment = assignment_review_result(
                &registry,
                source,
                reviewer,
                &session.cwd,
                request,
                &review,
                evidence_now(),
            )?;
            if result["delivery"]["task"] != assignment.assignment["delivery"]["task"] {
                return Err("The review reply does not match the original task".into());
            }
            assignment
        } else {
            assignment_result(&registry, source, &session.cwd, receipt, evidence_now())?
        };
        if project_chat(source).is_none_or(|chat| chat.role != tiller_core::SessionRole::Manager)
            || project_chat(&assignment.author)
                .is_none_or(|chat| chat.role != tiller_core::SessionRole::Lane)
        {
            return Err(
                "The original Manager and lane must still belong to the open project".into(),
            );
        }
        Some(assignment)
    } else {
        None
    };
    if !read_only
        && (owner["permission"] != "project"
            || (!human_turn
                && !mediated_edit
                && !delegated_check
                && team_npm_hash.is_none()
                && !team_script_approved
                && continuation.is_none()))
    {
        if requested_effect == "script_run" {
            return Err(if owner["permission"] != "project" {
                "This session cannot run project scripts. Open a project chat with permission to run commands, then request the script again."
            } else {
                "This script request cannot be approved from this message. Ask to run the script directly in the project chat so Tiller can show you an approval."
            }.into());
        }
        return Err("This action requires a human turn with project permissions".into());
    }
    if !read_only && let Some(reason) = operations::held(app) {
        return Err(reason);
    }
    if op == "script_list" {
        return super::script_connectors::list_for_pi(app);
    }
    if op == "script_run" {
        let (script, context) = super::script_connectors::prepare(app, args)?;
        let directory = registry.directory(source).map_err(|e| e.to_string())?;
        approved_exact(&directory, &call, &context, "script_run")?;
        let pin: tiller_connectors::scripts::Pin = serde_json::from_value(context["pin"].clone())
            .map_err(|_| "Invalid script fingerprint.")?;
        let arguments: Vec<String> = serde_json::from_value(context["arguments"].clone())
            .map_err(|_| "Invalid arguments.")?;
        let store = tiller_integrations::named_keys::NamedKeys::new(&app.runtime);
        let mut values = Vec::new();
        for name in &script.keys {
            values.push((name.clone(), store.load(name).await?));
        }
        let output = tiller_connectors::scripts::execute(
            &script,
            &pin,
            &arguments,
            &values,
            &session.cwd,
            Duration::from_secs(
                context["timeout_seconds"]
                    .as_u64()
                    .ok_or("Invalid script timeout")?,
            ),
        )
        .await?;
        let timed_out = output.timed_out;
        let mut result =
            serde_json::to_value(output).map_err(|_| "Could not encode script result.")?;
        if timed_out {
            result["warning"] = json!(
                "The script timed out. The remote outcome is unknown; check it before retrying a write."
            );
        }
        return Ok(result);
    }
    if op == "check_effect" {
        if requested_effect == "script_run" {
            let (_, context) = super::script_connectors::prepare(app, &args["tool_input"])?;
            return Ok(
                json!({"allowed":true,"command_review_required":true,"approval_context":context}),
            );
        }
        if matches!(requested_effect, "git_stage" | "git_commit") {
            let directory = registry.directory(source).map_err(|e| e.to_string())?;
            if !human_turn
                || owner["edit_mode"] != "direct"
                || !session_profile_allows(&directory, requested_effect)
            {
                return Err("Git writes require a human task with direct edit permissions.".into());
            }
            let data = app.data.lock().await;
            let selected = data
                .projects
                .iter()
                .find(current_project)
                .ok_or("Project closed")?;
            let roots = project_roots::current(app, selected)
                .filter(|grant| grant.command)
                .collect::<Vec<_>>();
            return Ok(
                json!({"allowed":true,"review_required":false,"command_roots":roots,"chat_mode":session_mode}),
            );
        }
        if matches!(requested_effect, "write" | "edit")
            && let Some(path) = args["path"].as_str()
            && !FsPath::new(path).starts_with(&session.cwd)
        {
            let data = app.data.lock().await;
            let selected = data
                .projects
                .iter()
                .find(current_project)
                .ok_or("Project closed")?;
            let grant = project_roots::find(app, selected, FsPath::new(path), true)
                .filter(|grant| {
                    human_turn
                        || assigned_roots
                            .iter()
                            .any(|saved| saved.edit && project_roots::same_grant(grant, saved))
                })
                .ok_or("The additional folder has no edit grant for this path")?;
            return Ok(
                json!({"allowed":true,"review_required":true,"root":grant,"chat_mode":session_mode}),
            );
        }
        if matches!(requested_effect, "bash" | "git_inspect") && (human_turn || assignment_checks) {
            let data = app.data.lock().await;
            let selected = data
                .projects
                .iter()
                .find(current_project)
                .ok_or("Project closed")?;
            let roots = project_roots::current(app, selected)
                .filter(|grant| {
                    grant.command
                        && (human_turn
                            || assigned_roots.iter().any(|saved| {
                                saved.command && project_roots::same_grant(grant, saved)
                            }))
                })
                .collect::<Vec<_>>();
            return Ok(
                json!({"allowed":true,"review_required":false,"command_roots":roots,
                "command_review_required":requested_effect=="bash" && matches!(session_mode,tiller_core::ChatMode::EditAuto|tiller_core::ChatMode::AskEdits),"chat_mode":session_mode}),
            );
        }
        return Ok(
            json!({"allowed":true,"review_required":mediated_edit || (session_mode==tiller_core::ChatMode::AskEdits && matches!(requested_effect,"write"|"edit")),"chat_mode":session_mode,
            "command_review_required":requested_effect=="prepare_npm_dependencies"}),
        );
    }
    if op == "delivery_gate" {
        if let Some(reason) = operations::held(app) {
            return Ok(json!({"allowed":false,"reason":reason}));
        }
        if let Some(key) = args["key"].as_str().filter(|k| {
            *k == "team-plan"
                || k.strip_prefix("team-plan-")
                    .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        }) {
            return super::teams::planning_gate(app, source, key);
        }
        if let Some(key) = args["key"]
            .as_str()
            .filter(|k| k.starts_with("team-letter-") || k.starts_with("team-decision-"))
        {
            let id = key
                .strip_prefix("team-letter-")
                .or_else(|| key.strip_prefix("team-decision-"))
                .unwrap();
            if Uuid::parse_str(id).is_err() {
                return Err("Invalid team delivery ID".into());
            }
            return super::teams::board_gate(app, source, key, &call.epoch);
        }
        if let Some(key) = args["key"]
            .as_str()
            .filter(|key| key.starts_with("reply:peer:"))
            && team_links::reply_valid(app, source, key) == Some(false)
        {
            return Err("This manager reply no longer has a valid link".into());
        }
        if let Some(key) = args["key"].as_str().filter(|key| key.starts_with("peer:")) {
            if key[5..].parse::<Uuid>().is_err() {
                return Err("Invalid peer question".into());
            }
            let _serial = app.decision_update.lock().await;
            let dir = registry
                .directory(source)
                .map_err(|e| e.to_string())?
                .join("mail");
            let file = dir.join(tiller_native_sessions::mail_filename::envelope(&key));
            let mail: Value =
                serde_json::from_reader(fs::File::open(&file).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            if mail["delivery"]["paScope"].is_object()
                && !personal_assistant::valid_mail(
                    app,
                    source,
                    mail["source"].as_str().unwrap_or(""),
                    key,
                    &mail,
                )
            {
                return Err("This PA message no longer has a valid team grant".into());
            }
            if mail["delivery"]["managerLink"].is_object()
                && !team_links::valid_mail(
                    app,
                    source,
                    mail["source"].as_str().unwrap_or(""),
                    key,
                    &mail,
                )
            {
                return Err("This manager message no longer has a valid link".into());
            }
            if mail["delivery"]["teamId"].is_string() {
                let gate = super::teams::assignment_gate(app, source, key, &call.epoch)?;
                if gate["allowed"] != true {
                    return Ok(gate);
                }
            }
            if mail["delivery"]["expires_at"]
                .as_u64()
                .is_some_and(|until| until <= evidence_now())
            {
                return Ok(json!({"allowed":false,"expired":true}));
            }
            let rank = |access: &Value, mode: &Value| {
                if access != "project" {
                    0
                } else if mode == "review" {
                    1
                } else {
                    2
                }
            };
            let sender = &mail["delivery"];
            let held = dir
                .join("held")
                .join(tiller_native_sessions::mail_filename::envelope(&key));
            let approved = fs::read(held.with_extension("decision"))
                .ok()
                .and_then(|b| serde_json::from_slice::<String>(&b).ok())
                .as_deref()
                == Some("approved");
            if !approved
                && rank(&owner["permission"], &owner["edit_mode"])
                    < rank(&sender["permission"], &sender["mode"])
            {
                fs::create_dir_all(held.parent().unwrap()).map_err(|e| e.to_string())?;
                let from = mail["source"].as_str().ok_or("Missing sender")?;
                registry
                    .enqueue(
                        from,
                        &format!("hold:{key}"),
                        source,
                        Some(&call.entry),
                        "The receiving session requires approval for this message.",
                    )
                    .map_err(|e| e.to_string())?;
                fs::rename(file, held).map_err(|e| e.to_string())?;
                drop(_serial);
                native_sessions::wake_addressed(app, from).await;
                return Ok(json!({"allowed":false,"held":true}));
            }
        }
        let in_turn = human_entry.filter(|origin| {
            args["at_tool_boundary"] == true
                && args["key"].as_str().is_some_and(|key| {
                    bound_result(&registry, source, &session.cwd, key, evidence_now()).is_ok_and(
                        |(_, assignment)| assignment["delivery"]["authority"]["origin"] == *origin,
                    )
                })
        });
        return Ok(json!({"allowed":true,"in_turn":in_turn}));
    }
    if op == "prepare_npm_dependencies" {
        let directory = registry.directory(source).map_err(|e| e.to_string())?;
        if (!human_turn && team_npm_hash.is_none())
            || !session_profile_allows_bash(&directory)
            || !session_profile_allows(&directory, op)
        {
            return Err(
                "Preparing npm dependencies requires a human task with Bash access.".into(),
            );
        }
        let folder = if args["root_id"].is_null() {
            None
        } else {
            let id = args["root_id"]
                .as_str()
                .filter(|id| {
                    id.len() == 32
                        && id
                            .bytes()
                            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
                })
                .ok_or("Choose a project folder by its grant ID.")?;
            Some(id)
        };
        let root = if let Some(id) = folder {
            let data = app.data.lock().await;
            let selected = data
                .projects
                .iter()
                .find(current_project)
                .ok_or("Project closed")?;
            project_roots::current(app, selected)
                .find(|grant| grant.id == id && grant.command)
                .and_then(project_roots::grant_folder)
                .ok_or("That project folder has no active command grant.")?
        } else {
            project::open_project_root(&session.cwd)
                .map_err(|_| "The project folder could not be opened.")?
        };
        return npm_dependencies::prepare(root, &directory, folder, team_npm_hash.as_deref()).await;
    }
    let mut headers = HeaderMap::new();
    headers.insert(
        header::ORIGIN,
        app.ui_origin
            .parse()
            .map_err(|_| "Invalid service origin")?,
    );
    let action = |result: ResultJson| {
        result.map(|Json(value)| value).map_err(|(_, Json(err))| {
            err["error"]
                .as_str()
                .unwrap_or("Tiller operation failed")
                .to_owned()
        })
    };
    // An interrupted call may already have changed the outside world. Keep the
    // pending marker until a result is durable. Never replay an ambiguous effect.
    if call.request.is_empty() || call.request.len() > 256 {
        return Err("Invalid tool call identity".into());
    }
    use sha2::{Digest, Sha256};
    let directory = registry
        .directory(source)
        .map_err(|e| e.to_string())?
        .join("ledger");
    #[cfg(unix)]
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&directory)
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let _ledger_guards = tiller_native_sessions::windows_private_dir::ensure_tree(&directory)
        .map_err(|e| e.to_string())?;
    let digest = format!("{:x}", Sha256::digest(call.request.as_bytes()));
    let journal = directory.join(format!("{digest}.json"));
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(op, &call.args)).map_err(|e| e.to_string())?)
    );
    let mut marker = tempfile::NamedTempFile::new_in(&directory).map_err(|e| e.to_string())?;
    serde_json::to_writer(
        &mut marker,
        &json!({"entry":call.entry,"operation":op,"fingerprint":fingerprint,"status":"pending"}),
    )
    .map_err(|e| e.to_string())?;
    marker.as_file().sync_all().map_err(|e| e.to_string())?;
    match marker.persist_noclobber(&journal) {
        Ok(_) => super::sync_state_directory(&directory).map_err(|e| e.to_string())?,
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
            let prior: Value =
                serde_json::from_reader(fs::File::open(&journal).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            if prior["entry"] != call.entry || prior["fingerprint"] != fingerprint {
                return Err("Tool call identity conflict".into());
            }
            return match prior["status"].as_str(){
                Some("done")=>Ok(prior["result"].clone()),
                Some("failed")=>Err(prior["error"].as_str().unwrap_or("Operation failed").into()),
                _=>Err("This operation started earlier. Inspect its receipt before attempting it again.".into())
            };
        }
        Err(e) => return Err(e.error.to_string()),
    }
    let result = async {match op {
        "delivery_expired"=>{
            let key=text("key")?;
            if key.strip_prefix("peer:").is_none_or(|s|Uuid::parse_str(s).is_err()){return Err("Invalid original question".into());}
            let path=registry.directory(source).map_err(|e|e.to_string())?.join("mail").join(tiller_native_sessions::mail_filename::envelope(&key));
            let mail:Value=serde_json::from_reader(fs::File::open(&path).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            if mail["delivery"]["expires_at"].as_u64().is_none_or(|v|v>evidence_now()){return Err("This question is still active".into())}
            let target=mail["source"].as_str().ok_or("Unknown sender")?;
            registry.enqueue(target,&format!("expired:{key}"),source,Some(&call.entry),"The receiving session opened after this question expired.").map_err(|e|e.to_string())?;
            fs::rename(&path,path.with_extension("expired")).map_err(|e|e.to_string())?;
            ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_mail","action":"expired","id":key,"chat":source,"entry":call.entry,"target":target,"project":project})]).map_err(|e|e.to_string())?;
            native_sessions::wake_addressed(app,target).await;
            Ok(json!({"status":"expired","to":target}))
        }
        "pace_loop"=>{
            let mut cursor=Some(call.entry.as_str());
            let mut schedule=None;
            for _ in 0..entries.len(){
                let Some(entry)=cursor.and_then(|id|entries.get(id))else{break};
                if entry["message"]["role"]=="user"{break}
                if entry["type"]=="custom_message"{
                    if entry["customType"]=="tiller.delivery" && entry["details"]["source"]=="schedule"{
                        schedule=entry["details"]["key"].as_str().and_then(|key|key.strip_prefix("schedule:")).and_then(|s|s.split(':').next()).and_then(|s|Uuid::parse_str(s).ok());
                    }break;
                }
                cursor=entry["parentId"].as_str();
            }
            if let Some(reason)=operations::held(app){return Err(reason)}
            let job=schedule.ok_or("This turn was not woken by a session schedule")?;
            session_schedules::pace_authorized(app,source,job,args["seconds"].as_u64().ok_or("Invalid interval")?,text("reason")?.into()).await
        }
        "lifecycle_checkpoint" => {
            let reason=text("reason")?;
            match reason {
                "before_compact" | "before_switch" | "before_shutdown" => {
                    let body=checkpoint_summary(source,&call.entry,&entries);
                    continuity::native_handover(app,&project,source,&call.entry,reason,&body)
                }
                "after_compact" => action(session_schedules::list(State(app.clone()),Path(source.clone())).await),
                _ => Err("Unknown session boundary".into())
            }
        }
        "delivery_settled" => {
            let key=text("key")?;
            if key.strip_prefix("peer:").is_none_or(|suffix|Uuid::parse_str(suffix).is_err()){return Err("Invalid delivery identifier".into());}
            let event=entries.get(text("delivery_entry")?).ok_or("Missing delivery entry")?;
            if event["type"]!="custom_message" || event["customType"]!="tiller.delivery" || event["details"]["key"]!=key || !key.starts_with("peer:"){
                return Err("No matching session question".into())
            }
            let mail=fs::read(registry.directory(source).map_err(|e|e.to_string())?.join("mail").join(tiller_native_sessions::mail_filename::envelope(&key))).map_err(|_|"Missing original envelope")?;
            let original:Value=serde_json::from_slice(&mail).map_err(|_|"Invalid original envelope")?;
            let target=original["source"].as_str().ok_or("Missing sending session")?;
            if original["target"]!=*source || event["details"]["source"]!=target || (registry.get(target).map_err(|_|"Unknown sender")?.cwd!=session.cwd && !registry.worktree_peers(source,target)
                && !super::teams::cross_project_assignment_reply(app,source,target,key,&original)
                && !super::teams::cross_project_review_reply(app,source,target,key)
                && !personal_assistant::valid_mail(app,source,target,key,&original)
                && !team_links::valid_mail(app,source,target,key,&original)) {return Err("Invalid reply destination".into());}
            let body=text("reply")?;
            let delivery_settled = args["aborted"] == false
                && last_assistant.is_some_and(|message| message["stopReason"] == "stop")
                && active_delivery.is_some_and(|active| active["id"] == event["id"])
                && event["details"]["origin_entry"] == original["origin_entry"];
            let mut completed = delivery_settled && !turn_denied;
            let mut gate_failure = None;
            if active_delivery.is_some_and(|active| active["id"]==event["id"]) && original["target"]==*source && event["details"]["origin_entry"]==original["origin_entry"] {
                let expired_edit = if other_denial || args["aborted"] != false { None } else { expired_edit };
                gate_failure = super::teams::settled(app,source,key,&call.entry,!delivery_settled || other_denial,expired_edit,args["reply"].as_str().unwrap_or("")).await?;
                if gate_failure.is_some() { completed = false; }
            }
            let body = gate_failure.as_deref().unwrap_or(body);
            let can_return = completed
                && assignment_is_current(&registry,&original,event,source,&session.cwd,evidence_now())
                && original["delivery"]["task"].as_str().is_some_and(peer_key);
            let delivery = if can_return {
                json!({"assignment_result":key,"task":original["delivery"]["task"]})
            } else if completed && original["delivery"]["review_of"].is_string()
                && assignment_review_result(&registry,target,source,&session.cwd,key,&original,evidence_now()).is_ok()
            {
                let data = app.data.lock().await;
                if data.chats.iter().any(|chat| chat.id == *source && !chat.archived
                    && chat.project_id.as_ref() == Some(&project) && chat.role == tiller_core::SessionRole::Lane
                    && chat.agent_kind.as_deref() == Some("reviewer"))
                {
                    json!({"review_result":key,"task":original["delivery"]["task"]})
                } else {Value::Null}
            } else { Value::Null };
            // Failed attempts remain visible, leaving the stable successful result
            // available for a Pi retry of the same delivery.
            let receipt = if !completed {
                let attempt = format!("{:x}",Sha256::digest(call.entry.as_bytes()));
                format!("failed:{key}:{}", &attempt[..16])
            } else if delivery.is_null() {
                format!("reply:{key}")
            } else {
                format!("result:{key}")
            };
            registry.enqueue_with(target,&receipt,source,Some(&call.entry),body,delivery,false).map_err(|e|e.to_string())?;
            if original["delivery"]["notify_when_idle"]==true {
                let at=evidence_now();
                registry.enqueue_with(target,&format!("idle:{key}"),source,Some(&call.entry),"The receiving lane has settled.",json!({"sent_at":at}),false).map_err(|e|e.to_string())?;
                ledger::append(&app.runtime,&[json!({"at":at,"entity":"session_mail","action":"lane idle","id":key,"chat":source,"entry":call.entry,"target":target,"project":project})]).map_err(|e|e.to_string())?;
            }
            native_sessions::wake_addressed(app,target).await;
            Ok(json!({"delivery":receipt,"to":target}))
        }
        "review_assignment" => {
            let assignment = continuation.ok_or("No assignment result to review")?;
            let to = text("to")?;
            let body = text("message")?;
            if chat_workflow::permission_relay(body) {
                return Err("A denied action needs a new human decision before delegation".into());
            }
            let reviewer = {
                let data = app.data.lock().await;
                let mut reviewers = data.chats.iter().filter(|chat|
                    !chat.archived && chat.project_id.as_ref() == Some(&project)
                    && chat.role == tiller_core::SessionRole::Lane
                    && chat.agent_kind.as_deref() == Some("reviewer")
                    && (chat.id == to || chat_titles::shown(&chat.title) == to));
                let reviewer = reviewers.next().ok_or("Choose an existing reviewer in this project")?;
                if reviewers.next().is_some() {
                    return Err("Several reviewers have this name. Use an exact session ID.".into());
                }
                if reviewer.id == assignment.author
                    || registry.get(&reviewer.id).map_err(|e| e.to_string())?.cwd != session.cwd
                {
                    return Err("Choose a different reviewer in the same project folder".into());
                }
                reviewer.id.clone()
            };
            let hash = Sha256::digest(format!("tiller:review:{}:{reviewer}",assignment.receipt).as_bytes());
            let key = format!("peer:{}",Uuid::from_bytes(hash[..16].try_into().expect("fixed hash prefix")));
            let delivery = json!({
                "review_of":assignment.receipt,
                "task":assignment.assignment["delivery"]["task"],
                "expires_at":assignment.assignment["delivery"]["expires_at"],
                "sent_at":evidence_now()
            });
            let original = assignment.assignment["text"].as_str().ok_or("Missing assignment request")?;
            let reported = assignment.result["text"].as_str().ok_or("Missing worker report")?;
            let message = format!("{body}\n\nOriginal assignment\n{original}\n\nWorker report\n{reported}");
            let _serial = app.decision_update.lock().await;
            if let Some(existing) = queued_assignment_delivery(&registry,&reviewer,&key)? {
                if existing["text"] != message {
                    return Err("This reviewer already received this result with different instructions".into());
                }
                return Ok(json!({"status":"already_dispatched","delivery":key,"task":delivery["task"],"to":reviewer}));
            }
            registry.enqueue_with(&reviewer,&key,source,Some(&call.entry),&message,delivery.clone(),false)
                .map_err(|e| e.to_string())?;
            drop(_serial);
            native_sessions::wake_addressed(app,&reviewer).await;
            Ok(json!({"status":"queued","delivery":key,"task":delivery["task"],"to":reviewer}))
        }
        "return_assignment" => {
            let AssignmentResult {author, receipt, assignment: original, ..} =
                continuation.ok_or("No assignment result to return")?;
            let body = text("message")?;
            if chat_workflow::permission_relay(body) {
                return Err("A denied action needs a new human decision before delegation".into());
            }
            let origin = original["origin_entry"].as_str().ok_or("The assignment has no human origin")?;
            let prior_delivery = reply_request(&receipt).ok_or("Invalid worker result receipt")?;
            let hash = Sha256::digest(format!("tiller:return:reply:{prior_delivery}").as_bytes());
            let key = format!("peer:{}",Uuid::from_bytes(hash[..16].try_into().expect("fixed hash prefix")));
            let mut delivery = original["delivery"].clone();
            delivery["return_of"] = json!(receipt);
            delivery["sent_at"] = json!(evidence_now());
            delivery["summary"] = json!(body.lines().next().unwrap_or("").chars().take(180).collect::<String>());
            let _serial = app.decision_update.lock().await;
            if let Some(existing) = queued_assignment_delivery(&registry,&author,&key)? {
                if existing["text"] != body {
                    return Err("This result has already been returned with different feedback".into());
                }
                return Ok(json!({"status":"already_dispatched","delivery":key,"task":delivery["task"],"to":author}));
            }
            registry.enqueue_with(&author,&key,source,Some(origin),body,delivery.clone(),false)
                .map_err(|e|e.to_string())?;
            drop(_serial);
            native_sessions::wake_addressed(app,&author).await;
            Ok(json!({"status":"queued","delivery":key,"task":delivery["task"],"to":author}))
        }
        "list_agents" => {
            let data=app.data.lock().await;
            let names=data.chats.iter().map(|c|(c.id.clone(),chat_titles::shown(&c.title))).collect();
            let decisions=decisions::pending_for_ledger(app,&names).map_err(|e|e.to_string())?;
            let rows=data.chats.iter().filter(|chat|!chat.archived &&
                (chat.project_id.as_ref()==Some(&project)||registry.worktree_peers(source,&chat.id)) &&
                data.projects.iter().any(|p|Some(&p.id)==chat.project_id.as_ref()&&!p.archived&&p.backup_folder.is_none()))
                .filter_map(|chat|{
                    let meta=registry.get(&chat.id).ok()?;
                    let owner=registry.owner(&chat.id).ok().flatten();
                    let waiting=decisions.iter().any(|d|d["chat"]==chat.id)
                        || !native_sessions::pending(&registry,&chat.id).ok()?.is_empty()
                        || !native_sessions::held_messages(&registry,&chat.id).ok()?.is_empty();
                    let activity=native_sessions::lane_activity(&registry,&chat.id,owner.as_ref(),chat.busy,waiting).ok()?;
                    Some(json!({"activity":activity,"id":chat.id,"name":chat_titles::shown(&chat.title),"role":chat.role,"kind":chat.agent_kind,
                        "usage":registry.usage(&chat.id).ok().flatten(),"parent":chat.agent_parent,"cwd":meta.cwd,"created_at_ms":chat.created_at_ms,
                        "model":owner.as_ref().and_then(|o|o["model"].as_str()).unwrap_or(&chat.model),"owner":owner}))
                }).collect::<Vec<_>>();
            Ok(json!({"sessions":rows}))
        }
        "send_message" | "assign_session" => {
            if !app.engine.harness_settings().cross_chat {return Err("Session messaging is disabled in settings".into());}
            let to = text("to")?;
            if to==source{return Err("Choose another session".into())}
            let assignment = op == "assign_session";
            let sandbox_checks = assignment && args["sandbox_checks"] == true;
            if assignment && app.engine.harness_settings().pause_assignments {
                return Err("New assignments are paused.".into());
            }
            if sandbox_checks && !session_profile_allows_bash(&registry.directory(source).map_err(|e|e.to_string())?) {
                return Err("The manager's session profile does not allow Bash checks.".into());
            }
            let mut cursor=Some(call.entry.as_str());
            let mut human_entry=None;
            for _ in 0..entries.len(){
                let Some(entry)=cursor.and_then(|id|entries.get(id))else{break};
                if entry["message"]["role"]=="user"{human_entry=cursor;break}
                if entry["type"]=="custom" && entry["customType"]=="tiller.permission-denied" {
                    operations::alert(app,"A session attempted a delegation after a denied tool call. Review the source turn.");
                    return Err("A denied tool call requires human review before delegation from this turn".into());
                }
                cursor=entry["parentId"].as_str();
            }
            let body = text("message")?;
            if chat_workflow::permission_relay(body) {
                operations::alert(app,"A session attempted to delegate a refused operation.");
                ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_mail","action":"refused delegation","id":call.request,"chat":source,"entry":call.entry,"project":project})]).map_err(|e|e.to_string())?;
                return Err("A denied operation needs a new human decision before delegation.".into());
            }
            let data = app.data.lock().await;
            let mut recipients = data.chats.iter().filter(|c| {
                !c.archived
                    && (c.project_id.as_ref() == Some(&project) || registry.worktree_peers(source,&c.id))
                    && data.projects.iter().any(|p|Some(&p.id)==c.project_id.as_ref()&&!p.archived&&p.backup_folder.is_none())
                    && (c.id == to || chat_titles::shown(&c.title) == to)
            });
            let recipient = recipients.next().ok_or("Unknown destination session")?;
            if recipients.next().is_some() {
                return Err("Several sessions have this name. Use an exact session ID.".into());
            }
            if recipient.id==*source {return Err("Choose another session".into());}
            let origin = if assignment {
                let origin = human_entry.ok_or("An assignment needs a human task in the current Pi turn.")?;
                let sender = data.chats.iter().find(|chat| &chat.id==source).ok_or("Unknown manager")?;
                if sender.role != tiller_core::SessionRole::Manager
                    || recipient.role != tiller_core::SessionRole::Lane
                    || recipient.project_id != sender.project_id
                    || registry.get(&recipient.id).map_err(|e|e.to_string())?.cwd != session.cwd
                    || session.cwd.canonicalize().ok().as_ref() != Some(&session.cwd)
                {
                    return Err("Assign an existing lane in the same open project folder.".into());
                }
                origin
            } else { &call.entry };
            let key = format!("peer:{}", Uuid::new_v4());
            let rank=|owner:&Value|if owner["permission"]!="project"{0}else if owner["edit_mode"]=="review"{1}else{2};
            let receiver=registry.owner(&recipient.id).map_err(|e|e.to_string())?;
            let required_rank=if assignment {1}else{rank(&owner)};
            let held=receiver.as_ref().is_some_and(|other|rank(other)<required_rank);
            let mut delivery=json!({"summary":args["summary"].as_str().unwrap_or_else(||body.lines().next().unwrap_or("")).chars().take(180).collect::<String>(),
                "notify_when_idle":args["notify_when_idle"].as_bool().unwrap_or(true),"sent_at":evidence_now(),"expires_at":evidence_now()+86_400_000,
                "permission":owner["permission"],"mode":owner["edit_mode"]});
            if assignment {
                delivery["assignment"] = json!(true);
                delivery["task"] = json!(key);
                delivery["allow_review_edits"] = json!(true);
                delivery["mode"] = json!("review");
                delivery["authority"] = json!({"root":session.cwd,"scope":"reviewed_edits","origin":origin});
                if sandbox_checks {
                    delivery["authority"]["checks"] = json!("read_only_local");
                }
                let selected = data.projects.iter().find(current_project).ok_or("Project closed")?;
                let roots = project_roots::select(app,selected,&args["roots"],sandbox_checks)?;
                if !roots.is_empty() {
                    delivery["authority"]["extra_roots"] = json!(roots);
                }
            }
            registry.enqueue_with(&recipient.id,&key,source,Some(origin),body,delivery,held).map_err(|e|e.to_string())?;
            let id=recipient.id.clone();
            drop(data);
            ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_mail","action":if held{"held"}else{"sent"},"id":key,"chat":source,"entry":call.entry,"target":id,"project":project})]).map_err(|e|e.to_string())?;
            if held {
                registry.enqueue(source,&format!("hold:{key}"),&id,None,"The receiving session requires approval for this message.").map_err(|e|e.to_string())?;
            } else { native_sessions::wake_addressed(app,&id).await; }
            Ok(json!({"status":if held{"held"}else{"queued"},"delivery":key,"to":id}))
        }
        "public_page"=>{
            let authorized=human_turn || app.data.lock().await.chats.iter().any(|c|&c.id==source && c.agent_kind.as_deref()==Some("web-fetch"));
            if !authorized{return Err("Public web access requires a human request or an assigned web reader.".into());}
            tiller_integrations::public_page::read(text("url")?).await
        },
        "inspect_project"=>action(project_inspector::handle(State(app.clone()),Path(project.clone()),headers,Json(project_inspector::Inspect{path:text("path")?.into(),table:args["table"].as_str().map(str::to_owned)})).await),
        "background_output" => background::inspect(app,source,Some(Uuid::parse_str(text("id")?).map_err(|_|"Invalid task ID")?)).await,
        "background_start" => background::launch(app, source, Some(text("command")?.into())).await,
        "background_list" => background::inspect(app, source, None).await,
        "background_stop" => {
            background::cancel(
                app,
                source,
                Uuid::parse_str(text("id")?).map_err(|_| "Invalid task ID")?,
            )
            .await
        }
        "watch_file" => {
            background::watch(
                app,
                source,
                serde_json::from_value(args.clone()).map_err(|_| "Invalid file watcher")?,
            )
            .await
        }
        "cron_list" => {
            action(session_schedules::list(State(app.clone()), Path(source.clone())).await)
        }
        "command_schedule" | "cron_create" | "cron_delete" => {
            let mut fields = args.clone();
            fields["action"] = json!(if op != "cron_delete" {
                "create"
            } else {
                "delete"
            });
            action(
                session_schedules::edit(
                    State(app.clone()),
                    Path(source.clone()),
                    headers,
                    Json(serde_json::from_value(fields).map_err(|_| "Invalid schedule")?),
                )
                .await,
            )
        }
        "artifact_list"|"artifact_open"|"artifact_publish"|"artifact_comment"|"artifact_watch"=>{
            let mut fields=args.clone();
            fields["action"]=json!(op.trim_start_matches("artifact_"));
            action(artifacts::handle(State(app.clone()),Path(source.clone()),headers,Json(serde_json::from_value(fields).map_err(|_|"Invalid document operation")?)).await)
        }
        "watch_list"|"watch_start"|"watch_stop"=>{
            let mut fields=args.clone();
            fields["action"]=json!(op.trim_start_matches("watch_"));
            action(watchers::handle(State(app.clone()),Path(source.clone()),headers,Json(serde_json::from_value(fields).map_err(|_|"Invalid watcher configuration")?)).await)
        }
        "verdict_run"=>action(release_verdict::run(State(app.clone()),Path(project.clone()),headers,Json(serde_json::from_value(json!({"ticket":text("ticket")?,"source":{"session":source,"entry":call.entry}})).map_err(|_|"Invalid ticket source")?)).await),
        "verdict_show"=>action(release_verdict::show(State(app.clone()),Path(project.clone()),Query(serde_json::from_value(args.clone()).map_err(|_|"Invalid ticket")?)).await),
        "cluster_inventory"=>cluster::inventory(app,&project,text("resource")?).await,
        "draft_outbound"=>action(outbox::handle(State(app.clone()),Path(source.clone()),headers,Json(outbox::Action::Propose{message:serde_json::from_value(args["message"].clone()).map_err(|_|"Invalid outbound message")?})).await),
        "save_memory"=>action(continuity::handle(State(app.clone()),Path(source.clone()),headers,Json(continuity::Action::Save{
            name:text("name")?.into(), description:text("description")?.into(),kind:text("kind")?.into(), body:text("body")?.into(),version:args["version"].as_str().map(str::to_owned)
        })).await),
        "external_reply"=>action(external_mail::handle(State(app.clone()),Path(source.clone()),headers,Json(external_mail::Action::Reply{to:text("to")?.into(),kind:text("kind")?.into(),ticket:text("ticket")?.into(),text:text("text")?.into()})).await),
        "external_worker"=>action(external_mail::handle(State(app.clone()),Path(source.clone()),headers,Json(external_mail::Action::Worker{worker:serde_json::from_value(args.clone()).map_err(|_|"Invalid worker roster fields")?})).await),
        "external_read"=>action(external_mail::handle(State(app.clone()),Path(source.clone()),headers,Json(external_mail::Action::Read{id:text("id")?.into()})).await),
        "spawn_agent"=>action(chat_workflow::new_agent(State(app.clone()),Path(source.clone()),headers,
            Json(serde_json::from_value(args.clone()).map_err(|_|"Invalid lane brief")?)).await),
        "version_reservations"=>{
            let data=app.data.lock().await;
            let p=data.projects.iter().find(|p|p.id==project).ok_or("Project unavailable")?;
            Ok(json!({"reservations":p.version_reservations}))
        }
        "reserve_version"=>action(manage_project(State(app.clone()),Path(project.clone()),headers,Json(ProjectAction::ReserveVersion{version:text("version")?.into(),ticket:text("ticket")?.into()})).await),
        "ask_user" => {
            decisions::ask_at(
                app,
                source,
                Some(&call.entry),
                serde_json::from_value(args["questions"].clone())
                    .map_err(|_| "Invalid questions")?,
            )
            .await
        }
        "read_memory" => continuity::read_note(app, source, text("name")?).await,
        "handover" => continuity::native_handover(app,&project,source,&call.entry,"model",text("body")?),
        "external_inbox" => action(
            external_mail::handle(
                State(app.clone()),
                Path(source.clone()),
                headers,
                Json(external_mail::Action::Inbox),
            )
            .await,
        ),
        "study_practice"|"study_grade"|"study_review_due"|"research_assess"|"research_source"|"research_draft"|"research_annotate"|"research_claim"|"research_cite"|"research_search"|"research_import"=>{
            let mut fields=args.clone();
            fields["action"]=json!(op.split_once('_').unwrap().1);
            action(notebook::handle(State(app.clone()),Path(project.clone()),headers,Json(serde_json::from_value(fields).map_err(|_|"Invalid notebook request")?)).await)
        }
        "notebook_list" => action(
            notebook::handle(
                State(app.clone()),
                Path(project.clone()),
                headers,
                Json(notebook::Action::List),
            )
            .await,
        ),
        _ => Err("Unsupported native operation".into()),
    }}.await;
    if let Ok(value) = &result
        && let Some(target) = value["to"].as_str()
    {
        native_sessions::wake_visible(app, target).await;
    }
    let stamp = json!({"version":1,"session":source,"entry":call.entry,"epoch":call.epoch,"operation":op,
        "request":call.request,"fingerprint":fingerprint,"at":evidence_now(),"project":project,
        "status":if result.is_ok(){"done"}else{"failed"},"result":result.as_ref().ok(),"error":result.as_ref().err()});
    continuity::atomic(
        &journal,
        &serde_json::to_vec(&stamp).map_err(|e| e.to_string())?,
    )
    .map_err(|_| "Operation result could not be recorded. Inspect the pending receipt.")?;
    ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"session_tool","id":call.request,"action":op,
        "chat":source,"entry":call.entry,"project":project,"target":result.as_ref().ok().and_then(|r|r["to"].as_str()),"success":result.is_ok()})]).map_err(|e|e.to_string())?;
    result
}

/// Store branch-local references so the next owner can inspect the original evidence.
pub(super) fn checkpoint_summary(
    session: &str,
    leaf: &str,
    entries: &HashMap<&str, &Value>,
) -> String {
    let mut cursor = Some(leaf);
    let mut requests = Vec::new();
    let mut tools = Vec::new();
    let mut failures = Vec::new();
    let mut deliveries = Vec::new();
    let mut paths = std::collections::BTreeSet::new();
    for _ in 0..entries.len() {
        let Some((id, entry)) = cursor.and_then(|id| entries.get_key_value(id)) else {
            break;
        };
        let m = &entry["message"];
        if m["role"] == "user" {
            requests.push(*id);
        }
        if m["role"] == "toolResult" && tools.len() < 12 {
            let tool = m["toolName"].as_str().unwrap_or("tool");
            tools.push(format!("{tool} ({id})"));
            if m["isError"] == true {
                failures.push(*id);
            }
        }
        if m["role"] == "assistant" && paths.len() < 20 {
            for call in m["content"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|b| b["type"] == "toolCall")
            {
                if let Some(path) = call["arguments"]["path"].as_str().filter(|s| {
                    s.len() < 256 && !tiller_channel::private(s) && !s.chars().any(char::is_control)
                }) {
                    paths.insert(path);
                }
            }
        }
        if entry["customType"] == "tiller.delivery" && deliveries.len() < 10 {
            deliveries.push(*id);
        }
        cursor = entry["parentId"].as_str();
    }
    format!(
        "Session {session}, branch entry {leaf}\n\nIntent and current request: first entry {}, latest {} ({} human turns).\nFiles referenced: {}\nRecent tools and evidence: {}\nRecent failed tools: {}\nReceived work: {}\nNext step: inspect the latest request and unresolved tool results at this branch before resuming.",
        requests.last().unwrap_or(&"none"),
        requests.first().unwrap_or(&"none"),
        requests.len(),
        paths.into_iter().collect::<Vec<_>>().join(", "),
        tools.join(", "),
        failures.join(", "),
        deliveries.join(", ")
    )
}

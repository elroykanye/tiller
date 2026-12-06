//! Exact-content local approval before each outbound service call.
use super::*;
use tiller_integrations::Outbound;
#[derive(Serialize, Deserialize)]
struct Record {
    id: Uuid,
    chat: String,
    project: String,
    created: u64,
    approved: Option<u64>,
    #[serde(default)]
    before: Option<Value>,
    #[serde(default)]
    files: Vec<Value>,
    #[serde(default)]
    authority: Option<String>,
    status: String,
    #[serde(default)]
    team: Option<teams::DraftOrigin>,
    #[serde(default)]
    proposal: Option<DraftRequest>,
    message: Outbound,
    result: Option<Value>,
    #[serde(default)]
    rules: Vec<Value>,
}
#[derive(Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct DraftRequest {
    entry: String,
    request: String,
    tried: String,
    recommendation: String,
}
impl DraftRequest {
    pub(super) fn new(entry: &str, request: &str, args: &Value) -> Result<Self, String> {
        let field = |key: &str| {
            args[key]
                .as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 4000 && !tiller_channel::private(s))
                .map(str::to_owned)
                .ok_or_else(|| format!("Supply a concise {key} for the operator"))
        };
        Ok(Self {
            entry: entry.into(),
            request: request.into(),
            tried: field("tried")?,
            recommendation: field("recommendation")?,
        })
    }
}
pub(super) fn team_pending(app: &App, project: &str) -> io::Result<Vec<Value>> {
    Ok(all(app)?.into_iter().filter(|r|r.status=="waiting" && r.team.as_ref().is_some_and(|t| t.project_id==project))
        .map(|r|json!({"id":r.id,"sessionId":r.chat,"projectId":r.project,"team":r.team,"proposal":r.proposal,"message":r.message,"files":r.files,"before":r.before,"atMs":r.created})).collect())
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    List,
    Propose { message: Outbound },
    Approve { id: Uuid },
    AllowPrLinks { id: Uuid },
    RevokePrLinks,
    Decline { id: Uuid },
}
fn dir(app: &App) -> PathBuf {
    app.runtime.join("outbox")
}
fn path(app: &App, id: Uuid) -> PathBuf {
    dir(app).join(format!("{id}.json"))
}
fn save(app: &App, r: &Record) -> io::Result<()> {
    super::continuity::atomic(&path(app, r.id), &serde_json::to_vec(r)?)
}
fn all(app: &App) -> io::Result<Vec<Record>> {
    let folder = dir(app);
    fs::create_dir_all(&folder)?;
    let mut rows = vec![];
    for e in fs::read_dir(folder)? {
        let path = e?.path();
        if path.extension().is_some_and(|s| s == "json") {
            rows.push(serde_json::from_slice(&fs::read(path)?)?)
        }
    }
    rows.sort_by_key(|r: &Record| std::cmp::Reverse(r.created));
    Ok(rows)
}
async fn project(app: &App, id: &str) -> Result<String, String> {
    app.data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == id && !c.archived)
        .and_then(|c| c.project_id.clone())
        .ok_or("Open a local project chat.".into())
}
fn policy_path(app: &App, project: &str) -> PathBuf {
    app.runtime
        .join("outbox-policies")
        .join(format!("{:x}.json", Sha256::digest(project)))
}
fn policy(app: &App, project: &str) -> io::Result<Option<Value>> {
    match fs::read(policy_path(app, project)) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
fn pr_number(message: &Outbound, repo: &str) -> Option<u64> {
    if message.action != "slack_post" || !message.thread.is_empty() || !message.subject.is_empty() {
        return None;
    }
    let tail = message
        .text
        .strip_prefix(&format!("https://github.com/{repo}/pull/"))?;
    let n = tail.parse::<u64>().ok()?;
    (n > 0 && n.to_string() == tail).then_some(n)
}
fn attachment_bytes(
    root: &FsPath,
    message: &Outbound,
) -> Result<(Vec<Value>, Vec<tiller_integrations::OutboundFile>), String> {
    let mut receipts = vec![];
    let mut files = vec![];
    let mut total = 0;
    for f in &message.files {
        let name = FsPath::new(&f.path)
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Choose a named file.")?;
        let mime = match name
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "pdf" => "application/pdf",
            "txt" | "md" => "text/plain",
            "csv" => "text/csv",
            "json" => "application/json",
            _ => "application/octet-stream",
        };
        if f.inline && !mime.starts_with("image/") {
            return Err("Choose a PNG, JPEG, GIF or WebP for an inline image.".into());
        }
        let bytes = project::read_file(
            root,
            &f.path,
            5 * 1024 * 1024,
            "Choose files under 5 MiB each.",
        )?;
        total += bytes.len();
        if total > 12 * 1024 * 1024 || tiller_channel::private(&String::from_utf8_lossy(&bytes)) {
            return Err(
                "Attachments exceed 12 MiB combined or contain credential material.".into(),
            );
        }
        let filename: String = name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || "._- ".contains(c) {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        receipts.push(json!({"path":f.path,"filename":filename,"size":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"inline":f.inline}));
        files.push(tiller_integrations::OutboundFile {
            name: filename,
            bytes,
            mime,
            inline: f.inline,
        });
    }
    Ok((receipts, files))
}
async fn dispatch(app: &App, r: &mut Record) -> Result<(), String> {
    if let Some(reason) = super::operations::held(app) {
        return Err(reason);
    }
    let root = super::pi_runtime::project_root(app, &r.project)
        .await
        .map_err(|_| "The project is unavailable.")?;
    let (receipts, files) = attachment_bytes(&root, &r.message)?;
    if receipts != r.files {
        r.files = receipts;
        r.status = "waiting".into();
        r.approved = None;
        r.authority = None;
        save(app, r).map_err(|e| e.to_string())?;
        return Err(
            "An attachment changed. Review its new size and digest before approving.".into(),
        );
    }
    let current = teams::outbound_origin(
        app,
        &r.chat,
        &r.message.action,
        r.team.as_ref().and_then(|t| t.task_id.as_deref()),
    )?;
    if r.team != current {
        return Err("The team assignment changed. Prepare a new draft before sending.".into());
    }
    r.status = "sending".into();
    save(app, r).map_err(|e| e.to_string())?;
    match app
        .integrations
        .deliver_outbound(
            &r.message,
            &r.id.to_string(),
            &files,
            r.before.as_ref().unwrap_or(&Value::Null),
        )
        .await
    {
        Ok(value) => {
            r.status = "confirmed".into();
            r.result = Some(value);
        }
        Err(e) => {
            r.status = "needs reconciliation".into();
            r.result = Some(json!({"error":e}));
        }
    }
    save(app, r).map_err(|e| e.to_string())?;
    super::ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"outbound approval","id":r.id,"action":r.status,"chat":r.chat,"authority":r.authority})]).map_err(|e|e.to_string())
}
pub(super) async fn propose(app: &App, chat: &str, message: Outbound) -> Result<Value, String> {
    propose_with_context(app, chat, message, None).await
}
pub(super) async fn propose_with_context(
    app: &App,
    chat: &str,
    message: Outbound,
    proposal: Option<DraftRequest>,
) -> Result<Value, String> {
    if !app.private_connector_host {
        return Err("Outbound drafts require a local desktop.".into());
    }
    message.validate()?;
    if [&message.text, &message.target, &message.subject]
        .iter()
        .any(|s| tiller_channel::private(s))
    {
        return Err("Remove credentials before drafting.".into());
    }
    let project = project(app, chat).await?;
    let team = teams::outbound_origin(app, chat, &message.action, None)?;
    if proposal.is_some() && team.is_none() {
        return Err("Team session no longer available".into());
    }
    let root = super::pi_runtime::project_root(app, &project)
        .await
        .map_err(|_| "Open a local project.")?;
    let _guard = app.outbox_update.lock().await;
    let rows = all(app).map_err(|e| e.to_string())?;
    if let Some(context) = &proposal
        && let Some(prior) = rows.iter().find(|r| {
            r.chat == chat
                && r.proposal
                    .as_ref()
                    .is_some_and(|p| p.request == context.request && p.entry == context.entry)
        })
    {
        if prior.proposal != proposal || json!(prior.message) != json!(message) {
            return Err("This tool request already identifies a different draft".into());
        }
        return Ok(json!({"draft":prior.id,"status":prior.status}));
    }
    if let Some(r) = rows.iter().find(|r| {
        proposal.is_none()
            && r.team == team
            && r.chat == chat
            && r.status == "waiting"
            && json!(r.message) == json!(message)
    }) {
        return Ok(json!({"draft":r.id,"status":"waiting for human approval"}));
    }
    let rules = super::continuity::action_rules(app, &project, &message.action)
        .map_err(|e| e.to_string())?;
    let before = app.integrations.outbound_state(&message).await.ok();
    let (files, _) = attachment_bytes(&root, &message)?;
    let mut r = Record {
        team,
        proposal,
        files,
        before,
        authority: None,
        rules,
        id: Uuid::new_v4(),
        chat: chat.into(),
        project,
        created: evidence_now(),
        approved: None,
        status: "waiting".into(),
        message,
        result: None,
    };
    save(app, &r).map_err(|e| e.to_string())?;
    if r.team.is_none()
        && let Some(policy) = policy(app, &r.project).map_err(|e| e.to_string())?
        && r.before
            .as_ref()
            .is_some_and(|state| state["public_channel"] == true && policy["state"] == *state)
        && let Ok(repo) = project::github_origin(&root).await
        && policy["repo"] == repo.slug()
        && pr_number(&r.message, &repo.slug()).is_some()
        && policy["rules"]
            == json!(
                r.rules
                    .iter()
                    .map(|v| (&v["name"], &v["version"]))
                    .collect::<Vec<_>>()
            )
        && super::operations::held(app).is_none()
    {
        if let Some(previous) = rows.iter().find(|p| {
            p.project == r.project
                && p.message.text == r.message.text
                && p.before == r.before
                && ["sending", "confirmed", "needs reconciliation"].contains(&p.status.as_str())
        }) {
            r.status = "duplicate".into();
            r.result = Some(json!({"previous":previous.id}));
            save(app, &r).map_err(|e| e.to_string())?;
            return Ok(json!({"draft":r.id,"status":r.status,"previous":previous.id}));
        }
        r.authority = Some("Standing approval for bare project PR links".into());
        r.approved = Some(evidence_now());
        dispatch(app, &mut r).await?;
        return Ok(json!({"draft":r.id,"status":r.status,"receipt":r.result}));
    }
    super::operations::alert(app, "An outbound message is waiting for approval.");
    Ok(json!({"draft":r.id,"status":"waiting for human approval"}))
}
pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(chat): Path<String>,
    h: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &h)?;
    let project = project(&app, &chat)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    let problem = |e: io::Error| error(StatusCode::CONFLICT, e.to_string());
    match action {
        Action::List => (),
        Action::Propose { message } => {
            propose(&app, &chat, message)
                .await
                .map_err(|e| error(StatusCode::CONFLICT, e))?;
        }
        Action::RevokePrLinks => {
            let _guard = app.outbox_update.lock().await;
            if let Err(e) = fs::remove_file(policy_path(&app, &project))
                && e.kind() != io::ErrorKind::NotFound
            {
                return Err(problem(e));
            }
            super::ledger::append(&app.runtime,&[json!({"entity":"standing approval","action":"revoked","project":project,"at":evidence_now()})]).map_err(problem)?;
        }
        Action::Approve { id } | Action::AllowPrLinks { id } | Action::Decline { id } => {
            let allow = !matches!(action, Action::Decline { .. });
            let standing = matches!(action, Action::AllowPrLinks { .. });
            let _guard = app.outbox_update.lock().await;
            let mut r: Record = {
                let mut r: Record =
                    serde_json::from_slice(&fs::read(path(&app, id)).map_err(problem)?)
                        .map_err(|e| problem(e.into()))?;
                if r.project != project || r.status != "waiting" {
                    return Err(error(
                        StatusCode::CONFLICT,
                        "This approval is no longer pending in this project.",
                    ));
                }
                if allow {
                    if standing && r.team.is_some() {
                        return Err(error(
                            StatusCode::CONFLICT,
                            "Team drafts require individual approval",
                        ));
                    }
                    super::operations::gate(&app)?;
                    let rules = super::continuity::action_rules(&app, &project, &r.message.action)
                        .map_err(problem)?;
                    let changed = rules.len() != r.rules.len()
                        || rules
                            .iter()
                            .zip(&r.rules)
                            .any(|(a, b)| a["version"] != b["version"]);
                    if changed {
                        r.rules = rules;
                        save(&app, &r).map_err(problem)?;
                        return Err(error(
                            StatusCode::CONFLICT,
                            "Project memory changed. Review the updated rules before approving again.",
                        ));
                    }
                    let before = app
                        .integrations
                        .outbound_state(&r.message)
                        .await
                        .map_err(|e| error(StatusCode::CONFLICT, e))?;
                    if r.before.as_ref() != Some(&before) {
                        r.before = Some(before);
                        save(&app, &r).map_err(problem)?;
                        return Err(error(
                            StatusCode::CONFLICT,
                            "The account or destination state changed. Review the refreshed details and approve again.",
                        ));
                    }
                    if standing {
                        let root = super::pi_runtime::project_root(&app, &project).await?;
                        let repo = project::github_origin(&root)
                            .await
                            .map_err(|e| error(StatusCode::CONFLICT, e))?
                            .slug();
                        if before["public_channel"] != true
                            || pr_number(&r.message, &repo).is_none()
                        {
                            return Err(error(
                                StatusCode::CONFLICT,
                                "Standing approval requires one bare project PR link in a public, unshared Slack channel.",
                            ));
                        }
                        let rule = json!({"state":before,"repo":repo,"rules":r.rules.iter().map(|v|(&v["name"],&v["version"])).collect::<Vec<_>>(),"at":evidence_now()});
                        super::continuity::atomic(
                            &policy_path(&app, &project),
                            &serde_json::to_vec(&rule).map_err(|e| problem(e.into()))?,
                        )
                        .map_err(problem)?;
                    }
                    r.authority = Some(if r.chat == chat {
                        "Local user".to_owned()
                    } else {
                        format!("Local user via chat {chat}")
                    });
                    r.approved = Some(evidence_now());
                } else {
                    r.status = "declined".into();
                }
                if !allow {
                    save(&app, &r).map_err(problem)?;
                }
                r
            };
            if allow {
                dispatch(&app, &mut r)
                    .await
                    .map_err(|e| error(StatusCode::CONFLICT, e))?;
            }
            super::ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"outbound approval","id":id,"action":r.status,"chat":r.chat,"approved_by_chat":chat})]).map_err(problem)?;
        }
    }
    Ok(Json(
        json!({"standing":policy(&app,&project).map_err(problem)?,"items":all(&app).map_err(problem)?.into_iter().filter(|r|r.project==project).map(|r|{let warnings=artifacts::figures(&r.message.text);let mut row=json!(r);row["unsourced_lines"]=json!(warnings);row}).collect::<Vec<_>>()}),
    ))
}

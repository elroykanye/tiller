//! Operator pull-request actions anchored to the Pi task checkpoint shown on the board.
use super::*;

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Check {
        target: String,
        #[serde(default)]
        for_merge: bool,
    },
    Push {
        branch: PushReleaseBranch,
    },
    Merge {
        branch: PushReleaseBranch,
        number: u64,
    },
    Open {
        branch: PushReleaseBranch,
        title: String,
        body: String,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Input {
    entry_id: String,
    ticket: String,
    #[serde(flatten)]
    action: Action,
}

fn conflict(message: impl Into<String>) -> (StatusCode, Json<Value>) {
    error(StatusCode::CONFLICT, message.into())
}

fn checkpoint<'a>(
    team: &'a Value,
    task_id: &str,
    entry: &str,
    rule: &str,
) -> Result<&'a Value, (StatusCode, Json<Value>)> {
    if team["state"] != "active" || !matches!(team["rules"][rule].as_str(), Some("manager" | "ask"))
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "The team's current policy does not allow a pull request.",
        ));
    }
    let task = team["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["id"] == task_id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Task not found"))?;
    if !matches!(
        task["state"].as_str(),
        Some("ready_for_review" | "complete")
    ) || task["checkpoint"]["entryId"] != entry
        || !task["checkpoint"]["commit"].is_string()
    {
        return Err(conflict(
            "Open a settled task with a recorded Git commit and refresh its checkpoint.",
        ));
    }
    Ok(task)
}

fn known_vendor(provider: &str, model: Option<&str>) -> Option<&'static str> {
    if is_opencode_go(provider) {
        return match model?.rsplit('/').next()?.to_ascii_lowercase().as_str() {
            "deepseek-v4.1-flash" => Some("deepseek"),
            "glm-5.3" => Some("zhipu"),
            _ => None,
        };
    }
    match provider {
        "openai-codex" | "GPT" => Some("openai"),
        "claude-code-cli" | "Claude" => Some("anthropic"),
        _ => None,
    }
}

pub(super) fn is_opencode_go(provider: &str) -> bool {
    matches!(
        provider.to_ascii_lowercase().as_str(),
        "opencode-go" | "opencode_go" | "opencodego"
    )
}

pub(super) fn opposite_vendor(
    author: (&str, Option<&str>),
    reviewer: (&str, Option<&str>),
) -> bool {
    known_vendor(author.0, author.1)
        .zip(known_vendor(reviewer.0, reviewer.1))
        .is_some_and(|(a, b)| a != b)
}

// For a gateway, bind the author's configured model to the actual assistant
// message on this checkpoint's parent chain. Never infer a vendor from a label.
pub(super) fn checkpoint_model(entries: &[Value], point: &Value) -> Option<String> {
    let expected_provider = point["model"]["provider"].as_str()?;
    let expected_model = point["model"]["id"].as_str()?;
    let mut cursor = point["entryId"].as_str();
    for row in entries.iter().rev() {
        if row["id"].as_str() != cursor {
            continue;
        }
        if row["type"] == "message" {
            if row["message"]["role"] == "user" {
                return None;
            }
            if row["message"]["role"] == "assistant" {
                let message = &row["message"];
                return (message["provider"] == expected_provider
                    && message["model"] == expected_model)
                    .then(|| expected_model.to_owned());
            }
        }
        cursor = row["parentId"].as_str();
        if cursor.is_none() {
            return None;
        }
    }
    None
}

fn reviewer_signoff(
    receipts: &[Value],
    author: &str,
    author_provider: &str,
    author_model: Option<&str>,
    provider_for: impl Fn(&str, &str) -> Option<(String, Option<String>)>,
) -> Option<Value> {
    let latest = receipts.iter().filter_map(|r| r["at"].as_u64()).max()?;
    let mut signoff = None;
    for row in receipts.iter().filter(|r| r["at"] == latest) {
        if row["stage"] != "result"
            || row["verdict"] != "PASS"
            || row["session"].as_str()? == author
            || !provider_for(row["session"].as_str()?, row["entry"].as_str()?).is_some_and(
                |(provider, model)| {
                    opposite_vendor(
                        (author_provider, author_model),
                        (&provider, model.as_deref()),
                    )
                },
            )
        {
            return None;
        }
        signoff = Some(
            json!({"sessionId":row["session"],"entryId":row["entry"],"atMs":latest,"head":row["head"]}),
        );
    }
    signoff
}

fn merge_target(checks: &Value, expected: &PushReleaseBranch) -> bool {
    let Some(rows) = checks["checks"].as_array() else {
        return false;
    };
    checks["state"] == "open"
        && checks["draft"] == false
        && checks["head"] == expected.head
        && checks["head_repo"] == expected.repository
        && checks["head_branch"] == expected.branch
        && checks["base_repo"] == expected.repository
        && checks["base_branch"] == expected.target
        && checks["base_head"] == expected.target_head
        && checks["total"].as_u64() == Some(rows.len() as u64)
        && rows
            .iter()
            .all(|r| matches!(r["state"].as_str(), Some("success" | "neutral" | "skipped")))
}

async fn passing_verdict(
    app: &App,
    project_id: &str,
    ticket: &str,
    head: &str,
    root: &FsPath,
) -> Result<bool, (StatusCode, Json<Value>)> {
    let plan = verification_settings(&*app.data.lock().await, Some(project_id), "Build");
    let passed = release_verdict::read(app, project_id, ticket, head)
        .map_err(conflict)?
        .is_some_and(|v| {
            v.passed
                && plan.as_ref().is_some_and(|p| {
                    release_verdict::matches(&v, project_id, root, ticket, head, p)
                })
        });
    Ok(passed)
}

/// Check acceptance against the exact committed checkpoint and authoritative Pi review.
/// The caller holds release_push so verdict and review evidence cannot change midway.
pub(super) async fn verify_task_acceptance(
    app: &App,
    team: &str,
    task: &Value,
) -> Result<(), (StatusCode, Json<Value>)> {
    if task["visualEvidenceRequired"] == true && !team_visual::has_evidence(app, team, task)? {
        return Err(conflict(
            "Attach a screenshot or video for this UI task before acceptance.",
        ));
    }
    let point = &task["checkpoint"];
    let session = point["sessionId"]
        .as_str()
        .ok_or_else(|| conflict("This task has no Pi checkpoint."))?;
    let commit = point["commit"]
        .as_str()
        .ok_or_else(|| conflict("Commit the task before accepting it."))?;
    let registry = app.engine.native_registry();
    let native = registry
        .get(session)
        .map_err(|_| conflict("The task's Pi session is unavailable."))?;
    let directory = registry
        .directory(session)
        .map_err(|_| conflict("The task's Pi session is unavailable."))?;
    let project = fs::read_to_string(directory.join("project-id"))
        .map_err(|_| conflict("The task has no project binding."))?;
    let project_root = active_working_folder(app, &project, "").await?;
    let root = native.cwd.clone();
    if root.to_str() != point["cwd"].as_str() {
        return Err(conflict("The task working folder changed."));
    }
    if root != project_root {
        async fn common(dir: &FsPath) -> Option<PathBuf> {
            let out = tokio::process::Command::new("git")
                .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
                .current_dir(dir)
                .output()
                .await
                .ok()?;
            if !out.status.success() {
                return None;
            }
            PathBuf::from(String::from_utf8(out.stdout).ok()?.trim())
                .canonicalize()
                .ok()
        }
        let (worktree, project) = tokio::join!(common(&root), common(&project_root));
        if worktree.is_none() || worktree != project {
            return Err(conflict(
                "The task working folder is not a worktree of this project.",
            ));
        }
    }
    if project::revision(&root, "HEAD").await.map_err(conflict)? != commit
        || !project::clean_checkout(&root).await.map_err(conflict)?
    {
        return Err(conflict(
            "The task files or commit changed after the checkpoint. Verify the current work first.",
        ));
    }
    super::teams::recheck_gate(app, team, task, &project, &native.cwd)
        .await
        .map_err(conflict)?;
    if project::revision(&root, "HEAD").await.map_err(conflict)? != commit
        || !project::clean_checkout(&root).await.map_err(conflict)?
    {
        return Err(conflict(
            "The project gate changed the task files or commit. Verify the current work first.",
        ));
    }
    let ticket = task["sourceRef"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| task["id"].as_str())
        .ok_or_else(|| conflict("The task has no ticket or ID."))?;
    if !passing_verdict(app, &project, ticket, commit, &root).await? {
        return Err(conflict(
            "Run the project gate for this task and commit before accepting it.",
        ));
    }
    let rows = reviewer_receipts::list(app, &project, ticket, commit).map_err(conflict)?;
    let provider = point["model"]["provider"].as_str().unwrap_or("");
    let author_model = is_opencode_go(provider)
        .then(|| checkpoint_model(&registry.entries(session).ok()?, point))
        .flatten();
    let review = reviewer_signoff(
        &rows,
        session,
        provider,
        author_model.as_deref(),
        |reviewer, entry| {
            let row = registry.entries(reviewer).ok()?.into_iter().find(|row| {
                row["id"] == entry
                    && row["type"] == "message"
                    && row["message"]["role"] == "assistant"
            })?;
            Some((
                row["message"]["provider"].as_str()?.to_owned(),
                row["message"]["model"].as_str().map(str::to_owned),
            ))
        },
    );
    if review.is_none() {
        return Err(conflict(
            "A fresh reviewer on the other vendor must PASS this exact commit before acceptance.",
        ));
    }
    Ok(())
}

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path((pid, team_id, task_id)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    execute(app, pid, team_id, task_id, headers, input, None).await
}

async fn execute(
    app: Arc<App>,
    pid: String,
    team_id: String,
    task_id: String,
    headers: HeaderMap,
    input: Input,
    expected_authority: Option<String>,
) -> ResultJson {
    origin(&app, &headers)?;
    teams::access(&app, &pid).await?;
    let team = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|s| s.team(&pid, &team_id))
        .map_err(|e| match e {
            tiller_teams::Error::Missing(_) => error(StatusCode::NOT_FOUND, "Team not found"),
            _ => error(StatusCode::INTERNAL_SERVER_ERROR, "Could not read team"),
        })?;
    let rule = if matches!(
        input.action,
        Action::Merge { .. }
            | Action::Check {
                for_merge: true,
                ..
            }
    ) {
        "merge"
    } else {
        "pr"
    };
    if expected_authority
        .as_ref()
        .is_some_and(|a| team["rules"][rule] != a.as_str())
    {
        return Err(conflict("Team authority changed before dispatch."));
    }
    let task = checkpoint(&team, &task_id, &input.entry_id, rule)?;
    let point = &task["checkpoint"];
    let session = point["sessionId"]
        .as_str()
        .ok_or_else(|| conflict("Checkpoint has no Pi session"))?;
    let registry = app.engine.native_registry();
    let native = registry
        .get(session)
        .map_err(|_| conflict("Checkpoint session unavailable"))?;
    let dir = registry
        .directory(session)
        .map_err(|_| conflict("Invalid checkpoint session"))?;
    let project_id = fs::read_to_string(dir.join("project-id"))
        .map_err(|_| conflict("Missing Pi project binding"))?;
    let root = active_working_folder(&app, &project_id, "").await?;
    if root != native.cwd || root.to_str() != point["cwd"].as_str() {
        return Err(conflict("The checkpoint working directory changed."));
    }
    let head = project::revision(&root, "HEAD").await.map_err(conflict)?;
    let branch = project::current_branch(&root)
        .await
        .ok_or_else(|| conflict("Choose a named source branch."))?;
    if point["commit"] != head
        || task["branch"] != branch
        || !project::clean_checkout(&root).await.map_err(conflict)?
    {
        return Err(conflict(
            "The branch, commit or files differ from the settled checkpoint. Review the current work first.",
        ));
    }
    if input.ticket.trim().is_empty()
        || input.ticket.len() > 160
        || input.ticket.chars().any(char::is_control)
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a ticket or task name of up to 160 bytes.",
        ));
    }
    let passed = passing_verdict(&app, &project_id, &input.ticket, &head, &root).await?;
    let author_provider = point["model"]["provider"].as_str().unwrap_or("");
    let author_model = is_opencode_go(author_provider)
        .then(|| checkpoint_model(&registry.entries(session).ok()?, point))
        .flatten();
    let signoff = || {
        reviewer_receipts::list(&app, &project_id, &input.ticket, &head)
            .map(|rows| {
                reviewer_signoff(
                    &rows,
                    session,
                    author_provider,
                    author_model.as_deref(),
                    |reviewer, entry| {
                        let row = registry.entries(reviewer).ok()?.into_iter().find(|row| {
                            row["id"] == entry
                                && row["type"] == "message"
                                && row["message"]["role"] == "assistant"
                        })?;
                        Some((
                            row["message"]["provider"].as_str()?.to_owned(),
                            row["message"]["model"].as_str().map(str::to_owned),
                        ))
                    },
                )
            })
            .map_err(conflict)
    };
    match input.action {
        Action::Check { target, .. } => {
            if target == branch {
                return Err(conflict("Source and target branches must differ."));
            }
            let reviewer = signoff()?;
            let Json(check) = release_check(
                State(app),
                Path(project_id.clone()),
                headers,
                Json(ReleaseCheck { target }),
            )
            .await?;
            if check["head"] != head || check["branch"] != branch {
                return Err(conflict(
                    "The checkpoint branch changed during release checks.",
                ));
            }
            Ok(Json(
                json!({"projectId":project_id,"entryId":input.entry_id,"verdictPassed":passed,"reviewer":reviewer,"check":check}),
            ))
        }
        act => {
            if matches!(act, Action::Open { .. } | Action::Merge { .. })
                && task["visualEvidenceRequired"] == true
                && !team_visual::has_evidence(&app, &team_id, task)?
            {
                return Err(conflict(
                    "Attach a screenshot or video for this UI task before publishing.",
                ));
            }
            if !passed {
                return Err(conflict(
                    "Run the ticket verdict for this checkout and commit before publishing.",
                ));
            }
            if matches!(act, Action::Open { .. } | Action::Merge { .. }) && signoff()?.is_none() {
                return Err(conflict(
                    "Opening or merging a pull request requires an independent reviewer PASS from the other vendor for this commit.",
                ));
            }
            let (payload, title_body, merge) = match act {
                Action::Merge { branch, number } => (branch, None, Some(number)),
                Action::Push { branch } => (branch, None, None),
                Action::Open {
                    branch,
                    title,
                    body,
                } => (branch, Some((title, body)), None),
                Action::Check { .. } => unreachable!(),
            };
            if payload.branch != branch || payload.head != head || payload.target == branch {
                return Err(conflict(
                    "The submitted release check does not match the task checkpoint.",
                ));
            }
            let authorize = |app: &App| {
                let current = tiller_teams::Store::open(&app.runtime.join("teams"))
                    .and_then(|store| store.team(&pid, &team_id))
                    .map_err(|_| conflict("Team is no longer available"))?;
                if expected_authority
                    .as_ref()
                    .is_some_and(|a| current["rules"][rule] != a.as_str())
                {
                    return Err(conflict("Team authority changed during the remote checks."));
                }
                let latest = checkpoint(&current, &task_id, &input.entry_id, rule)?;
                if latest["checkpoint"] != *point || latest["branch"] != branch {
                    return Err(conflict("The task changed during the remote checks."));
                }
                Ok(())
            };
            if let Some(number) = merge {
                let _lock = app.release_push.lock().await;
                operations::gate(&app)?;
                let repo = project::github_origin(&root).await.map_err(conflict)?;
                if repo.slug() != payload.repository || signoff()?.is_none() {
                    return Err(conflict(
                        "Merging requires the checkpoint repository and a PASS from an independent reviewer on the other vendor for this commit.",
                    ));
                }
                let checks = app
                    .integrations
                    .pull_checks(&repo, number)
                    .await
                    .map_err(conflict)?;
                if !merge_target(&checks, &payload) {
                    return Err(conflict(
                        "Pull request branches, commits, draft status or checks changed. Refresh before merging.",
                    ));
                }
                if !passing_verdict(&app, &project_id, &input.ticket, &head, &root).await? {
                    return Err(conflict(
                        "The ticket verdict or configured checks changed before the merge.",
                    ));
                }
                if signoff()?.is_none() {
                    return Err(conflict("Reviewer evidence changed during the checks."));
                }
                authorize(&app)?;
                operations::gate(&app)?;
                let receipt = app
                    .integrations
                    .merge_pull(&repo, number, &head)
                    .await
                    .map_err(conflict)?;
                ledger::append(&app.runtime,&[json!({"entity":"team pull request","action":"merged","at":evidence_now(),"team":team_id,
                    "task":task_id,"entry":input.entry_id,"repository":repo.slug(),"result":receipt})]).map_err(|e|conflict(format!("GitHub confirmed the merge but the audit receipt could not be saved: {e}")))?;
                return Ok(Json(receipt));
            }
            if let Some((title, body)) = title_body {
                release_verdict::open_pull_checked(
                    app,
                    project_id,
                    headers,
                    release_verdict::DraftPull {
                        branch: payload,
                        ticket: input.ticket,
                        title,
                        body,
                    },
                    authorize,
                )
                .await
            } else {
                push_release_checked(app, project_id, headers, payload, authorize).await
            }
        }
    }
}

pub(super) async fn manager_action(
    app: &Arc<App>,
    project: &str,
    team: &str,
    manager: &str,
    entry: &str,
    request: &str,
    args: &Value,
) -> Result<Value, String> {
    let store =
        tiller_teams::Store::open(&app.runtime.join("teams")).map_err(|e| format!("{e:?}"))?;
    let error_text = |(_, Json(e)): (_, Json<Value>)| {
        e["error"]
            .as_str()
            .unwrap_or("Pull operation failed")
            .to_owned()
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        header::ORIGIN,
        app.ui_origin
            .parse()
            .map_err(|_| "Invalid local service origin")?,
    );
    let key = if let Some(existing) = args["id"].as_str() {
        existing.to_owned()
    } else {
        let input: Input = serde_json::from_value(args["input"].clone())
            .map_err(|_| "Invalid pull action input")?;
        let task = args["taskId"]
            .as_str()
            .ok_or("Choose the task checkpoint")?;
        if matches!(input.action, Action::Check { .. }) {
            return execute(
                app.clone(),
                project.into(),
                team.into(),
                task.into(),
                headers,
                input,
                None,
            )
            .await
            .map(|Json(value)| value)
            .map_err(error_text);
        }
        if args.to_string().len() > 80000 || tiller_channel::private(&args.to_string()) {
            return Err("Pull action contains protected or oversized content".into());
        }
        let approved_input = serde_json::to_value(input).map_err(|e| e.to_string())?;
        let key = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(task, &approved_input)).map_err(|e| e.to_string())?
            )
        );
        let prior = store.team(project, team).map_err(|e| format!("{e:?}"))?;
        if !prior["pullActions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|a| a["id"] == key)
        {
            store
                .record(
                    project,
                    team,
                    &format!("proposal-{:x}", Sha256::digest(request)),
                    tiller_teams::RuntimeEvent::PullProposal {
                        id: key.clone(),
                        session_id: manager.into(),
                        entry_id: entry.into(),
                        task_id: task.into(),
                        input: approved_input,
                        tried: args["tried"]
                            .as_str()
                            .ok_or("Describe the prior attempt")?
                            .into(),
                        recommendation: args["recommendation"]
                            .as_str()
                            .ok_or("Supply a recommendation")?
                            .into(),
                    },
                    evidence_now() as i64,
                )
                .map_err(|e| format!("{e:?}"))?;
        }
        key
    };
    let current = store.team(project, team).map_err(|e| format!("{e:?}"))?;
    let action = current["pullActions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == key)
        .ok_or("Unknown pull action")?;
    if action["status"] != "ready" {
        return Ok(action.clone());
    }
    let input: Input = serde_json::from_value(action["input"].clone())
        .map_err(|_| "Invalid saved pull request")?;
    store
        .record(
            project,
            team,
            &format!("dispatch-{key}"),
            tiller_teams::RuntimeEvent::PullClaim {
                id: key.clone(),
                session_id: manager.into(),
            },
            evidence_now() as i64,
        )
        .map_err(|e| format!("{e:?}"))?;
    let response = execute(
        app.clone(),
        project.into(),
        team.into(),
        action["taskId"].as_str().ok_or("Missing task")?.into(),
        headers,
        input,
        action["authority"].as_str().map(str::to_owned),
    )
    .await;
    let confirmed = response.is_ok();
    let result = match response {
        Ok(Json(v)) => v,
        Err(e) => json!({"error":error_text(e)}),
    };
    store
        .record(
            project,
            team,
            &format!("outcome-{key}"),
            tiller_teams::RuntimeEvent::PullResult {
                id: key.clone(),
                confirmed,
                result: result.clone(),
            },
            evidence_now() as i64,
        )
        .map_err(|e| format!("{e:?}"))?;
    Ok(
        json!({"id":key,"status":if confirmed{"confirmed"}else{"needs_reconciliation"},"result":result}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_review_must_be_on_a_known_other_vendor() {
        assert!(!opposite_vendor(("openai-codex", None), ("GPT", None)));
        assert!(!opposite_vendor(
            ("claude-code-cli", None),
            ("Claude", None)
        ));
        assert!(!opposite_vendor(("openai-codex", None), ("unknown", None)));
        assert!(opposite_vendor(
            ("openai-codex", None),
            ("claude-code-cli", None)
        ));
        assert!(opposite_vendor(
            ("claude-code-cli", None),
            ("openai-codex", None)
        ));
        assert!(opposite_vendor(
            ("opencode-go", Some("deepseek-v4.1-flash")),
            ("opencode-go", Some("glm-5.3"))
        ));
        assert!(!opposite_vendor(
            ("opencode-go", Some("deepseek-v4.1-flash")),
            ("opencode-go", Some("deepseek-v4.1-flash"))
        ));
        assert!(!opposite_vendor(
            ("opencode-go", None),
            ("opencode-go", Some("glm-5.3"))
        ));
        assert!(!opposite_vendor(
            ("opencode-go", Some("unknown")),
            ("opencode-go", Some("glm-5.3"))
        ));
        assert!(opposite_vendor(
            ("opencode_go", Some("deepseek/deepseek-v4.1-flash")),
            ("opencodego", Some("glm-5.3"))
        ));
        assert!(!opposite_vendor(
            ("opencode.go", Some("deepseek-v4.1-flash")),
            ("opencode-go", Some("glm-5.3"))
        ));
    }

    #[test]
    fn gateway_review_requires_the_actual_checkpoint_model_and_separate_receipt() {
        let entries = vec![
            json!({"id":"u","type":"message","parentId":null,"message":{"role":"user"}}),
            json!({"id":"a","type":"message","parentId":"u","message":{"role":"assistant","provider":"opencode-go","model":"deepseek-v4.1-flash"}}),
            json!({"id":"leaf","type":"custom","parentId":"a"}),
            json!({"id":"unrelated","type":"message","parentId":"u","message":{"role":"assistant","provider":"opencode-go","model":"glm-5.3"}}),
        ];
        let mut point =
            json!({"entryId":"leaf","model":{"provider":"opencode-go","id":"deepseek-v4.1-flash"}});
        let model = checkpoint_model(&entries, &point);
        assert_eq!(model.as_deref(), Some("deepseek-v4.1-flash"));
        let pass = json!({"at":1,"stage":"result","verdict":"PASS","session":"reviewer","entry":"review","head":"h"});
        let glm = |_: &str, _: &str| Some(("opencode-go".into(), Some("glm-5.3".into())));
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "worker",
                "opencode-go",
                model.as_deref(),
                glm
            )
            .is_some()
        );
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "reviewer",
                "opencode-go",
                model.as_deref(),
                glm
            )
            .is_none()
        );
        point["model"]["id"] = json!("glm-5.3");
        assert!(checkpoint_model(&entries, &point).is_none());
        assert!(reviewer_signoff(&[pass], "worker", "opencode-go", None, glm).is_none());
    }

    #[test]
    fn a_new_review_or_failure_invalidates_an_old_pass_and_authors_cannot_sign_off() {
        let pass = json!({"at":1,"stage":"result","verdict":"PASS","session":"reviewer","entry":"leaf","head":"h"});
        let claude = |_: &str, _: &str| Some(("claude-code-cli".to_owned(), None));
        let gpt = |_: &str, _: &str| Some(("openai-codex".to_owned(), None));
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "worker",
                "openai-codex",
                None,
                claude
            )
            .is_some()
        );
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "reviewer",
                "openai-codex",
                None,
                claude
            )
            .is_none()
        );
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "worker",
                "openai-codex",
                None,
                gpt
            )
            .is_none()
        );
        assert!(
            reviewer_signoff(
                std::slice::from_ref(&pass),
                "worker",
                "openai-codex",
                None,
                |_, _| None
            )
            .is_none()
        );
        for later in [
            json!({"at":2,"stage":"inventory"}),
            json!({"at":2,"stage":"result","verdict":"FAIL"}),
        ] {
            assert!(
                reviewer_signoff(
                    &[pass.clone(), later],
                    "worker",
                    "openai-codex",
                    None,
                    claude
                )
                .is_none()
            );
        }
    }

    #[test]
    fn merge_binds_both_branches_and_requires_all_reported_checks() {
        let expected = PushReleaseBranch {
            repository: "o/r".into(),
            branch: "source".into(),
            head: "a".into(),
            target: "main".into(),
            target_head: "b".into(),
        };
        let checks = json!({"state":"open","draft":false,"head":"a","head_repo":"o/r","head_branch":"source","base_repo":"o/r",
            "base_branch":"main","base_head":"b","total":1,"checks":[{"state":"success"}]});
        assert!(merge_target(&checks, &expected));
        for (key, value) in [
            ("head", json!("other")),
            ("draft", json!(true)),
            ("total", json!(2)),
            ("base_branch", json!("other")),
            ("checks", json!([{"state":"queued"}])),
        ] {
            let mut changed = checks.clone();
            changed[key] = value;
            assert!(!merge_target(&changed, &expected));
        }
    }
    #[test]
    fn a_team_pull_requires_a_current_reviewable_checkpoint_and_authority() {
        let mut team = json!({"state":"active","rules":{"pr":"ask"},"tasks":[{"id":"task","state":"ready_for_review","checkpoint":{"entryId":"entry","commit":"sha"}}]});
        assert!(checkpoint(&team, "task", "entry", "pr").is_ok());
        assert!(checkpoint(&team, "task", "obsolete", "pr").is_err());
        team["rules"]["pr"] = json!("never");
        assert!(checkpoint(&team, "task", "entry", "pr").is_err());
        team["rules"]["pr"] = json!("manager");
        team["state"] = json!("paused");
        assert!(checkpoint(&team, "task", "entry", "pr").is_err());
        team["state"] = json!("active");
        team["tasks"][0]["state"] = json!("queued");
        assert!(checkpoint(&team, "task", "entry", "pr").is_err());
    }
}

//! Operator pull-request actions anchored to the Pi task checkpoint shown on the board.
use super::*;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Check {
        target: String,
    },
    Push {
        branch: PushReleaseBranch,
    },
    Open {
        branch: PushReleaseBranch,
        title: String,
        body: String,
    },
}
#[derive(Deserialize)]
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
) -> Result<&'a Value, (StatusCode, Json<Value>)> {
    if team["state"] != "active" || !matches!(team["rules"]["pr"].as_str(), Some("manager" | "ask"))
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

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path((pid, team_id, task_id)): Path<(String, String, String)>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    teams::access(&app, &pid).await?;
    let team = tiller_teams::Store::open(&app.runtime.join("teams"))
        .and_then(|s| s.team(&pid, &team_id))
        .map_err(|e| match e {
            tiller_teams::Error::Missing(_) => error(StatusCode::NOT_FOUND, "Team not found"),
            _ => error(StatusCode::INTERNAL_SERVER_ERROR, "Could not read team"),
        })?;
    let task = checkpoint(&team, &task_id, &input.entry_id)?;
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
    let plan = verification_settings(&*app.data.lock().await, Some(&project_id), "Build");
    let passed = release_verdict::read(&app, &project_id, &input.ticket, &head)
        .map_err(conflict)?
        .is_some_and(|v| {
            v.passed
                && plan.as_ref().is_some_and(|p| {
                    release_verdict::matches(&v, &project_id, &root, &input.ticket, &head, p)
                })
        });
    match input.action {
        Action::Check { target } => {
            if target == branch {
                return Err(conflict("Source and target branches must differ."));
            }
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
                json!({"projectId":project_id,"entryId":input.entry_id,"verdictPassed":passed,"check":check}),
            ))
        }
        act => {
            if !passed {
                return Err(conflict(
                    "Run the ticket verdict for this checkout and commit before publishing.",
                ));
            }
            let (payload, title_body) = match act {
                Action::Push { branch } => (branch, None),
                Action::Open {
                    branch,
                    title,
                    body,
                } => (branch, Some((title, body))),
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
                let latest = checkpoint(&current, &task_id, &input.entry_id)?;
                if latest["checkpoint"] != *point || latest["branch"] != branch {
                    return Err(conflict("The task changed during the remote checks."));
                }
                Ok(())
            };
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_team_pull_requires_a_current_reviewable_checkpoint_and_authority() {
        let mut team = json!({"state":"active","rules":{"pr":"ask"},"tasks":[{"id":"task","state":"ready_for_review","checkpoint":{"entryId":"entry","commit":"sha"}}]});
        assert!(checkpoint(&team, "task", "entry").is_ok());
        assert!(checkpoint(&team, "task", "obsolete").is_err());
        team["rules"]["pr"] = json!("never");
        assert!(checkpoint(&team, "task", "entry").is_err());
        team["rules"]["pr"] = json!("manager");
        team["state"] = json!("paused");
        assert!(checkpoint(&team, "task", "entry").is_err());
        team["state"] = json!("active");
        team["tasks"][0]["state"] = json!("queued");
        assert!(checkpoint(&team, "task", "entry").is_err());
    }
}

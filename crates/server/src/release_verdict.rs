use super::{
    App, HeaderMap, Json, Path, PathBuf, Query, ResultJson, State, StatusCode, VerificationPlan,
    active_working_folder, error, evidence_now, origin, project, verification_settings,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, sync::Arc};

#[derive(Deserialize)]
pub(super) struct Ticket {
    ticket: String,
    source: Option<Source>,
}

#[derive(Serialize, Deserialize)]
struct Source {
    session: String,
    entry: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Attempt {
    passed: bool,
    finished_at_ms: u64,
    output: String,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Verdict {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
    pub ticket: String,
    pub head: String,
    pub passed: bool,
    project_id: String,
    root: PathBuf,
    pub plan: VerificationPlan,
    attempts: Vec<Attempt>,
    pub finished_at_ms: u64,
}

fn record_path(app: &App, id: &str, ticket: &str, head: &str) -> PathBuf {
    let key = json!([id, ticket, head]).to_string();
    app.runtime
        .join("release-verdicts")
        .join(format!("{:x}.json", Sha256::digest(key.as_bytes())))
}

fn ticket_name(value: &str) -> Result<&str, (StatusCode, Json<serde_json::Value>)> {
    let name = value.trim();
    if name.is_empty() || name.len() > 160 || name.chars().any(char::is_control) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a ticket or task name of up to 160 bytes.",
        ));
    }
    Ok(name)
}

pub(super) fn read(
    app: &App,
    id: &str,
    ticket: &str,
    head: &str,
) -> Result<Option<Verdict>, String> {
    match fs::read(record_path(app, id, ticket, head)) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| "The saved verdict could not be read.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Could not open the verdict file.".into()),
    }
}

pub(super) fn matches(
    verdict: &Verdict,
    id: &str,
    root: &std::path::Path,
    ticket: &str,
    head: &str,
    plan: &VerificationPlan,
) -> bool {
    verdict.project_id == id
        && verdict.root == root
        && verdict.ticket == ticket
        && verdict.head == head
        && &verdict.plan == plan
}

pub(super) async fn show(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(input): Query<Ticket>,
) -> ResultJson {
    let ticket = ticket_name(&input.ticket)?;
    let root = active_working_folder(&app, &id, "").await?;
    let head = project::revision(&root, "HEAD")
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    let data = app.data.lock().await;
    let plan = verification_settings(&data, Some(&id), "Build");
    let verdict = read(&app, &id, ticket, &head)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?
        .filter(|v| {
            plan.as_ref()
                .is_some_and(|p| matches(v, &id, &root, ticket, &head, p))
        });
    let reviews = super::reviewer_receipts::list(&app, &id, ticket, &head)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(Json(
        json!({"head":head,"verdict":verdict,"reviews":reviews}),
    ))
}

pub(super) async fn run(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Ticket>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::operations::gate(&app)?;
    let ticket = ticket_name(&input.ticket)?;
    let _lock = app.release_push.lock().await;
    let root = active_working_folder(&app, &id, "").await?;
    if let Some(source) = &input.source {
        let registry = app.engine.native_registry();
        let session = registry.get(&source.session).map_err(|_| {
            error(
                StatusCode::CONFLICT,
                "The verdict source session is unavailable.",
            )
        })?;
        if session.cwd != root
            || !registry
                .entries(&source.session)
                .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?
                .iter()
                .any(|e| e["type"] != "session" && e["id"] == source.entry)
        {
            return Err(error(
                StatusCode::CONFLICT,
                "The verdict source entry does not belong to the project session.",
            ));
        }
    }
    let head = project::revision(&root, "HEAD")
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    let plan = {
        let data = app.data.lock().await;
        verification_settings(&data, Some(&id), "Build")
            .filter(|plan| !plan.test.trim().is_empty())
            .ok_or_else(|| {
                error(
                    StatusCode::CONFLICT,
                    "Set the project verification command before running a verdict.",
                )
            })?
    };
    let path = record_path(&app, &id, ticket, &head);
    match fs::remove_file(&path) {
        Ok(()) => fs::File::open(path.parent().unwrap())
            .and_then(|dir| dir.sync_all())
            .map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not invalidate the previous verdict.",
                )
            })?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => {
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not replace the previous verdict.",
            ));
        }
    }
    let temp = tempfile::tempdir().map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not prepare the verdict directory.",
        )
    })?;
    let checkout = temp.path().join("commit");
    project::prepare(&root, &checkout, Some(&head))
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    let mut attempts = Vec::new();
    for _ in 0..2 {
        let (passed, output) = super::compute::verify(&app, Some(&id), &checkout, &plan)
            .await
            .unwrap_or_else(|e| (false, e.to_string()));
        attempts.push(Attempt {
            passed,
            output,
            finished_at_ms: evidence_now(),
        });
    }
    let verdict = Verdict {
        source: input.source,
        passed: attempts.iter().all(|a| a.passed),
        ticket: ticket.into(),
        project_id: id.clone(),
        root,
        head: head.clone(),
        plan,
        attempts,
        finished_at_ms: evidence_now(),
    };
    let write = || -> std::io::Result<()> {
        let folder = path.parent().unwrap();
        fs::create_dir_all(folder)?;
        let mut file = tempfile::NamedTempFile::new_in(folder)?;
        file.write_all(&serde_json::to_vec_pretty(&verdict)?)?;
        file.as_file().sync_all()?;
        file.persist(&path)?;
        fs::File::open(folder)?.sync_all()
    };
    write().map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not save the verdict.",
        )
    })?;
    Ok(Json(json!({"head":head,"verdict":verdict})))
}

#[derive(Deserialize)]
pub(super) struct DraftPull {
    #[serde(flatten)]
    pub(super) branch: super::PushReleaseBranch,
    pub(super) ticket: String,
    pub(super) title: String,
    pub(super) body: String,
}

pub(super) async fn open_pull(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<DraftPull>,
) -> ResultJson {
    open_pull_checked(app, id, headers, input, |_| Ok(())).await
}

pub(super) async fn open_pull_checked(
    app: Arc<App>,
    id: String,
    headers: HeaderMap,
    input: DraftPull,
    authorize: impl FnOnce(&App) -> Result<(), (StatusCode, Json<serde_json::Value>)>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::operations::gate(&app)?;
    let ticket = ticket_name(&input.ticket)?;
    if input.title.trim().is_empty()
        || input.title.len() > 256
        || input.title.chars().any(char::is_control)
        || input.body.len() > 64000
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a pull request title and a description under 64 KB.",
        ));
    }
    let _lock = app.release_push.lock().await;
    let branch = input.branch;
    let root = active_working_folder(&app, &id, "").await?;
    let conflict = |e| error(StatusCode::CONFLICT, e);
    let repo = project::github_origin(&root).await.map_err(conflict)?;
    if repo.slug() != branch.repository
        || branch.branch == branch.target
        || project::current_branch(&root).await.as_deref() != Some(&branch.branch)
        || project::revision(&root, "HEAD").await.map_err(conflict)? != branch.head
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Review the current source and target branches before opening the pull request.",
        ));
    }
    let verdict = read(&app, &id, ticket, &branch.head)
        .map_err(conflict)?
        .ok_or_else(|| {
            error(
                StatusCode::CONFLICT,
                "Run the ticket verdict for this commit first.",
            )
        })?;
    let verify_current = |data: &tiller_core::Workbench| {
        verdict.passed
            && verification_settings(data, Some(&id), "Build")
                .is_some_and(|p| matches(&verdict, &id, &root, ticket, &branch.head, &p))
    };
    if !verify_current(&*app.data.lock().await) {
        return Err(error(
            StatusCode::CONFLICT,
            "The current commit and project checks require a passing verdict.",
        ));
    }
    let (target, queued) = app
        .integrations
        .github_release_state(&repo, &branch.target)
        .await
        .map_err(conflict)?;
    if target != branch.target_head
        || queued > 5
        || project::commits_behind(&root, &branch.head, &target)
            .await
            .map_err(conflict)?
            != 0
    {
        return Err(error(
            StatusCode::CONFLICT,
            "The target, queue, or branch divergence changed. Refresh release checks.",
        ));
    }
    super::operations::gate(&app)?;
    authorize(&app)?;
    let url = app
        .integrations
        .open_draft_pull(
            &repo,
            &branch.branch,
            &branch.target,
            &input.title,
            &input.body,
            &branch.head,
        )
        .await
        .map_err(conflict)?;
    Ok(Json(json!({"url":url,"head":branch.head,"ticket":ticket})))
}

#[derive(Deserialize)]
pub(super) struct JiraAction {
    ticket: String,
    head: String,
    finished_at_ms: u64,
    transition: Option<tiller_integrations::JiraTransition>,
}

pub(super) async fn jira(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<JiraAction>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::operations::gate(&app)?;
    let _lock = app.release_push.lock().await;
    let ticket = ticket_name(&input.ticket)?;
    let root = active_working_folder(&app, &id, "").await?;
    let conflict = |e| error(StatusCode::CONFLICT, e);
    let head = project::revision(&root, "HEAD").await.map_err(conflict)?;
    let verdict = read(&app, &id, ticket, &head).map_err(conflict)?;
    let data = app.data.lock().await;
    let plan = verification_settings(&data, Some(&id), "Build");
    if head != input.head
        || !verdict.as_ref().zip(plan.as_ref()).is_some_and(|(v, p)| {
            v.passed
                && v.finished_at_ms == input.finished_at_ms
                && matches(v, &id, &root, ticket, &head, p)
        })
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Run a passing verdict for this Jira issue and the current commit first.",
        ));
    }
    drop(data);
    if let Some(choice) = input.transition {
        app.integrations
            .transition_jira(ticket, &choice)
            .await
            .map_err(conflict)?;
        Ok(Json(json!({"status":choice.status,"head":head})))
    } else {
        Ok(Json(
            json!({"transitions":app.integrations.jira_workflow(ticket).await.map_err(conflict)?}),
        ))
    }
}

pub(super) async fn pull_checks(
    State(app): State<Arc<App>>,
    Path((id, number)): Path<(String, u64)>,
) -> ResultJson {
    let root = active_working_folder(&app, &id, "").await?;
    let repo = project::github_origin(&root)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    app.integrations
        .pull_checks(&repo, number)
        .await
        .map(Json)
        .map_err(|e| error(StatusCode::CONFLICT, e))
}

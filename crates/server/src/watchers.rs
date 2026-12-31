//! Durable one-shot GitHub watches. Each wake carries the provider's time and the observation time.
use super::*;
use std::io::Write;
#[derive(Clone, Serialize, Deserialize)]
struct Watch {
    id: Uuid,
    chat: String,
    project: String,
    repository: String,
    kind: String,
    number: u64,
    #[serde(default)]
    target: String,
    start: u64,
    deadline: u64,
    interval: u64,
    next: u64,
    outcome: Option<String>,
    source_at: Option<String>,
    observed: Option<u64>,
    delivered: bool,
    problem: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    List,
    Start {
        kind: String,
        #[serde(default)]
        number: u64,
        #[serde(default)]
        target: String,
        timeout_minutes: u64,
        poll_seconds: u64,
    },
    Stop {
        id: Uuid,
    },
}
fn root(app: &App) -> PathBuf {
    app.runtime.join("watchers")
}
fn save(app: &App, w: &Watch) -> io::Result<()> {
    let dir = root(app);
    fs::create_dir_all(&dir)?;
    let mut f = tempfile::NamedTempFile::new_in(&dir)?;
    serde_json::to_writer(&mut f, w)?;
    f.flush()?;
    f.as_file().sync_all()?;
    f.persist(dir.join(format!("{}.json", w.id)))?;
    super::ledger::append(
        &app.runtime,
        &[
            json!({"at":evidence_now(),"entity":"watcher","id":w.id,"project":w.project,"chat":w.chat,"action":if w.delivered{"closed"}else if w.outcome.is_some(){"observed"}else if w.observed.is_some(){"polled"}else{"started"}}),
        ],
    )
}
fn load(app: &App) -> io::Result<Vec<Watch>> {
    let mut rows = vec![];
    let dir = match fs::read_dir(root(app)) {
        Ok(d) => d,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(rows),
        Err(e) => return Err(e),
    };
    for f in dir {
        let p = f?.path();
        if p.extension().is_some_and(|e| e == "json") {
            rows.push(serde_json::from_slice(&fs::read(p)?)?);
        }
    }
    Ok(rows)
}
pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(chat): Path<String>,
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
        .find(|c| c.id == chat && !c.archived)
        .and_then(|c| c.project_id.clone())
        .ok_or_else(|| error(StatusCode::CONFLICT, "Open a project chat."))?;
    let path = super::pi_runtime::project_root(&app, &project).await?;
    let problem = |e: io::Error| error(StatusCode::CONFLICT, e.to_string());
    let _guard = app.watch_update.lock().await;
    let mut all = load(&app).map_err(problem)?;
    match action {
        Action::Start {
            kind,
            number,
            target,
            timeout_minutes,
            poll_seconds,
        } => {
            super::operations::gate(&app)?;
            if !match kind.as_str() {
                "review" | "workflow" => number > 0,
                "s3" => bucket_key(&target).is_some(),
                "dev_version" => semver::Version::parse(&target).is_ok(),
                _ => false,
            } || !(1..=1440).contains(&timeout_minutes)
                || !(30..=900).contains(&poll_seconds)
                || all.iter().filter(|w| w.outcome.is_none()).count() >= 32
            {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Use a valid GitHub target, a 30–900 second interval and a timeout up to one day. At most 32 watches can run.",
                ));
            }
            let repository = if kind == "s3" {
                "Amazon S3".into()
            } else {
                project::github_origin(&path)
                    .await
                    .map_err(|e| error(StatusCode::CONFLICT, e))?
                    .slug()
            };
            let now = evidence_now();
            let w = Watch {
                id: Uuid::new_v4(),
                chat: chat.clone(),
                project,
                repository,
                target,
                kind,
                number,
                start: now,
                deadline: now + 60000 * timeout_minutes,
                interval: 1000 * poll_seconds,
                next: now,
                outcome: None,
                observed: None,
                source_at: None,
                delivered: false,
                problem: None,
            };
            save(&app, &w).map_err(problem)?;
            all.push(w);
        }
        Action::Stop { id } => {
            let w = all
                .iter_mut()
                .find(|w| w.id == id && w.chat == chat && !w.delivered)
                .ok_or_else(|| error(StatusCode::CONFLICT, "Watch is no longer active."))?;
            w.outcome = Some("Stopped".into());
            w.delivered = true;
            save(&app, w).map_err(problem)?;
        }
        Action::List => (),
    }
    Ok(Json(
        json!({"watches":all.iter().filter(|w|w.chat==chat).collect::<Vec<_>>()}),
    ))
}
pub(super) async fn stop(app: &App, chat: &str) -> io::Result<()> {
    let _guard = app.watch_update.lock().await;
    for mut w in load(app)?
        .into_iter()
        .filter(|w| w.chat == chat && !w.delivered)
    {
        w.outcome = Some("Stopped".into());
        w.delivered = true;
        save(app, &w)?;
    }
    Ok(())
}
pub(super) async fn tick(app: &Arc<App>) {
    if !app.private_connector_host || super::operations::held(app).is_some() {
        return;
    }
    let now = evidence_now();
    let Ok(all) = load(app) else { return };
    let mut pending = tokio::task::JoinSet::new();
    for watch in all
        .into_iter()
        .filter(|w| !w.delivered && (w.outcome.is_some() || w.next <= now || w.deadline <= now))
    {
        if pending.len() >= 4 {
            pending.join_next().await;
        }
        let app = Arc::clone(app);
        pending.spawn(async move {
            observe(&app, watch, now).await;
        });
    }
    while pending.join_next().await.is_some() {}
}

async fn observe(app: &Arc<App>, mut w: Watch, now: u64) {
    if w.outcome.is_none() {
        if now >= w.deadline {
            w.outcome = Some("Timed out (exit 124)".into());
        } else {
            let result = async {
                let root = super::pi_runtime::project_root(app, &w.project)
                    .await
                    .map_err(|_| "The project is unavailable.".to_owned())?;
                if w.kind == "s3" {
                    return bucket_status(app, &w.project, &root, &w.target).await;
                }
                let repo = project::github_origin(&root).await?;
                if repo.slug() != w.repository {
                    return Err("The project remote changed.".into());
                }
                if w.kind == "dev_version" {
                    return app.integrations.dev_package_version(&repo, &w.target).await;
                }
                let since = chrono::DateTime::from_timestamp_millis(w.start as i64)
                    .ok_or("Invalid watch time.")?
                    .format("%Y-%m-%dT%H:%M:%SZ")
                    .to_string();
                app.integrations
                    .github_watch(&repo, w.number, w.kind == "review", &since)
                    .await
            }
            .await;
            match result {
                Ok(Some((event, time))) => {
                    w.outcome = Some(event);
                    w.source_at = Some(time);
                    w.problem = None
                }
                Ok(None) => w.problem = None,
                Err(e) => w.problem = Some(e),
            }
        }
        w.observed = Some(evidence_now());
        w.next = evidence_now() + w.interval;
        let _guard = app.watch_update.lock().await;
        if !load(app).is_ok_and(|all| all.iter().any(|v| v.id == w.id && v.outcome.is_none())) {
            return;
        }
        if save(app, &w).is_err() {
            return;
        }
        if w.outcome.is_some() {
            super::operations::alert(app, "A project watch finished.");
        }
    }
    if let Some(outcome) = &w.outcome {
        // Serialize delivery against stop, including watches which finished while the chat was busy.
        let _guard = app.watch_update.lock().await;
        if !load(app).is_ok_and(|rows| {
            rows.into_iter()
                .any(|row| row.id == w.id && !row.delivered && row.outcome == w.outcome)
        }) {
            return;
        }
        let text = format!(
            "Project watch {} · {} {} · {}. Source time: {}. Observed at Unix ms {}.",
            w.id,
            w.repository,
            if w.target.is_empty() {
                format!("#{}", w.number)
            } else {
                w.target.clone()
            },
            outcome,
            w.source_at.as_deref().unwrap_or("unavailable"),
            w.observed.unwrap_or(now)
        );
        let input = Input {
            text,
            chat_model: "GPT".into(),
            run_model: "GPT".into(),
            auto: false,
            manual: false,
            mode: None,
            review_model: None,
            references: vec![],
            request_id: Some(format!("watch:{}", w.id)),
            resume_live_input: false,
            delivery: None,
            context_version: None,
            recovery_run_id: None,
        };
        if deliver_message(app.clone(), w.chat.clone(), input, true)
            .await
            .is_ok()
        {
            w.delivered = true;
            let _ = save(app, &w);
            drop(_guard);
            if app.engine.native_registry().get(&w.chat).is_ok() {
                super::native_sessions::wake_addressed(app, &w.chat).await;
            }
        }
    }
}

fn bucket_key(target: &str) -> Option<(&str, &str)> {
    let (bucket, key) = target.strip_prefix("s3://")?.split_once('/')?;
    (bucket.len() >= 3
        && bucket.len() <= 63
        && bucket
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b".-".contains(&b))
        && !key.is_empty()
        && !key.starts_with('-')
        && key.len() <= 1024
        && !key.chars().any(char::is_control)
        && !tiller_channel::private(target))
    .then_some((bucket, key))
}
async fn bucket_status(
    app: &App,
    project: &str,
    root: &FsPath,
    target: &str,
) -> Result<Option<(String, String)>, String> {
    let (bucket, key) = bucket_key(target).ok_or("Invalid S3 object address.")?;
    let bin = ["/usr/bin/aws", "/usr/local/bin/aws", "/snap/bin/aws-cli"]
        .into_iter()
        .find(|path| FsPath::new(path).is_file())
        .ok_or("AWS CLI is unavailable.")?;
    let mut cmd = compute::bucket_command(app, project, root, bin).map_err(|e| e.to_string())?;
    cmd.kill_on_drop(true).env("AWS_PAGER", "").args([
        "s3api",
        "head-object",
        "--bucket",
        bucket,
        "--key",
        key,
        "--query",
        "LastModified",
        "--output",
        "json",
    ]);
    let output = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "S3 metadata request timed out.")?
        .map_err(|_| "Could not open AWS CLI.")?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("(404)") || stderr.contains("(NoSuchKey)") {
            return Ok(None);
        }
        return Err("S3 metadata access failed. Check the AWS profile and permissions.".into());
    }
    let time: String = serde_json::from_slice(&output.stdout)
        .map_err(|_| "S3 did not return an object modification time.")?;
    Ok(Some(("Object present in S3".into(), time)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiller_providers::PiRuntime;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    async fn completed_watch_wakes_an_unattended_native_session() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let chat = new_chat(session.id.clone(), Some("p".into()));
        let project_record: Project = serde_json::from_value(
            json!({"id":"p","name":"fixture","root":project.path(),"check":""}),
        )
        .unwrap();
        store(
            &runtime.path().join("state.json"),
            &Workbench {
                chats: vec![chat],
                projects: vec![project_record],
                ..Workbench::default()
            },
        )
        .unwrap();
        let fake_pi = runtime.path().join("record-pi.sh");
        fs::write(
            &fake_pi,
            super::super::fake_model_and_wake_script("watch-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        let watch = Watch {
            id: Uuid::new_v4(),
            chat: session.id.clone(),
            project: "p".into(),
            repository: "fixture/repo".into(),
            kind: "review".into(),
            number: 1,
            target: String::new(),
            start: 1,
            deadline: 2,
            interval: 30_000,
            next: 1,
            outcome: Some("Fixture event".into()),
            source_at: None,
            observed: Some(2),
            delivered: false,
            problem: None,
        };
        let watch_id = watch.id;
        save(&runner.app, &watch).unwrap();
        observe(&runner.app, watch, 2).await;
        let mailbox = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!("watch:{watch_id}")),
        );
        assert!(
            mailbox.is_file(),
            "the result should reach the session mailbox"
        );
        let started = project.path().join("watch-started");
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the watch should wake an unattended session");
        assert_eq!(fs::read_to_string(started).unwrap(), "headless");
    }
}

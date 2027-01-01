use super::*;
use tiller_background_tasks::{CompletionEvent, LaunchRequest, TaskManager};

pub(super) struct Tasks {
    manager: TaskManager,
    events: SyncMutex<Option<mpsc::UnboundedReceiver<CompletionEvent>>>,
    pending: PathBuf,
}

impl Tasks {
    pub(super) fn open(runtime: &FsPath, supervisor: Option<PathBuf>) -> io::Result<Self> {
        let (sender, receiver) = mpsc::unbounded_channel();
        let pending = runtime.join("background-wakes");
        fs::create_dir_all(&pending)?;
        let permission = |request: &LaunchRequest| {
            if request.script.trim().is_empty()
                || request.script.len() > 8000
                || request.script.contains('\0')
            {
                return Err("Enter a project command up to 8000 bytes.".into());
            }
            if tiller_channel::private(&request.script) {
                return Err("Remove credentials from the command.".into());
            }
            if project::shell_trap(&request.script) {
                return Err(
                    "This command can terminate its own shell. Stop the task by ID instead.".into(),
                );
            }
            Ok(())
        };
        let manager = TaskManager::open(
            runtime.join("background-output"),
            Arc::new(permission),
            sender,
        )
        .map_err(io::Error::other)?
        .with_streaming_output_filter(
            tiller_channel::private,
            tiller_channel::private_safe_prefix,
            tiller_channel::private_may_continue,
            tiller_channel::private_key_boundaries,
        );
        #[cfg(target_os = "linux")]
        let manager = if let Some(path) = supervisor {
            manager.with_linux_supervisor(path, vec!["--internal-background-supervisor".into()])?
        } else {
            manager
        };
        #[cfg(not(target_os = "linux"))]
        let _ = supervisor;
        Ok(Self {
            manager,
            events: SyncMutex::new(Some(receiver)),
            pending,
        })
    }
}

pub(super) async fn launch(
    app: &Arc<App>,
    id: &str,
    command: Option<String>,
) -> Result<Value, String> {
    start_process(app, id, command, None).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FileWatch {
    pub path: String,
    pub timeout_seconds: u32,
    pub interval_seconds: u32,
}

pub(super) async fn watch(app: &Arc<App>, id: &str, w: FileWatch) -> Result<Value, String> {
    let path = FsPath::new(&w.path);
    if w.path.len() > 1024
        || w.path.is_empty()
        || w.path.chars().any(char::is_control)
        || path.components().any(|p| match p {
            std::path::Component::Normal(name) => {
                let n = name.to_string_lossy().to_lowercase();
                n.starts_with('.') || n.contains("secret") || n.contains("credential")
            }
            _ => true,
        })
        || !(1..=86400).contains(&w.timeout_seconds)
        || !(1..=300).contains(&w.interval_seconds)
    {
        return Err("Choose a visible project-relative file, a 1–300 second poll interval and a timeout of up to one day.".into());
    }
    let label = format!(
        "Watch {} (poll {} s, timeout {} s)",
        w.path, w.interval_seconds, w.timeout_seconds
    );
    start_process(app, id, Some(label), Some(w)).await
}

#[cfg(target_os = "linux")]
async fn start_process(
    app: &Arc<App>,
    id: &str,
    command: Option<String>,
    watch: Option<FileWatch>,
) -> Result<Value, String> {
    if let Some(reason) = super::operations::held(app) {
        return Err(reason);
    }
    if !app.private_connector_host {
        return Err("Background commands require the native desktop.".into());
    }
    let (root, script, configured) = {
        let data = app.data.lock().await;
        let project = data
            .chats
            .iter()
            .find(|c| c.id == id && !c.archived)
            .and_then(|c| {
                data.projects.iter().find(|p| {
                    Some(&p.id) == c.project_id.as_ref() && !p.archived && p.backup_folder.is_none()
                })
            })
            .ok_or("Open a local project in this chat.")?;
        (
            PathBuf::from(&project.root),
            command.clone().unwrap_or_else(|| project.check.clone()),
            command.is_none().then(|| {
                (
                    project.id.clone(),
                    VerificationPlan {
                        setup: project.verification_setup.clone(),
                        test: project.check.clone(),
                        runtimes: project.verification_runtimes.clone(),
                    },
                )
            }),
        )
    };
    if script.trim().is_empty() {
        return Err("Set a test command in project settings or enter a background command in the chat toolbar.".into());
    }
    if root.canonicalize().ok().as_ref() != Some(&root) {
        return Err("Locate the project folder before starting a task.".into());
    }
    let verification = configured
        .map(|(project_id, plan)| {
            if project::shell_trap(&plan.setup) {
                return Err("The setup command can terminate its own shell.".to_string());
            }
            compute::command_with_environment(app, Some(&project_id), &root, &plan, false)
                .map_err(|e| e.to_string())
        })
        .transpose()?;
    let request = LaunchRequest {
        chat_id: id.into(),
        project_dir: root,
        script,
    };
    let build_command = |r: &LaunchRequest| {
        if let Some(w) = watch {
            let mut observer = tokio::process::Command::new("/usr/bin/python3");
            observer
                .env_clear()
                .args(["-I", "-S", "-c", include_str!("../assets/watch_file.py")])
                .arg(&r.project_dir)
                .arg(w.path)
                .arg(w.interval_seconds.to_string())
                .arg(w.timeout_seconds.to_string());
            return (observer, true);
        }
        if let Some(command) = verification {
            return command;
        }
        let mut sandbox = super::command_isolation::linux_project_sandbox(
            &r.project_dir,
            app.engine.bundled_node(),
        );
        sandbox.env("TILLER_PRIVATE_ROOT", &app.runtime);
        sandbox.args(["/usr/bin/sh", "-c", &r.script]);
        (sandbox, true)
    };
    #[cfg(target_os = "linux")]
    let task = app
        .background
        .manager
        .launch_command_with(request, |r| {
            let (command, cleared) = build_command(r);
            tiller_background_tasks::TaskCommand::from_unix_command(command.as_std(), cleared)
        })
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    let task = app
        .background
        .manager
        .launch_with(request, |r| build_command(r).0)
        .await
        .map_err(|e| e.to_string())?;
    Ok(
        json!({"task_id":task.task_id,"chat_id":id,"status":"accepted","phase":"awaiting_first_output"}),
    )
}

#[cfg(not(target_os = "linux"))]
async fn start_process(
    app: &Arc<App>,
    id: &str,
    command: Option<String>,
    watch: Option<FileWatch>,
) -> Result<Value, String> {
    let Some(watch) = watch else {
        return Err("Background commands need a project-isolation backend for this platform; they cannot run yet.".into());
    };
    if let Some(reason) = super::operations::held(app) {
        return Err(reason);
    }
    if !app.private_connector_host {
        return Err("File watches require the native desktop.".into());
    }
    if !super::file_watch::valid_path(&watch.path) {
        return Err("Choose a visible project-relative file.".into());
    }
    let root = {
        let data = app.data.lock().await;
        let project = data
            .chats
            .iter()
            .find(|chat| chat.id == id && !chat.archived)
            .and_then(|chat| {
                data.projects.iter().find(|project| {
                    Some(&project.id) == chat.project_id.as_ref()
                        && !project.archived
                        && project.backup_folder.is_none()
                })
            })
            .ok_or("Open a local project in this chat.")?;
        PathBuf::from(&project.root)
    };
    if root.canonicalize().ok().as_ref() != Some(&root) {
        return Err("Locate the project folder before starting a watch.".into());
    }
    let executable = env::current_exe().map_err(|_| "The desktop file observer is unavailable.")?;
    let expected = if cfg!(windows) {
        "tiller.exe"
    } else {
        "tiller"
    };
    if !executable
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(expected))
    {
        return Err("The desktop file observer is unavailable.".into());
    }
    let mut observer = tiller_background_tasks::TaskCommand::new(executable);
    observer
        .arg("--internal-file-watch")
        .arg(&root)
        .arg(&watch.path)
        .arg(watch.interval_seconds.to_string())
        .arg(watch.timeout_seconds.to_string())
        .env_clear();
    #[cfg(windows)]
    if let Some(system_root) = env::var_os("SystemRoot") {
        observer.env("SystemRoot", system_root);
    }
    let request = LaunchRequest {
        chat_id: id.into(),
        project_dir: root,
        script: command.ok_or("The watch description is missing.")?,
    };
    listen(app);
    let task = app
        .background
        .manager
        .launch_command(request, observer)
        .await
        .map_err(|error| error.to_string())?;
    Ok(
        json!({"task_id":task.task_id,"chat_id":id,"status":"accepted","phase":"awaiting_first_output"}),
    )
}

pub(super) async fn list(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    if !app.data.lock().await.chats.iter().any(|chat| chat.id == id) {
        return Err(error(StatusCode::NOT_FOUND, "Chat not found."));
    }
    let tasks = app.background.manager.list(&id).await;
    Ok(Json(json!({"tasks":tasks})))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Start { command: String },
    Watch(FileWatch),
    Stop { task_id: Uuid },
    Output { task_id: Uuid },
}
pub(super) async fn action(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    listen(&app);
    match action {
        Action::Start { command } => launch(&app, &id, Some(command))
            .await
            .map(Json)
            .map_err(|e| error(StatusCode::BAD_REQUEST, e)),
        Action::Watch(w) => watch(&app, &id, w)
            .await
            .map(Json)
            .map_err(|e| error(StatusCode::BAD_REQUEST, e)),
        Action::Output { task_id } => inspect(&app, &id, Some(task_id))
            .await
            .map(Json)
            .map_err(|e| error(StatusCode::CONFLICT, e)),
        Action::Stop { task_id } => app
            .background
            .manager
            .stop(&id, task_id)
            .await
            .map(|()| Json(json!({"stopped":true})))
            .map_err(|e| error(StatusCode::CONFLICT, e.to_string())),
    }
}

fn persist_event(folder: &FsPath, event: &CompletionEvent) -> io::Result<()> {
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new_in(folder)?;
    serde_json::to_writer(&mut file, event)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(folder.join(format!("{}.json", event.task_id)))?;
    Ok(())
}

async fn wake(app: &Arc<App>, e: &CompletionEvent) -> bool {
    let outcome = if e.status.stopped {
        "stopped"
    } else if e.status.success {
        "passed"
    } else {
        match e.status.code {
            Some(124) => "exited with timeout status",
            _ => "failed",
        }
    };
    let exit = e
        .status
        .code
        .map(|n| format!("exit {n}"))
        .unwrap_or_else(|| format!("signal {:?}", e.status.signal));
    let text = format!(
        "Background task {} {outcome} ({exit}, {} ms).{}",
        e.task_id, e.elapsed_ms,
        e.warning.as_deref().map(|warning| format!(" {warning}")).unwrap_or_default()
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
        request_id: Some(format!("background:{}", e.task_id)),
        resume_live_input: false,
        delivery: None,
        context_version: None,
        recovery_run_id: None,
    };
    let delivered = deliver_message(app.clone(), e.chat_id.clone(), input, true)
        .await
        .is_ok();
    if delivered && app.engine.native_registry().get(&e.chat_id).is_ok() {
        // A background completion targets its owning session even when its UI tab is hidden.
        // The native lease, trust rules and global holds still govern whether it can start.
        super::native_sessions::wake_addressed(app, &e.chat_id).await;
    }
    delivered
}

pub(super) fn listen(app: &Arc<App>) {
    let Some(mut events) = app.background.events.lock().unwrap().take() else {
        return;
    };
    let weak = Arc::downgrade(app);
    let folder = app.background.pending.clone();
    tokio::spawn(async move {
        // Keep unjournaled events in memory and retry persistence before delivery.
        let mut pending: BTreeMap<Uuid, (CompletionEvent, bool)> = BTreeMap::new();
        if let Ok(files) = fs::read_dir(&folder) {
            for file in files
                .flatten()
                .filter(|f| f.path().extension().is_some_and(|x| x == "json"))
            {
                if let Ok(bytes) = fs::read(file.path())
                    && let Ok(e) = serde_json::from_slice::<CompletionEvent>(&bytes)
                {
                    pending.insert(e.task_id, (e, true));
                }
            }
        }
        let mut retry = tokio::time::interval(std::time::Duration::from_secs(1));
        loop {
            tokio::select! {
                event=events.recv()=>{let Some(event)=event else{break};let persisted=match persist_event(&folder,&event){Ok(())=>true,Err(e)=>{eprintln!("Background completion could not be journaled: {e}");false}};
                if let Some(app)=weak.upgrade(){
                    super::operations::alert(&app,"A background task finished.");
                    let _=super::ledger::append(&app.runtime,&[json!({"at":evidence_now(),"entity":"background task","id":event.task_id,"chat":event.chat_id,"action":"finished"})]);
                }pending.insert(event.task_id,(event,persisted));},
                _=retry.tick()=>{}
            }
            if pending.is_empty() {
                continue;
            }
            let Some(app) = weak.upgrade() else { break };
            let mut done = Vec::new();
            for (event, persisted) in pending.values_mut() {
                if !*persisted {
                    if persist_event(&folder, event).is_err() {
                        continue;
                    }
                    *persisted = true;
                }
                if wake(&app, event).await {
                    done.push(event.task_id);
                }
            }
            for id in done {
                pending.remove(&id);
                let _ = fs::remove_file(folder.join(format!("{id}.json")));
            }
        }
    });
}

pub(super) async fn stop_owned(app: &App, chat: &str) -> Vec<Value> {
    use tiller_background_tasks::TaskPhase;
    let jobs = app.background.manager.list(chat).await;
    let mut result = vec![];
    for t in jobs
        .into_iter()
        .filter(|t| matches!(t.phase, TaskPhase::Starting | TaskPhase::Running))
    {
        let stopped = app.background.manager.stop(chat, t.task_id).await;
        result.push(json!({"task":t.task_id,"stopped":stopped.is_ok(),"error":stopped.err().map(|e|e.to_string())}));
    }
    result
}

#[derive(Deserialize)]
pub(super) struct VerifyChange {
    revision: String,
}
#[cfg(target_os = "linux")]
pub(super) async fn verify_change(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(input): Json<VerifyChange>,
) -> ResultJson {
    origin(&app, &h)?;
    super::operations::gate(&app)?;
    let (run, _, root) = delivery_target(&app, &id)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    let problem = |e: String| error(StatusCode::CONFLICT, e);
    let handoff = inspect_handoff(&app.runtime, &run, Some(root.clone()), true).await;
    if handoff.manifest_version.as_ref() != Some(&input.revision) || handoff.output_count == 0 {
        return Err(problem(
            "The output manifest changed. Refresh this run before verifying.".into(),
        ));
    }
    let expected = project::proposal_files(&root, &run.patch)
        .await
        .map_err(problem)?;
    if expected.len() != handoff.output_count {
        return Err(problem(
            "The applied project changes could not be matched to this run.".into(),
        ));
    }
    for (path, patch) in &expected {
        if !project::verify_applied(&root, patch).await {
            return Err(problem(format!(
                "Apply or restore {path} before verifying this revision."
            )));
        }
    }
    let plan = run
        .verification_plan
        .clone()
        .or_else(|| {
            run.test_command.clone().map(|test| VerificationPlan {
                test,
                setup: String::new(),
                runtimes: BTreeMap::new(),
            })
        })
        .ok_or_else(|| problem("This run has no recorded verification command.".into()))?;
    if plan.test.trim().is_empty()
        || project::shell_trap(&plan.test)
        || project::shell_trap(&plan.setup)
        || tiller_channel::private(&plan.setup)
    {
        return Err(problem(
            "This run has no supported verification plan.".into(),
        ));
    }
    listen(&app);
    let request = LaunchRequest {
        chat_id: run.chat_id.clone(),
        project_dir: root,
        script: plan.test.clone(),
    };
    let (command, cleared) = super::compute::command_with_environment(
        &app,
        run.project_id.as_deref(),
        &request.project_dir,
        &plan,
        false,
    )
    .map_err(|e| problem(e.to_string()))?;
    #[cfg(target_os = "linux")]
    let task = app
        .background
        .manager
        .launch_command(
            request,
            tiller_background_tasks::TaskCommand::from_unix_command(command.as_std(), cleared),
        )
        .await
        .map_err(|e| problem(e.to_string()))?;
    #[cfg(not(target_os = "linux"))]
    let task = app
        .background
        .manager
        .launch_with(request, |_| {
            let _ = cleared;
            command
        })
        .await
        .map_err(|e| problem(e.to_string()))?;
    let dir = app.runtime.join("run-checks").join(&run.id);
    let receipt = json!({"run":run.id,"revision":input.revision,"task":task.task_id,"chat":run.chat_id,"started":evidence_now()});
    if let Err(e) = super::continuity::atomic(
        &dir.join(format!("{}.json", task.task_id)),
        &serde_json::to_vec(&receipt).expect("receipt serializes"),
    ) {
        let _ = app
            .background
            .manager
            .stop(&run.chat_id, task.task_id)
            .await;
        return Err(problem(e.to_string()));
    }
    Ok(Json(receipt))
}

#[cfg(not(target_os = "linux"))]
pub(super) async fn verify_change(
    State(app): State<Arc<App>>,
    Path(_id): Path<String>,
    headers: HeaderMap,
    Json(_input): Json<VerifyChange>,
) -> ResultJson {
    origin(&app, &headers)?;
    Err(error(
        StatusCode::CONFLICT,
        "Verification needs a project-isolation backend for this platform; it cannot run yet.",
    ))
}
pub(super) async fn verification_tasks(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> ResultJson {
    let d = app.data.lock().await;
    let run = d
        .runs
        .iter()
        .find(|r| r.id == id)
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Run unavailable."))?;
    let chat = run.chat_id.clone();
    drop(d);
    let dir = app.runtime.join("run-checks").join(id);
    let tasks = app.background.manager.list(&chat).await;
    let mut rows = vec![];
    for task in tasks {
        let file = dir.join(format!("{}.json", task.task_id));
        if let Ok(bytes) = fs::read(file)
            && let Ok(receipt) = serde_json::from_slice::<Value>(&bytes)
        {
            rows.push(json!({"receipt":receipt,"task":task}));
        }
    }
    Ok(Json(json!({"rows":rows})))
}

pub(super) async fn cancel(app: &App, chat: &str, id: Uuid) -> Result<Value, String> {
    app.background
        .manager
        .stop(chat, id)
        .await
        .map(|()| json!({"stopped":id}))
        .map_err(|e| e.to_string())
}
pub(super) async fn inspect(app: &App, chat: &str, id: Option<Uuid>) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let tasks = app.background.manager.list(chat).await;
    let Some(id) = id else {
        return Ok(
            json!({"tasks":tasks.iter().map(|t|json!({"id":t.task_id,"phase":t.phase,"status":t.status,"warning":t.warning,"elapsed_ms":t.elapsed_ms})).collect::<Vec<_>>()}),
        );
    };
    let task = tasks
        .iter()
        .find(|t| t.task_id == id)
        .ok_or("Task not found in this chat.")?;
    let read = || -> io::Result<Value> {
        let mut file = tiller_native_sessions::open_single_link_read(&task.output_file)?;
        let meta = file.metadata()?;
        let start = meta.len().saturating_sub(16384);
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(16384).read_to_end(&mut bytes)?;
        Ok(json!({"text":String::from_utf8_lossy(&bytes),"truncated":start>0}))
    };
    let mut result = read().map_err(|_| "Task output unavailable.")?;
    result["phase"] = json!(task.phase);
    result["status"] = json!(task.status);
    result["warning"] = json!(task.warning);
    Ok(result)
}

#[cfg(test)]
mod delivery_tests {
    use super::*;
    use tiller_core::{Workbench, store};
    use tiller_providers::PiRuntime;
    use tokio::time::{Duration, timeout};

    #[tokio::test]
    #[cfg(unix)]
    async fn configured_filter_streams_safe_output_before_newline() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let tasks = Tasks::open(runtime.path(), None).unwrap();
        let mut task = tasks.manager.launch_with(
            LaunchRequest {
                chat_id: "chat".into(), project_dir: project.path().into(),
                script: "printf 'Working...'; sleep 3".into(),
            },
            |_| {
                let mut command = tokio::process::Command::new("/bin/sh");
                command.args(["-c", "printf 'Working...'; sleep 3"]);
                command
            },
        ).await.unwrap();
        let chunk = timeout(Duration::from_secs(2), task.output.recv()).await.unwrap().unwrap();
        assert_eq!(chunk.bytes, b"Working...");
        tasks.manager.stop("chat", task.task_id).await.unwrap();
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn incomplete_output_warning_reaches_the_owning_chat() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let chat = super::super::new_chat(session.id.clone(), None);
        store(
            &runtime.path().join("state.json"),
            &Workbench { chats: vec![chat], ..Workbench::default() },
        ).unwrap();
        let pi = PiRuntime {
            node: "/missing/node".into(), cli: "/missing/pi".into(),
            sdk: "/missing/sdk".into(), claude_bridge: "/missing/bridge".into(),
        };
        let runner = super::super::Runner::open_with_pi(
            runtime.path(), "tiller://app".into(), Some(pi),
        ).unwrap();
        let task_id = Uuid::new_v4();
        let event = CompletionEvent {
            chat_id: session.id.clone(), task_id,
            status: tiller_background_tasks::TaskExitStatus {
                success: true, code: Some(0), signal: None, stopped: false,
            },
            elapsed_ms: 12, output_file: runtime.path().join("output.log"),
            warning: Some("The output file may be incomplete.".into()),
        };
        assert!(wake(&runner.app, &event).await);
        let path = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!("background:{task_id}")),
        );
        let message: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(message["text"].as_str().unwrap().contains("The output file may be incomplete."));
        assert_eq!(message["target"], session.id);
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn completed_task_starts_an_unattended_native_session() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let chat = super::super::new_chat(session.id.clone(), Some("p".into()));
        let project_record: tiller_core::Project = serde_json::from_value(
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
        // The stand-in records process launch; it does not contact a model provider.
        let fake_pi = runtime.path().join("record-pi.sh");
        fs::write(
            &fake_pi,
            super::super::fake_model_and_wake_script("headless-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner =
            super::super::Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi))
                .unwrap();
        let app = &runner.app;
        assert_eq!(
            app.engine
                .resolve_subscription_model("GPT", None, None)
                .await
                .unwrap(),
            "fixture-gpt"
        );
        listen(app);
        let task = app
            .background
            .manager
            .launch_with(
                LaunchRequest {
                    chat_id: session.id.clone(),
                    project_dir: project.path().to_path_buf(),
                    script: "printf completed".into(),
                },
                |_| {
                    let mut command = tokio::process::Command::new("/bin/sh");
                    command.args(["-c", "printf completed"]);
                    command
                },
            )
            .await
            .unwrap();
        let mailbox = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!("background:{}", task.task_id)),
        );
        timeout(Duration::from_secs(5), async {
            while !mailbox.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let started = project.path().join("headless-started");
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("completion should wake the session even when no UI tab is visible");
        assert_eq!(fs::read_to_string(&started).unwrap(), "headless");
        fs::remove_file(&started).unwrap();
        *app.operations.lock().unwrap() = serde_json::from_value(
            json!({"halted":true,"until":null,"quiet":null,"reason":"test hold"}),
        )
        .unwrap();
        // A task can finish after a hold starts; its result is queued, but no writer starts.
        let second = app
            .background
            .manager
            .launch_with(
                LaunchRequest {
                    chat_id: session.id.clone(),
                    project_dir: project.path().to_path_buf(),
                    script: "printf completed".into(),
                },
                |_| {
                    let mut command = tokio::process::Command::new("/bin/sh");
                    command.args(["-c", "printf completed"]);
                    command
                },
            )
            .await
            .unwrap();
        let held_mail = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!(
                "background:{}",
                second.task_id
            )),
        );
        timeout(Duration::from_secs(5), async {
            while !held_mail.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(250)).await;
        assert!(
            !started.exists(),
            "a global hold must prevent the headless writer from starting"
        );
        *app.operations.lock().unwrap() =
            serde_json::from_value(json!({"halted":false,"until":null,"quiet":null,"reason":""}))
                .unwrap();
        super::super::native_sessions::resume_mail(app).await;
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("queued completions should wake when the hold is lifted");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn completion_is_not_delivered_until_it_is_journaled_and_retries_after_storage_recovers()
    {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let chat = super::super::new_chat(session.id.clone(), None);
        store(
            &runtime.path().join("state.json"),
            &Workbench {
                chats: vec![chat],
                ..Workbench::default()
            },
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/missing/node".into(),
            cli: "/missing/pi".into(),
            sdk: "/missing/sdk".into(),
            claude_bridge: "/missing/bridge".into(),
        };
        let runner =
            super::super::Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi))
                .unwrap();
        let app = &runner.app;
        let pending = &app.background.pending;
        fs::remove_dir(pending).unwrap();
        fs::write(pending, b"temporarily unavailable").unwrap();
        listen(app);
        let task = app
            .background
            .manager
            .launch_with(
                LaunchRequest {
                    chat_id: session.id.clone(),
                    project_dir: project.path().to_path_buf(),
                    script: "printf completed".into(),
                },
                |_| {
                    let mut command = tokio::process::Command::new("/bin/sh");
                    command.args(["-c", "printf completed"]);
                    command
                },
            )
            .await
            .unwrap();
        let mailbox = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope(format!("background:{}", task.task_id)),
        );
        timeout(Duration::from_secs(5), async {
            loop {
                if app
                    .background
                    .manager
                    .list(&session.id)
                    .await
                    .iter()
                    .any(|task| {
                        !matches!(
                            task.phase,
                            tiller_background_tasks::TaskPhase::Starting
                                | tiller_background_tasks::TaskPhase::Running
                        )
                    })
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        tokio::time::sleep(Duration::from_millis(1250)).await;
        assert!(
            !mailbox.exists(),
            "a completion must not be acknowledged before its journal is durable"
        );
        fs::remove_file(pending).unwrap();
        fs::create_dir(pending).unwrap();
        timeout(Duration::from_secs(5), async {
            while !mailbox.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let delivery: Value = serde_json::from_slice(&fs::read(&mailbox).unwrap()).unwrap();
        assert_eq!(delivery["target"], session.id);
        assert!(delivery["text"].as_str().unwrap().contains("passed"));
    }
}

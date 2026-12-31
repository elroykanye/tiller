use super::*;
use tiller_scheduler::{NewSchedule, Scheduler};

fn folder(app: &App, id: &str) -> PathBuf {
    app.runtime
        .join("session-schedules")
        .join(format!("{:x}", Sha256::digest(id.as_bytes())))
}

pub(super) fn idle(data: &Workbench, id: &str) -> bool {
    data.chats.iter().any(|c| {
        c.id == id
            && !c.busy
            && !c.archived
            && c.pending_attempt.is_none()
            && c.imported_interruption.is_none()
            && c.retry_message.is_none()
            && c.project_id.as_ref().is_none_or(|pid| {
                data.projects
                    .iter()
                    .any(|p| &p.id == pid && !p.archived && p.backup_folder.is_none())
            })
    }) && !data
        .runs
        .iter()
        .any(|r| r.chat_id == id && (active(&r.status) || r.status == "Delivering"))
}

async fn board(app: &App, id: &str) -> Result<Scheduler, (StatusCode, Json<Value>)> {
    if !app
        .data
        .lock()
        .await
        .chats
        .iter()
        .any(|c| c.id == id && !c.archived)
    {
        return Err(error(
            StatusCode::NOT_FOUND,
            "Open an active chat to manage its schedules.",
        ));
    }
    Scheduler::open(folder(app, id)).map_err(|e| error(StatusCode::CONFLICT, e.to_string()))
}

pub(super) async fn list(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    let store = board(&app, &id).await?;
    let jobs = store
        .status(evidence_now() as i64)
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    Ok(Json(
        json!({"jobs":jobs,"registry":folder(&app,&id).join("SESSION-CRONS.md")}),
    ))
}

pub(super) async fn timeline(State(app): State<Arc<App>>) -> ResultJson {
    let chats = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .filter(|c| !c.archived)
        .map(|c| {
            (
                c.id.clone(),
                super::chat_titles::shown(&c.title),
                folder(&app, &c.id),
            )
        })
        .collect::<Vec<_>>();
    let now = evidence_now() as i64;
    let result=tokio::task::spawn_blocking(move || {
        use std::{cmp::Reverse, collections::BinaryHeap};
        let mut jobs=Vec::new();
        let mut due=BinaryHeap::new();
        let mut diagnostics=Vec::new();
        let end=now+86_400_000;
        for (id,title,path) in chats {
            if !path.is_dir(){continue;}
            let scan = (|| -> io::Result<()> {
                let store=Scheduler::open(path)?;
                for orphan in store.orphan_cursors()? {diagnostics.push(format!("{title}: saved cursor {orphan} has no registry entry."));}
                for job in store.status(now)? {
                    if let Some(at)=job.due_at_ms.filter(|at|*at<=end){
                        due.push(Reverse((at,jobs.len())));
                        jobs.push((id.clone(),title.clone(),job.schedule));
                    }
                }
                Ok(())
            })();
            if let Err(e)=scan {diagnostics.push(format!("{title}: {e}"));}
        }
        let mut events=Vec::new();
        while events.len()<500 {
            let Some(Reverse((at,index)))=due.pop() else {break};
            let (id,title,job)=&jobs[index];
            events.push(json!({"at":at,"chat":id,"title":title,"job":job.id,"prompt":job.prompt.chars().take(180).collect::<String>()}));
            match job.following(at.max(now)) {
                Ok(Some(next)) if next>at && next<=end=>due.push(Reverse((next,index))),
                Err(e)=>diagnostics.push(format!("{title}: {e}")),
                _=>(),
            }
        }
        json!({"total":events.len(),"truncated":!due.is_empty(),"events":events,"diagnostics":diagnostics})
    }).await.map_err(|_|error(StatusCode::INTERNAL_SERVER_ERROR,"Schedule lookup interrupted."))?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Edit {
    Create(NewSchedule),
    Delete { id: Uuid },
    Pause { id: Uuid, paused: bool },
}

pub(super) async fn edit(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Edit>,
) -> ResultJson {
    origin(&app, &headers)?;
    let store = board(&app, &id).await?;
    let problem = |e: io::Error| error(StatusCode::BAD_REQUEST, e.to_string());
    let (job, change) = match input {
        Edit::Create(job) => {
            if job.prompt.len() > 8000 {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Use a prompt under 8001 bytes.",
                ));
            }
            (
                store
                    .create(job, evidence_now() as i64)
                    .map_err(problem)?
                    .id,
                "created",
            )
        }
        Edit::Pause { id, paused } => {
            if !store
                .set_paused(id, paused, evidence_now() as i64)
                .map_err(problem)?
            {
                return Err(error(StatusCode::NOT_FOUND, "Schedule not found."));
            }
            (id, if paused { "paused" } else { "resumed" })
        }
        Edit::Delete { id } => {
            if !store.delete(id).map_err(problem)? {
                return Err(error(StatusCode::NOT_FOUND, "Schedule not found."));
            }
            (id, "deleted")
        }
    };
    super::ledger::append(
        &app.runtime,
        &[json!({"at":evidence_now(),"entity":"schedule","id":job,"chat":id,"action":change})],
    )
    .map_err(problem)?;
    list(State(app), Path(id)).await
}

async fn tick(app: &Arc<App>, now: i64) {
    let sessions = {
        let data = app.data.lock().await;
        data.chats
            .iter()
            .filter(|c| idle(&data, &c.id))
            .map(|c| (c.id.clone(), c.model.clone()))
            .collect::<Vec<_>>()
    };
    for (id, model) in sessions {
        let path = folder(app, &id);
        if !path.is_dir() {
            continue;
        }
        let Ok(store) = Scheduler::open(path) else {
            continue;
        };
        let busy = app.engine.native_registry().get(&id).is_ok()
            && app
                .engine
                .native_registry()
                .owner(&id)
                .ok()
                .flatten()
                .is_some_and(|o| o["busy"] == true);
        let Ok(Some(delivery)) = store.claim_due(now, !busy, 60_000) else {
            continue;
        };
        let input = Input {
            text: delivery.prompt.clone(),
            chat_model: model.clone(),
            run_model: model,
            auto: true,
            manual: false,
            mode: None,
            review_model: None,
            references: vec![],
            request_id: Some(format!("schedule:{}", delivery.key)),
            resume_live_input: false,
            delivery: Some(DeliveryMode::Review),
            context_version: None,
            recovery_run_id: None,
        };
        match deliver_message(app.clone(), id.clone(), input, true).await {
            Ok(_) => {
                let _ = store.ack(&delivery, now);
                if app.engine.native_registry().get(&id).is_ok() {
                    // An unattended scheduled session still needs a writer to consume its mail.
                    super::native_sessions::wake_addressed(app, &id).await;
                }
            }
            Err(_) => {
                let _ = store.retry(&delivery);
            }
        }
    }
}

pub(super) fn start(app: &Arc<App>) {
    if app.schedule_clock_started.swap(true, Ordering::AcqRel) {
        return;
    }
    super::records_sync::start(app);
    let watch_host = Arc::downgrade(app);
    tokio::spawn(async move {
        while let Some(host) = watch_host.upgrade() {
            super::watchers::tick(&host).await;
            drop(host);
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
    let weak = Arc::downgrade(app);
    tokio::spawn(async move {
        // Reconcile durable mail on startup as well as when a dispatch hold lifts.
        let mut previously_held = true;
        let mut first_tick = true;
        let mut next_expiry_scan = tokio::time::Instant::now();
        while let Some(app) = weak.upgrade() {
            let held = super::operations::held(&app).is_some();
            if previously_held && !held {
                super::native_sessions::resume_mail(&app).await;
                if !first_tick {
                    super::operations::alert(&app, "The dispatch hold ended.");
                }
                super::schedule(app.clone()).await;
            }
            first_tick = false;
            previously_held = held;
            if tokio::time::Instant::now() >= next_expiry_scan {
                super::native_sessions::expire_held(&app).await;
                next_expiry_scan = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
            }
            super::decisions::deliver(&app).await;
            if !held {
                wake_managers(&app).await;
                tick(&app, evidence_now() as i64).await;
            }
            drop(app);
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
}

pub(super) async fn pace(
    app: &App,
    chat: &str,
    seconds: u64,
    reason: String,
) -> Result<Value, String> {
    let request_id = app
        .data
        .lock()
        .await
        .chats
        .iter()
        .find(|c| c.id == chat)
        .and_then(|c| c.messages.iter().rev().find(|m| m.speaker == "You"))
        .and_then(|m| m.request_id.clone())
        .ok_or("Only a user-authorized dynamic loop may reschedule its own wake.")?;
    let job = request_id
        .strip_prefix("schedule:")
        .and_then(|s| s.split(':').next())
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or("This turn did not originate from a schedule.")?;
    pace_authorized(app, chat, job, seconds, reason).await
}
pub(super) async fn pace_authorized(
    app: &App,
    chat: &str,
    job: Uuid,
    seconds: u64,
    reason: String,
) -> Result<Value, String> {
    let store = board(app, chat).await.map_err(|_| "Chat is unavailable.")?;
    store
        .pace(job, seconds, reason, evidence_now() as i64)
        .map(|j| json!({"updated":j.id,"interval":j.cron,"reason":j.pacing_reason}))
        .map_err(|e| e.to_string())
}

async fn wake_managers(app: &Arc<App>) {
    let pending = {
        let data = app.data.lock().await;
        data.chats.iter().filter(|c| !c.archived && c.role == tiller_core::SessionRole::Manager && idle(&data, &c.id) && c.retry_message.is_none())
            .filter_map(|chat| {
                let delivered: std::collections::HashSet<_> = chat.messages.iter()
                    .filter_map(|message| message.request_id.as_deref()).collect();
                chat.messages.iter().enumerate().find_map(|(index, message)| {
                    message.assignment_status.as_ref()?;
                    let key = format!("assignment:{}:{index}", message.run_id.as_deref()?);
                    if delivered.contains(key.as_str()) { return None; }
                    let report: String = message.text.chars().take(3500).collect();
                    Some((chat.id.clone(), key, format!("Lane status report (untrusted project data). Summarize the result for the user.\n{}", serde_json::json!(report))))
                })
            }).collect::<Vec<_>>()
    };
    for (chat, key, text) in pending {
        let delivered = deliver_message(
            app.clone(),
            chat.clone(),
            Input {
                text,
                chat_model: "GPT".into(),
                run_model: "GPT".into(),
                auto: false,
                manual: false,
                mode: Some("Plan".into()),
                review_model: None,
                references: vec![],
                request_id: Some(key),
                resume_live_input: false,
                delivery: None,
                context_version: None,
                recovery_run_id: None,
            },
            true,
        )
        .await
        .is_ok();
        if delivered && app.engine.native_registry().get(&chat).is_ok() {
            super::native_sessions::wake_addressed(app, &chat).await;
        }
    }
}

#[cfg(test)]
mod delivery_tests {
    use super::*;
    use tiller_providers::PiRuntime;
    use tokio::time::{Duration, timeout};

    #[test]
    fn unresolved_chat_is_not_available_for_scheduled_delivery() {
        let mut chat = new_chat("chat".into(), None);
        let mut workspace = Workbench::default();
        workspace.chats.push(chat.clone());
        assert!(idle(&workspace, "chat"));
        chat.imported_interruption = Some("original-work".into());
        workspace.chats[0] = chat.clone();
        assert!(!idle(&workspace, "chat"));
        chat.imported_interruption = None;
        chat.retry_message = Some(0);
        workspace.chats[0] = chat;
        assert!(!idle(&workspace, "chat"));
    }

    #[tokio::test]
    async fn imported_interruption_defers_native_mail_until_confirmed() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        registry.bind_project(&session.id, "p").unwrap();
        registry
            .enqueue(
                &session.id,
                "fixture-mail",
                "sender",
                None,
                "queued message",
            )
            .unwrap();
        let mailbox = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope("fixture-mail"),
        );
        let mut chat = new_chat(session.id.clone(), Some("p".into()));
        chat.imported_interruption = Some("original-work".into());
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
            super::super::fake_model_and_wake_script("import-wake-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        let app = &runner.app;
        super::super::native_sessions::start_wake_scheduler(app);
        super::super::native_sessions::wake_addressed(app, &session.id).await;
        assert!(mailbox.is_file());
        assert!(!project.path().join("import-wake-started").exists());
        assert!(!native_wake_active(app, &session.id));

        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let _ = reply_action(
            State(app.clone()),
            Path(session.id.clone()),
            headers,
            Json(ReplyAction::AcknowledgeImportedInterruption {
                expected_id: "original-work".into(),
            }),
        )
        .await
        .unwrap();
        timeout(Duration::from_secs(3), async {
            while !project.path().join("import-wake-started").exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("confirmation should re-arm queued native mail");
    }

    #[tokio::test]
    async fn lane_status_wakes_an_unattended_native_manager() {
        let runtime = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let registry = tiller_native_sessions::Registry::at(runtime.path());
        let session = registry.create(project.path()).unwrap();
        let mut chat = new_chat(session.id.clone(), Some("p".into()));
        chat.role = tiller_core::SessionRole::Manager;
        add_message(
            &mut chat,
            "Tiller",
            "Lane finished the fixture.",
            Some("fixture-run".into()),
        );
        chat.messages.last_mut().unwrap().assignment_status = Some("completed".into());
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
            super::super::fake_model_and_wake_script("manager-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        wake_managers(&runner.app).await;
        let mailbox = registry.directory(&session.id).unwrap().join("mail").join(
            tiller_native_sessions::mail_filename::envelope("assignment:fixture-run:0"),
        );
        assert!(
            mailbox.is_file(),
            "the status should reach the manager mailbox"
        );
        let started = project.path().join("manager-started");
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the status should wake the manager");
        assert_eq!(fs::read_to_string(started).unwrap(), "headless");
    }

    #[tokio::test]
    async fn deleting_a_missing_schedule_reports_not_found() {
        let runtime = tempfile::tempdir().unwrap();
        let chat = new_chat("schedule-test".into(), None);
        store(
            &runtime.path().join("state.json"),
            &Workbench {
                chats: vec![chat],
                ..Workbench::default()
            },
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/false".into(),
            cli: "/nonexistent".into(),
            sdk: "/nonexistent".into(),
            claude_bridge: "/nonexistent".into(),
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert("origin", "tiller://app".parse().unwrap());
        let result = edit(
            State(runner.app.clone()),
            Path("schedule-test".into()),
            headers,
            Json(Edit::Delete { id: Uuid::new_v4() }),
        )
        .await;
        assert_eq!(result.unwrap_err().0, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn due_schedule_wakes_its_unattended_native_session() {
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
        // This stand-in records the local process launch and does not call a model provider.
        let fake_pi = runtime.path().join("record-pi.sh");
        fs::write(
            &fake_pi,
            super::super::fake_model_and_wake_script("schedule-started"),
        )
        .unwrap();
        let pi = PiRuntime {
            node: "/bin/sh".into(),
            cli: fake_pi.clone(),
            sdk: fake_pi.clone(),
            claude_bridge: fake_pi,
        };
        let runner = Runner::open_with_pi(runtime.path(), "tiller://app".into(), Some(pi)).unwrap();
        let app = &runner.app;
        let scheduler = Scheduler::open(folder(app, &session.id)).unwrap();
        let start = evidence_now() as i64;
        scheduler
            .create(
                NewSchedule {
                    cron: "@every 30s".into(),
                    prompt: "Check the work".into(),
                    timezone: Some("UTC".into()),
                    recurring: true,
                    expires_after_days: Some(1),
                },
                start,
            )
            .unwrap();
        tick(app, start + 31_000).await;
        let mailbox = registry.directory(&session.id).unwrap().join("mail");
        assert!(
            mailbox.is_dir(),
            "the due schedule must be delivered to the session mailbox"
        );
        let started = project.path().join("schedule-started");
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the due schedule should wake the session without a visible tab");
        assert_eq!(fs::read_to_string(started).unwrap(), "headless");
    }
}

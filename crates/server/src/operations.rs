use super::*;
use std::io::Write;

#[cfg(test)]
mod quiet_tests {
    use super::*;

    #[tokio::test]
    async fn stale_quiet_hours_are_rejected_without_losing_the_current_value() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let action = |value| serde_json::from_value::<Action>(value).unwrap();
        let _ = edit(
            State(runner.app.clone()),
            headers.clone(),
            Json(action(
                json!({"action":"quiet","hours":["22:00","23:00"],"expected":{"hours":null}}),
            )),
        )
        .await
        .unwrap();
        let result = edit(
            State(runner.app.clone()),
            headers.clone(),
            Json(action(
                json!({"action":"quiet","hours":["08:00","09:00"],"expected":{"hours":null}}),
            )),
        )
        .await;
        assert_eq!(result.unwrap_err().0, StatusCode::CONFLICT);
        assert_eq!(
            runner.app.operations.lock().unwrap().quiet,
            Some(["22:00".into(), "23:00".into()])
        );
        let _ = edit(
            State(runner.app.clone()),
            headers,
            Json(action(
                json!({"action":"quiet","hours":null,"expected":{"hours":["22:00","23:00"]}}),
            )),
        )
        .await
        .unwrap();
        assert_eq!(runner.app.operations.lock().unwrap().quiet, None);
    }
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub(super) struct Policy {
    halted: bool,
    #[serde(default)]
    desktop_alerts: bool,
    #[serde(default)]
    mobile_topic: Option<String>,
    until: Option<u64>,
    #[serde(default)]
    from: Option<u64>,
    quiet: Option<[String; 2]>,
    reason: String,
}
fn minute(s: &str) -> Option<u64> {
    let (h, m) = s.split_once(':')?;
    if h.len() != 2 || m.len() != 2 || !s.bytes().all(|b| b.is_ascii_digit() || b == b':') {
        return None;
    }
    let (h, m) = (h.parse::<u64>().ok()?, m.parse::<u64>().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}
impl Policy {
    pub(super) fn load(root: &FsPath) -> io::Result<Self> {
        match fs::read(root.join("operations.json")) {
            Ok(b) => Ok(serde_json::from_slice(&b)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e),
        }
    }
    fn held(&self, now: u64) -> Option<String> {
        if self.halted {
            return Some("Stopped by user. Resume dispatch in Workspace operations.".into());
        }
        if self.until.is_some_and(|t| now < t) && self.from.is_none_or(|t| now >= t) {
            return Some(format!("Freeze in effect: {}", self.reason));
        }
        if let Some([start, end]) = &self.quiet
            && let (Some(start), Some(end)) = (minute(start), minute(end))
        {
            let t = (now / 60000) % 1440;
            if (start < end && t >= start && t < end) || (start > end && (t >= start || t < end)) {
                return Some("Workspace quiet hours are active (UTC).".into());
            }
        }
        None
    }
}
pub(super) fn held(app: &App) -> Option<String> {
    app.operations.lock().unwrap().held(evidence_now())
}
pub(super) fn gate(app: &App) -> Result<(), (StatusCode, Json<Value>)> {
    match held(app) {
        Some(e) => Err(error(StatusCode::CONFLICT, e)),
        None => Ok(()),
    }
}
pub(super) fn alert(app: &App, text: &'static str) {
    if !app.private_connector_host {
        return;
    }
    let (enabled, mobile) = {
        let p = app.operations.lock().unwrap();
        if p.held(evidence_now()).is_some() {
            return;
        }
        (p.desktop_alerts, p.mobile_topic.clone())
    };
    if let Some(topic) = mobile {
        let root = app.runtime.clone();
        tokio::spawn(async move {
            let ok = tiller_integrations::mobile::publish(&topic, text).await;
            let _ = super::ledger::append(
                &root,
                &[
                    json!({"at":evidence_now(),"entity":"notification","action":if ok {"sent to phone service"} else {"phone service unavailable"}}),
                ],
            );
        });
    }
    if enabled {
        tokio::spawn(async move {
            let mut cmd = tokio::process::Command::new("/usr/bin/notify-send");
            cmd.args(["--app-name=Tiller", "--icon=tiller", "Tiller", text])
                .kill_on_drop(true);
            let _ = tokio::time::timeout(std::time::Duration::from_secs(4), cmd.status()).await;
        });
    }
}
pub(super) fn halted(app: &App) -> bool {
    app.operations.lock().unwrap().halted
}

fn update(app: &App, change: impl FnOnce(&mut Policy)) -> io::Result<()> {
    let mut guard = app.operations.lock().unwrap();
    let mut next = guard.clone();
    change(&mut next);
    let mut tmp = tempfile::NamedTempFile::new_in(&app.runtime)?;
    serde_json::to_writer(&mut tmp, &next)?;
    tmp.flush()?;
    tmp.as_file().sync_all()?;
    tmp.persist(app.runtime.join("operations.json"))?;
    *guard = next;
    Ok(())
}
#[derive(Deserialize)]
pub(super) struct QuietExpectation {
    hours: Option<[String; 2]>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    MobileAlerts {
        server: Option<String>,
    },
    DesktopAlerts {
        enabled: bool,
    },
    Freeze {
        minutes: u64,
        reason: String,
        start_ms: Option<u64>,
    },
    Lift,
    Quiet {
        hours: Option<[String; 2]>,
        expected: Option<QuietExpectation>,
    },
    StopAll,
    Resume,
}
pub(super) async fn board(State(app): State<Arc<App>>) -> ResultJson {
    let mut p = app.operations.lock().unwrap().clone();
    if !app.private_connector_host {
        p.mobile_topic = None;
    }
    let receipts = match fs::read(app.runtime.join("last-stop-all.json")) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    };
    Ok(Json(
        json!({"policy":p,"held":p.held(evidence_now()),"last_stop":receipts}),
    ))
}
pub(super) async fn edit(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _serial = app.operations_update.lock().await;
    let problem = |e: io::Error| error(StatusCode::CONFLICT, e.to_string());
    let change = match &action {
        Action::Freeze { .. } => "freeze scheduled",
        Action::Lift => "freeze lifted",
        Action::Quiet { .. } => "quiet hours updated",
        Action::StopAll => "stop all",
        Action::Resume => "dispatch resumed",
        Action::DesktopAlerts { .. } | Action::MobileAlerts { .. } => "notifications changed",
    };
    match action {
        Action::Freeze {
            minutes,
            reason,
            start_ms,
        } => {
            let now = evidence_now();
            let start = start_ms.unwrap_or(now);
            if start < now.saturating_sub(60000) || start > now + 31 * 86400000 {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Choose a freeze start within the next 31 days.",
                ));
            }
            if !(1..=10080).contains(&minutes) || reason.len() > 500 || reason.trim().is_empty() {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Enter a reason and a freeze duration of 1–10080 minutes.",
                ));
            }
            update(&app, |p| {
                p.from = Some(start);
                p.until = Some(start + minutes * 60000);
                p.reason = reason;
            })
            .map_err(problem)?;
        }
        Action::Quiet { hours, expected } => {
            if hours
                .as_ref()
                .is_some_and(|[a, b]| a == b || minute(a).is_none() || minute(b).is_none())
            {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Choose two different UTC times in HH:MM format.",
                ));
            }
            if expected
                .is_some_and(|expected| app.operations.lock().unwrap().quiet != expected.hours)
            {
                return Err(error(
                    StatusCode::CONFLICT,
                    "Quiet hours changed in another window. Check the current hours before saving.",
                ));
            }
            update(&app, |p| p.quiet = hours).map_err(problem)?;
        }
        Action::MobileAlerts { server } => {
            if !app.private_connector_host {
                return Err(error(
                    StatusCode::FORBIDDEN,
                    "Configure phone notifications from the desktop.",
                ));
            }
            let topic = server
                .as_deref()
                .map(tiller_integrations::mobile::new_topic)
                .transpose()
                .map_err(|e| error(StatusCode::BAD_REQUEST, e))?;
            update(&app, |p| p.mobile_topic = topic).map_err(problem)?;
        }
        Action::DesktopAlerts { enabled } => {
            update(&app, |p| p.desktop_alerts = enabled).map_err(problem)?
        }
        Action::Resume => update(&app, |p| p.halted = false).map_err(problem)?,
        Action::Lift => update(&app, |p| {
            p.from = None;
            p.until = None;
            p.reason.clear()
        })
        .map_err(problem)?,
        Action::StopAll => {
            update(&app, |p| p.halted = true).map_err(problem)?;
            let (chats, runs) = {
                let d = app.data.lock().await;
                (
                    d.chats
                        .iter()
                        .filter(|c| !c.archived || c.busy)
                        .cloned()
                        .collect::<Vec<_>>(),
                    d.runs
                        .iter()
                        .filter(|r| active(&r.status))
                        .map(|r| r.id.clone())
                        .collect::<Vec<_>>(),
                )
            };
            let mut outcomes = vec![];
            for id in runs {
                let result = control(
                    State(app.clone()),
                    Path(id.clone()),
                    headers.clone(),
                    Json(RunAction {
                        action: "cancel".into(),
                        model: None,
                        guarded_solo_stop: false,
                        expected_initial_generation: None,
                    }),
                )
                .await;
                outcomes.push(
                    json!({"run":id,"outcome":if result.is_ok(){"cancelled"}else{"state changed"}}),
                );
            }
            for chat in chats {
                let mut errors = vec![];
                let registry = app.engine.native_registry();
                if let Ok(Some(owner)) = registry.owner(&chat.id)
                    && let Some(epoch) = owner["epoch"]
                        .as_str()
                        .filter(|s| Uuid::parse_str(s).is_ok())
                    && let Ok(dir) = registry.directory(&chat.id)
                    && let Err(e) =
                        super::continuity::atomic(&dir.join(format!("stop-{epoch}")), b"stop")
                {
                    errors.push(json!(e.to_string()));
                }
                if chat.busy
                    && let Err((_, e)) = reply_action(
                        State(app.clone()),
                        Path(chat.id.clone()),
                        headers.clone(),
                        Json(ReplyAction::Stop),
                    )
                    .await
                {
                    errors.push(e.0);
                }
                if let Err(e) = super::watchers::stop(&app, &chat.id).await {
                    errors.push(json!(e.to_string()));
                }
                let tasks = super::background::stop_owned(&app, &chat.id).await;
                if let Err(e) = super::continuity::snapshot(&app, &chat, "Workspace stop") {
                    errors.push(json!(e.to_string()));
                }
                outcomes.push(json!({"chat":chat.id,"title":super::chat_titles::shown(&chat.title),"tasks":tasks,"errors":errors,"time":evidence_now()}));
            }
            let mut file = tempfile::NamedTempFile::new_in(&app.runtime).map_err(problem)?;
            serde_json::to_writer(&mut file, &outcomes).map_err(|e| problem(e.into()))?;
            file.as_file().sync_all().map_err(problem)?;
            file.persist(app.runtime.join("last-stop-all.json"))
                .map_err(|e| problem(e.error))?;
        }
    }
    if held(&app).is_none() {
        super::native_sessions::resume_mail(&app).await;
        schedule(app.clone()).await;
    }
    super::ledger::append(
        &app.runtime,
        &[json!({"at":evidence_now(),"entity":"operations","id":"workspace","action":change})],
    )
    .map_err(problem)?;
    board(State(app.clone())).await
}

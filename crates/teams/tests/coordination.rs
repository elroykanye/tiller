use serde_json::{Value, json};
use tiller_teams::{Error, Model, PlanTask, Request, RuntimeEvent, Store};

fn command(
    store: &Store,
    key: &str,
    team: Option<&str>,
    rev: Option<u64>,
    command: Value,
) -> Result<Value, Error> {
    store.execute(
        "project",
        &Request {
            request_id: key.into(),
            team_id: team.map(str::to_owned),
            revision: rev,
            command,
        },
        1_800_000_000_000,
    )
}
/// A built-in starter by its id; the list order is not part of the contract.
fn starter(store: &Store, project: &str, id: &str) -> Value {
    let mut spec = store.snapshot(project).unwrap()["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == id)
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    spec["managerModel"]["id"] = json!("fixture-gpt");
    spec["source"] = json!({"kind":"picked","taskIds":[]});
    for lane in spec["lanes"].as_array_mut().unwrap() {
        if let Some(provider) = lane["model"]["provider"].as_str() {
            lane["model"]["id"] = json!(if provider == "openai-codex" {
                "fixture-gpt"
            } else {
                "fixture-claude"
            });
        }
    }
    spec
}

#[test]
fn starter_defaults_to_unlimited_and_accepts_an_explicit_team_budget() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let mut spec = starter(&store, "project", "review");
    spec["limits"]
        .as_object_mut()
        .unwrap()
        .remove("dailyTokens");
    let request = |spec: Value| tiller_teams::Request {
        request_id: uuid::Uuid::new_v4().to_string(),
        team_id: None,
        revision: None,
        command: json!({"kind":"create","spec":spec}),
    };
    let receipt = store.execute("project", &request(spec.clone()), 0).unwrap();
    let unlimited = store
        .team("project", receipt["teamId"].as_str().unwrap())
        .unwrap();
    assert_eq!(unlimited["limits"]["dailyTokens"], 0);
    assert_eq!(unlimited["budget"]["limit"], 0);
    assert!(
        unlimited["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|lane| lane["budget"]["limit"] == 0)
    );
    spec["limits"]["dailyTokens"] = json!(125_000);
    let receipt = store.execute("project", &request(spec), 0).unwrap();
    let team = store
        .team("project", receipt["teamId"].as_str().unwrap())
        .unwrap();
    assert_eq!(team["limits"]["dailyTokens"], 125_000);
    assert!(
        team["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|lane| lane["dailyTokens"] == 0 && lane["budget"]["limit"] == 0)
    );
}

#[test]
fn zero_limits_mean_no_local_cap_but_nonzero_team_and_lane_caps_still_apply() {
    use tiller_teams::budget_exhausted;
    assert!(!budget_exhausted(&json!({"used":9_000_000,"limit":0})));
    assert!(budget_exhausted(
        &json!({"used":9_000_000,"limit":5_000_000})
    ));
    assert!(budget_exhausted(&json!({"used":10})));
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let mut spec = starter(&store, "project", "review");
    spec["limits"]["dailyTokens"] = json!(0);
    let receipt = command(
        &store,
        "unlimited",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = store
        .team("project", receipt["teamId"].as_str().unwrap())
        .unwrap();
    assert_eq!(team["budget"]["limit"], 0);
    assert!(
        team["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|lane| lane["budget"]["limit"] == 0)
    );
    assert!(!budget_exhausted(&team["budget"]));
}

#[test]
fn removing_a_team_cap_preserves_existing_lane_caps_and_allows_resume() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let mut spec = starter(&store, "project", "review");
    spec["source"] = json!({"kind":"conversation"});
    spec["lanes"][0]["dailyTokens"] = json!(400_000);
    let receipt = command(
        &store,
        "create-capped",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = receipt["teamId"].as_str().unwrap();
    let team = store.team("project", id).unwrap();
    command(
        &store,
        "pause",
        Some(id),
        team["revision"].as_u64(),
        json!({"kind":"pause_team"}),
    )
    .unwrap();
    let team = store.team("project", id).unwrap();
    let mut limits = team["limits"].clone();
    limits["dailyTokens"] = json!(0);
    command(
        &store,
        "remove-cap",
        Some(id),
        team["revision"].as_u64(),
        json!({"kind":"configure","changes":{"limits":limits}}),
    )
    .unwrap();
    let team = store.team("project", id).unwrap();
    assert_eq!(team["budget"]["limit"], 0);
    assert_eq!(team["lanes"][0]["budget"]["limit"], 400_000);
    command(
        &store,
        "resume",
        Some(id),
        team["revision"].as_u64(),
        json!({"kind":"resume_team"}),
    )
    .unwrap();
    assert_eq!(store.team("project", id).unwrap()["state"], "active");
}

#[test]
fn conversation_team_starts_without_goal_or_plan_gate() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["source"] = json!({"kind":"conversation"});
    let created = command(
        &store,
        "new-chat",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let board = store.snapshot("project").unwrap();
    let team = &board["teams"][0];
    assert_eq!(team["state"], "active");
    assert!(team["plan"].is_null());
    command(
        &store,
        "say",
        Some(id),
        Some(team["revision"].as_u64().unwrap()),
        json!({"kind":"message","to":"team","text":"Hello manager"}),
    )
    .unwrap();
    store
        .record(
            "project",
            id,
            "bind-manager",
            RuntimeEvent::SessionReady {
                lane_id: None,
                session_id: "manager".into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            1_800_000_000_000,
        )
        .unwrap();
    store
        .record(
            "project",
            id,
            "plan-from-chat",
            RuntimeEvent::Plan {
                generation: 0,
                approval_required: false,
                session_id: "manager".into(),
                entry_id: "entry-one".into(),
                text: "Build the page".into(),
                tasks: vec![PlanTask {
                    title: "Write the page".into(),
                    ..Default::default()
                }],
            },
            1_800_000_000_000,
        )
        .unwrap();
    let board = store.snapshot("project").unwrap();
    let team = &board["teams"][0];
    assert_eq!(team["state"], "active");
    assert_eq!(team["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(team["tasks"][0]["planEntryId"], "entry-one");
    assert_eq!(team["plan"]["approval"], "automatic");
    store
        .record(
            "project",
            id,
            "second-plan",
            RuntimeEvent::Plan {
                generation: 0,
                approval_required: false,
                session_id: "manager".into(),
                entry_id: "entry-two".into(),
                text: "Add a second task".into(),
                tasks: vec![PlanTask {
                    title: "Add a footer".into(),
                    ..Default::default()
                }],
            },
            1_800_000_000_001,
        )
        .unwrap();
    let updated = store.snapshot("project").unwrap();
    assert_eq!(updated["teams"][0]["tasks"][0]["planEntryId"], "entry-one");
    assert_eq!(updated["teams"][0]["tasks"][1]["planEntryId"], "entry-two");
}

#[test]
fn plan_keeps_acceptance_criteria_done_conditions_and_deadline() {
    let task: PlanTask=serde_json::from_value(json!({"title":"Implement page","laneId":null,"sourceRef":"T-42",
        "acceptanceCriteria":["The page has a heading"],"definitionOfDone":["Verify the rendered page"],
        "deadline":"2030-01-01T12:00:00Z"})).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["source"] = json!({"kind":"conversation"});
    let created = command(
        &store,
        "handoff-create",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let now = 1_800_000_000_000;
    store
        .record(
            "project",
            id,
            "manager",
            RuntimeEvent::SessionReady {
                lane_id: None,
                session_id: id.into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            now,
        )
        .unwrap();
    store
        .record(
            "project",
            id,
            "plan",
            RuntimeEvent::Plan {
                generation: 0,
                approval_required: false,
                session_id: id.into(),
                entry_id: "entry".into(),
                text: "Build it".into(),
                tasks: vec![task],
            },
            now,
        )
        .unwrap();
    let saved = store.team("project", id).unwrap();
    assert_eq!(
        saved["tasks"][0]["acceptanceCriteria"],
        json!(["The page has a heading"])
    );
    assert_eq!(
        saved["tasks"][0]["definitionOfDone"],
        json!(["Verify the rendered page"])
    );
    assert_eq!(saved["tasks"][0]["deadline"], "2030-01-01T12:00:00Z");
}

#[test]
fn a_pending_conversation_plan_does_not_stop_existing_work() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["source"] = json!({"kind":"conversation"});
    let created = command(
        &store,
        "create-plan-mode",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = created["teamId"].as_str().unwrap();
    let clock = 1_800_000_000_000;
    store
        .record(
            "project",
            team,
            "manager",
            RuntimeEvent::SessionReady {
                lane_id: None,
                session_id: team.into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            clock,
        )
        .unwrap();
    let plan = |entry: &str, approval_required: bool| RuntimeEvent::Plan {
        generation: 0,
        approval_required,
        session_id: team.into(),
        entry_id: entry.into(),
        text: entry.into(),
        tasks: vec![PlanTask {
            title: entry.into(),
            ..Default::default()
        }],
    };
    store
        .record("project", team, "first", plan("first", false), clock)
        .unwrap();
    store
        .record("project", team, "second", plan("second", true), clock)
        .unwrap();
    let pending = store.team("project", team).unwrap();
    assert_eq!(pending["state"], "active");
    assert_eq!(pending["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(pending["plan"]["approval"], "pending");
    command(
        &store,
        "approve-second",
        Some(team),
        pending["revision"].as_u64(),
        json!({"kind":"approve_plan","planRevision":pending["plan"]["revision"]}),
    )
    .unwrap();
    let approved = store.team("project", team).unwrap();
    assert_eq!(approved["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(approved["tasks"][1]["planEntryId"], "second");
}
#[test]
fn receipt_replay_is_exact_and_revision_conflicts_do_not_mutate_state() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let create = json!({"kind":"create","spec":spec});
    let a = command(&store, "request", None, None, create.clone()).unwrap();
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    assert_eq!(command(&store, "request", None, None, create).unwrap(), a);
    let team = a["teamId"].as_str();
    assert!(matches!(
        command(&store, "bad", team, Some(0), json!({"kind":"pause_team"})),
        Err(Error::Conflict(_))
    ));
    assert_eq!(
        store.snapshot("project").unwrap()["teams"][0]["state"],
        "planning"
    );
    assert_eq!(store.snapshot("other").unwrap()["teams"], json!([]));
    assert_eq!(
        store.events("project", 0).unwrap()["events"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn guarded_team_settings_reject_an_overwrite_even_with_a_current_revision() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let created = command(
        &store,
        "new-guard",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let original = store.team("project", id).unwrap();
    let mut updated = original["limits"].clone();
    updated["timezone"] = json!("America/Los_Angeles");
    command(&store, "other-window", Some(id), original["revision"].as_u64(), json!({"kind":"configure","changes":{"limits":updated},"expected":{"limits":original["limits"]}})).unwrap();
    let current = store.team("project", id).unwrap();
    let mut stale = original["limits"].clone();
    stale["dailyTokens"] = json!(5_000_000);
    assert!(matches!(
        command(
            &store,
            "stale-form",
            Some(id),
            current["revision"].as_u64(),
            json!({"kind":"configure","changes":{"limits":stale},"expected":{"limits":original["limits"]}})
        ),
        Err(Error::Conflict(_))
    ));
    assert_eq!(
        store.team("project", id).unwrap()["limits"],
        current["limits"]
    );
    let lane_id = current["lanes"][0]["id"].as_str().unwrap();
    let old_scope = current["lanes"][0]["scope"].clone();
    command(&store, "lane-other-window", Some(id), current["revision"].as_u64(), json!({"kind":"edit_lane","laneId":lane_id,"changes":{"scope":"other"},"expected":{"scope":old_scope}})).unwrap();
    let latest = store.team("project", id).unwrap();
    assert!(matches!(
        command(
            &store,
            "stale-lane-form",
            Some(id),
            latest["revision"].as_u64(),
            json!({"kind":"edit_lane","laneId":lane_id,"changes":{"scope":"mine"},"expected":{"scope":old_scope}})
        ),
        Err(Error::Conflict(_))
    ));
    assert_eq!(
        store.team("project", id).unwrap()["lanes"][0]["scope"],
        "other"
    );
}

#[test]
fn pi_replies_and_failures_are_linked_and_replayed_once() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let created = command(
        &store,
        "new",
        None,
        None,
        json!({"kind":"create","spec":starter(&store,"project","two")}),
    )
    .unwrap();
    let team = created["teamId"].as_str().unwrap();
    let clock = 1_800_000_000_000;
    store
        .record(
            "project",
            team,
            "manager-bind",
            RuntimeEvent::SessionReady {
                lane_id: None,
                session_id: "manager".into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            clock,
        )
        .unwrap();
    let event = || RuntimeEvent::TurnMessage {
        session_id: "manager".into(),
        entry_id: "answer".into(),
        text: "Hello".into(),
        failed: false,
    };
    store
        .record("project", team, "turn-answer", event(), clock)
        .unwrap();
    store
        .record("project", team, "turn-answer", event(), clock)
        .unwrap();
    store
        .record(
            "project",
            team,
            "turn-error",
            RuntimeEvent::TurnMessage {
                session_id: "manager".into(),
                entry_id: "error".into(),
                text: "Model unavailable".into(),
                failed: true,
            },
            clock,
        )
        .unwrap();
    store
        .record(
            "project",
            team,
            "launch-error",
            RuntimeEvent::LaunchFailure {
                lane_id: None,
                reason: "Pi did not start".into(),
            },
            clock,
        )
        .unwrap();
    let board = store.snapshot("project").unwrap();
    let channel = board["teams"][0]["channel"].as_array().unwrap();
    assert_eq!(
        channel
            .iter()
            .filter(|item| item["entryId"] == "answer")
            .count(),
        1
    );
    assert!(channel.iter().any(|item| item["entryId"] == "error"
        && item["kind"] == "error"
        && item["sessionId"] == "manager"));
    assert!(
        channel
            .iter()
            .any(|item| item["text"] == "Pi did not start" && item["kind"] == "error")
    );
    assert!(
        store
            .record(
                "project",
                team,
                "wrong-sender",
                RuntimeEvent::TurnMessage {
                    session_id: "stranger".into(),
                    entry_id: "fake".into(),
                    text: "No".into(),
                    failed: false,
                },
                clock
            )
            .is_err()
    );
}
#[test]
fn lanes_run_concurrently_without_sharing_a_slot() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["limits"]["slots"] = json!(1);
    let res = command(
        &store,
        "new",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = res["teamId"].as_str().unwrap();
    let clock = 1_800_000_000_000;
    let t = store.snapshot("project").unwrap()["teams"][0].clone();
    let lanes: Vec<_> = t["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["id"].as_str().unwrap().to_owned())
        .collect();
    for (n, l) in [None, Some(lanes[0].clone()), Some(lanes[1].clone())]
        .into_iter()
        .enumerate()
    {
        store
            .record(
                "project",
                team,
                &format!("bind-{n}"),
                RuntimeEvent::SessionReady {
                    lane_id: l,
                    session_id: format!("session-{n}"),
                    model: Model {
                        provider: "test".into(),
                        id: "fixture".into(),
                    },
                    cwd: "/project".into(),
                },
                clock,
            )
            .unwrap();
    }
    store
        .record(
            "project",
            team,
            "plan",
            RuntimeEvent::Plan {
                generation: 0,
                approval_required: false,
                session_id: "session-0".into(),
                entry_id: "entry".into(),
                text: "Two independent tasks".into(),
                tasks: lanes
                    .iter()
                    .map(|l| PlanTask {
                        title: format!("work for {l}"),
                        lane_id: Some(l.clone()),
                        ..Default::default()
                    })
                    .collect(),
            },
            clock,
        )
        .unwrap();
    let t = store.snapshot("project").unwrap()["teams"][0].clone();
    let claim = |n: usize| RuntimeEvent::Claim {
        lane_id: lanes[n].clone(),
        task_id: t["plan"]["proposedTasks"][n]["id"].as_str().unwrap().into(),
    };
    assert!(
        store
            .record("project", team, "early", claim(0), clock)
            .is_err()
    );
    command(
        &store,
        "approve",
        Some(team),
        t["revision"].as_u64(),
        json!({"kind":"approve_plan","planRevision":1}),
    )
    .unwrap();
    let wake = RuntimeEvent::MailStarted {
        session_id: "session-2".into(),
        lane_id: lanes[1].clone(),
        key: "team-letter-a".into(),
        epoch: "writer-a".into(),
    };
    store.record("project", team, "wake", wake, clock).unwrap();
    let first = store
        .record("project", team, "claim0", claim(0), clock)
        .unwrap();
    let finish = |epoch: &str| RuntimeEvent::MailEnded {
        lane_id: lanes[1].clone(),
        key: "team-letter-a".into(),
        epoch: epoch.into(),
    };
    assert!(matches!(
        store.record("project", team, "wrong-writer", finish("writer-b"), clock),
        Err(Error::Conflict(_))
    ));
    store
        .record(
            "project",
            team,
            "release-message",
            finish("writer-a"),
            clock,
        )
        .unwrap();
    assert_eq!(
        store
            .record("project", team, "claim0", claim(0), clock)
            .unwrap(),
        first
    );
    let current = store.team("project", team).unwrap();
    command(
        &store,
        "change-running-mode",
        Some(team),
        current["revision"].as_u64(),
        json!({"kind":"edit_lane","laneId":lanes[0],"changes":{"mode":"plan_first"}}),
    )
    .unwrap();
    assert_eq!(
        store.team("project", team).unwrap()["lanes"][0]["mode"],
        "plan_first"
    );
    let current = store.team("project", team).unwrap();
    assert!(matches!(
        command(
            &store,
            "change-running-project",
            Some(team),
            current["revision"].as_u64(),
            json!({"kind":"edit_lane","laneId":lanes[0],"changes":{"projectId":"another-project"}})
        ),
        Err(Error::Conflict(_))
    ));
    store
        .record("project", team, "claim1", claim(1), clock)
        .unwrap();
    assert!(matches!(
        store.record("project", team, "duplicate-claim", claim(0), clock),
        Err(Error::Conflict(_))
    ));
}

#[test]
fn pause_and_resume_before_a_plan_returns_to_planning() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let created = command(
        &store,
        "new",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str();
    let paused = command(
        &store,
        "pause",
        id,
        created["revision"].as_u64(),
        json!({"kind":"pause_team"}),
    )
    .unwrap();
    command(
        &store,
        "resume",
        id,
        paused["revision"].as_u64(),
        json!({"kind":"resume_team"}),
    )
    .unwrap();
    assert_eq!(
        store.snapshot("project").unwrap()["teams"][0]["state"],
        "planning"
    );
    assert_eq!(store.events("project", u64::MAX).unwrap()["reset"], true);
}

#[test]
fn overdue_clock_collapses_a_repeated_local_hour() {
    use std::collections::BTreeSet;
    use tiller_teams::{Job, standing_jobs};
    let jobs = BTreeSet::from([Job::Hourly, Job::Morning]);
    let slot = |iso: &str| {
        let now = chrono::DateTime::parse_from_rfc3339(iso)
            .unwrap()
            .timestamp_millis();
        standing_jobs(now, "America/New_York", &jobs).unwrap()
    };
    let first = slot("2026-11-01T01:30:00-04:00");
    assert_eq!(first, slot("2026-11-01T01:30:00-05:00"));
    assert_eq!(first.len(), 1);
    assert_eq!(slot("2026-11-01T08:00:00-05:00").len(), 2);
}

#[test]
fn operator_task_keeps_its_own_origin_through_assignment() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["source"] = json!({"kind":"conversation"});
    let created = command(
        &store,
        "new",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let lane = store.team("project", id).unwrap()["lanes"][0]["id"].clone();
    let added = command(
        &store,
        "add",
        Some(id),
        created["revision"].as_u64(),
        json!({"kind":"add_task","title":"Task","sourceRef":null}),
    )
    .unwrap();
    let before = store.team("project", id).unwrap();
    let task = before["tasks"][0]["id"].as_str().unwrap();
    let origin = format!("team-task:{task}");
    assert_eq!(before["tasks"][0]["operatorOrigin"], origin);
    command(
        &store,
        "assign",
        Some(id),
        added["revision"].as_u64(),
        json!({"kind":"move_task","taskId":task,"laneId":lane}),
    )
    .unwrap();
    let after = store.team("project", id).unwrap();
    assert_eq!(after["tasks"][0]["operatorOrigin"], origin);
    assert_eq!(after["tasks"][0]["state"], "queued");
}

#[test]
fn removing_idle_lane_returns_unfinished_work_and_keeps_its_identity() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let created = command(
        &store,
        "new",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let lane = store.team("project", id).unwrap()["lanes"][0]["id"].clone();
    let added = command(
        &store,
        "add",
        Some(id),
        created["revision"].as_u64(),
        json!({"kind":"add_task","title":"handover","sourceRef":null}),
    )
    .unwrap();
    let task = store.team("project", id).unwrap()["tasks"][0]["id"].clone();
    let moved = command(
        &store,
        "move",
        Some(id),
        added["revision"].as_u64(),
        json!({"kind":"move_task","taskId":task,"laneId":lane}),
    )
    .unwrap();
    command(
        &store,
        "remove",
        Some(id),
        moved["revision"].as_u64(),
        json!({"kind":"remove_lane","laneId":lane}),
    )
    .unwrap();
    let board = store.team("project", id).unwrap();
    assert_eq!(board["tasks"][0]["id"], task);
    assert_eq!(board["tasks"][0]["state"], "backlog");
    assert!(board["tasks"][0]["laneId"].is_null());
    assert_eq!(board["removedLanes"][0]["id"], lane);
}

#[test]
fn changing_time_zone_recounts_midnight_usage_from_durable_pi_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let time = |s: &str| {
        chrono::DateTime::parse_from_rfc3339(s)
            .unwrap()
            .timestamp_millis()
    };
    let before = time("2026-12-04T23:30:00Z");
    let after = time("2026-12-05T00:15:00Z");
    let spec = starter(&store, "p", "two");
    let created = store
        .execute(
            "p",
            &Request {
                team_id: None,
                revision: None,
                request_id: "new".into(),
                command: json!({"kind":"create","spec":spec}),
            },
            before,
        )
        .unwrap();
    let id = created["teamId"].as_str().unwrap();
    let lane = store.team("p", id).unwrap()["lanes"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    store
        .record(
            "p",
            id,
            "bind",
            RuntimeEvent::SessionReady {
                lane_id: Some(lane),
                session_id: "lane-1".into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            before,
        )
        .unwrap();
    store
        .record(
            "p",
            id,
            "claude",
            RuntimeEvent::Usage {
                session_id: "lane-1".into(),
                entry_id: "claude".into(),
                tokens: 7,
                estimated: false,
                provider: Some("claude-code-cli".into()),
            },
            after,
        )
        .unwrap();
    for (key, ms, tokens) in [("early", before, 100), ("late", after, 25)] {
        store
            .record(
                "p",
                id,
                key,
                RuntimeEvent::Usage {
                    session_id: "lane-1".into(),
                    entry_id: key.into(),
                    tokens,
                    estimated: false,
                    provider: None,
                },
                ms,
            )
            .unwrap();
    }
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    store
        .record(
            "p",
            id,
            "early",
            RuntimeEvent::Usage {
                session_id: "lane-1".into(),
                entry_id: "early".into(),
                tokens: 100,
                estimated: false,
                provider: Some("openai-codex".into()),
            },
            before,
        )
        .unwrap();
    // A delayed report from yesterday must not roll today's budget backward.
    // It remains a durable receipt if a time-zone change moves it into today.
    let delayed = || RuntimeEvent::Usage {
        session_id: "lane-1".into(),
        entry_id: "delayed".into(),
        tokens: 10,
        estimated: false,
        provider: Some("openai-codex".into()),
    };
    let receipt = store.record("p", id, "delayed", delayed(), before).unwrap();
    assert_eq!(
        store.record("p", id, "delayed", delayed(), before).unwrap(),
        receipt
    );
    assert!(matches!(
        store.record(
            "p",
            id,
            "delayed",
            RuntimeEvent::Usage {
                session_id: "lane-1".into(),
                entry_id: "delayed".into(),
                tokens: 10,
                estimated: false,
                provider: Some("claude-code-cli".into()),
            },
            before
        ),
        Err(Error::Conflict(_))
    ));
    let db = rusqlite::Connection::open(dir.path().join("teams-v1.sqlite3")).unwrap();
    let stored_provider: Option<String> = db.query_row(
        "SELECT json_extract(payload,'$.command.provider') FROM receipts WHERE request LIKE '%:delayed'",
        [], |row| row.get(0),
    ).unwrap();
    assert_eq!(stored_provider.as_deref(), Some("openai-codex"));
    let item = store.team("p", id).unwrap();
    assert_eq!(item["budget"]["used"], 32);
    assert_eq!(item["budget"]["providerUsage"]["unattributed"], 25);
    assert_eq!(
        item["budget"]["providerUsage"]["providers"]["claude-code-cli"],
        7
    );
    assert_eq!(item["budget"]["day"], "2026-12-05");
    let mut limits = item["limits"].clone();
    limits["timezone"] = json!("America/Los_Angeles");
    limits["dailyGptTokens"] = json!(15);
    store
        .execute(
            "p",
            &Request {
                team_id: Some(id.into()),
                revision: item["revision"].as_u64(),
                request_id: "switch-zone".into(),
                command: json!({"kind":"configure","changes":{"limits":limits}}),
            },
            after,
        )
        .unwrap();
    let item = store.team("p", id).unwrap();
    assert_eq!(item["budget"]["day"], "2026-12-04");
    assert_eq!(item["budget"]["used"], 142);
    assert_eq!(item["limits"]["dailyGptTokens"], 15);
    assert!(!tiller_teams::provider_budget_exhausted(
        &item,
        "openai-codex"
    ));
    assert_eq!(item["lanes"][0]["budget"]["used"], 142);
    assert_eq!(
        item["budget"]["providerUsage"],
        json!({"unattributed":125,"providers":{"openai-codex":10,"claude-code-cli":7}})
    );
    store
        .record(
            "p",
            id,
            "next-day",
            RuntimeEvent::DayBoundary,
            time("2026-12-06T12:00:00Z"),
        )
        .unwrap();
    assert_eq!(
        store.team("p", id).unwrap()["budget"]["providerUsage"],
        json!({"unattributed":0,"providers":{}})
    );
}

#[test]
fn two_teams_can_record_the_same_day_boundary_and_replay_after_restart() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let mut receipts = Vec::new();
    for key in ["first", "second"] {
        let created = command(
            &store,
            key,
            None,
            None,
            json!({"kind":"create","spec":spec}),
        )
        .unwrap();
        let id = created["teamId"].as_str().unwrap().to_owned();
        let receipt = store
            .record(
                "project",
                &id,
                "day-2027-01-16",
                RuntimeEvent::DayBoundary,
                1_800_000_000_000,
            )
            .unwrap();
        receipts.push((id, receipt));
    }
    drop(store);
    let store = Store::open(dir.path()).unwrap();
    for (id, receipt) in receipts {
        assert_eq!(
            store
                .record(
                    "project",
                    &id,
                    "day-2027-01-16",
                    RuntimeEvent::DayBoundary,
                    1_800_000_000_000
                )
                .unwrap(),
            receipt
        );
    }
}

#[test]
fn changing_environment_preserves_lane_and_rejects_stale_bindings() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["lanes"][0]["environment"] = json!("project");
    let created = command(
        &store,
        "create",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = created["teamId"].as_str().unwrap();
    let lane = store.team("project", team).unwrap()["lanes"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let binding = |session: &str, cwd: &str| RuntimeEvent::SessionReady {
        lane_id: Some(lane.clone()),
        session_id: session.into(),
        model: Model {
            provider: "test".into(),
            id: "fixture".into(),
        },
        cwd: cwd.into(),
    };
    let clock = 1_800_000_000_000;
    let bound = store
        .record(
            "project",
            team,
            "bind",
            binding("original", "/project"),
            clock,
        )
        .unwrap();
    command(
        &store,
        "change",
        Some(team),
        bound["revision"].as_u64(),
        json!({"kind":"edit_lane","laneId":lane,"changes":{"environment":"worktree"}}),
    )
    .unwrap();
    let restored = Store::open(dir.path())
        .unwrap()
        .team("project", team)
        .unwrap();
    let rotated = &restored["lanes"][0];
    assert_eq!(rotated["id"], lane);
    assert_eq!(rotated["previousSessions"][0]["id"], "original");
    assert!(rotated["session"].is_null());
    assert!(matches!(
        store.record(
            "project",
            team,
            "late",
            binding("original", "/project"),
            clock
        ),
        Err(Error::Conflict(_))
    ));
    let replacement = rotated["nextSessionId"].as_str().unwrap();
    store
        .record(
            "project",
            team,
            "new-binding",
            binding(replacement, "/worktree"),
            clock,
        )
        .unwrap();
    assert_eq!(
        store.team("project", team).unwrap()["lanes"][0]["session"]["id"],
        replacement
    );
    let current = store.team("project", team).unwrap();
    command(
        &store,
        "change-project",
        Some(team),
        current["revision"].as_u64(),
        json!({"kind":"edit_lane","laneId":lane,"changes":{"projectId":"other-project"}}),
    )
    .unwrap();
    let moved = store.team("project", team).unwrap();
    assert_eq!(moved["lanes"][0]["projectId"], "other-project");
    assert_eq!(moved["lanes"][0]["previousSessions"][1]["id"], replacement);
    assert!(moved["lanes"][0]["session"].is_null());
}

#[test]
fn changing_folder_after_failed_setup_clears_error_only_when_rebound() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut spec = starter(&store, "project", "two");
    spec["lanes"][0]["environment"] = json!("worktree");
    let created = command(
        &store,
        "create",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = created["teamId"].as_str().unwrap();
    let lane = store.team("project", team).unwrap()["lanes"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let failed = store
        .record(
            "project",
            team,
            "failed",
            RuntimeEvent::Problem {
                lane_id: Some(lane.clone()),
                reason: "The worktree could not start.".into(),
            },
            1_800_000_000_000,
        )
        .unwrap();
    command(
        &store,
        "change",
        Some(team),
        failed["revision"].as_u64(),
        json!({"kind":"edit_lane","laneId":lane,"changes":{"environment":"project"}}),
    )
    .unwrap();
    let pending = store.team("project", team).unwrap();
    assert_eq!(
        pending["lanes"][0]["status"],
        "The worktree could not start."
    );
    let next = pending["lanes"][0]["nextSessionId"].as_str().unwrap();
    store
        .record(
            "project",
            team,
            "bound",
            RuntimeEvent::SessionReady {
                lane_id: Some(lane),
                session_id: next.into(),
                model: Model {
                    provider: "test".into(),
                    id: "fixture".into(),
                },
                cwd: "/project".into(),
            },
            1_800_000_000_000,
        )
        .unwrap();
    let recovered = store.team("project", team).unwrap();
    assert_eq!(recovered["lanes"][0]["status"], "");
    assert!(
        recovered["channel"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["text"] == "The worktree could not start.")
    );
}

#[test]
fn a_plan_generated_before_a_lane_scope_change_cannot_enter_review() {
    let root = tempfile::tempdir().unwrap();
    let store = Store::open(root.path()).unwrap();
    let spec = starter(&store, "project", "two");
    let created = command(
        &store,
        "new-team",
        None,
        None,
        json!({"kind":"create","spec":spec}),
    )
    .unwrap();
    let team = created["teamId"].as_str().unwrap();
    let lane = store.team("project", team).unwrap()["lanes"][0]["id"].clone();
    let clock = 1_800_000_000_000;
    let manager = store
        .record(
            "project",
            team,
            "bind-manager",
            RuntimeEvent::SessionReady {
                lane_id: None,
                session_id: team.into(),
                model: Model {
                    provider: "test".into(),
                    id: "manager".into(),
                },
                cwd: "/project".into(),
            },
            clock,
        )
        .unwrap();
    command(
        &store,
        "revise-scope",
        Some(team),
        manager["revision"].as_u64(),
        json!({"kind":"edit_lane","laneId":lane,"changes":{"scope":"Handle the revised work"}}),
    )
    .unwrap();
    let propose = |generation| RuntimeEvent::Plan {
        generation,
        approval_required: false,
        session_id: team.into(),
        entry_id: "entry".into(),
        text: "Draft".into(),
        tasks: vec![PlanTask {
            title: "Review the scope".into(),
            lane_id: lane.as_str().map(str::to_owned),
            ..Default::default()
        }],
    };
    assert!(matches!(
        store.record("project", team, "stale-plan", propose(0), clock),
        Err(Error::Conflict(_))
    ));
    assert_eq!(store.team("project", team).unwrap()["state"], "planning");
    store
        .record("project", team, "current-plan", propose(1), clock)
        .unwrap();
    assert_eq!(
        store.team("project", team).unwrap()["state"],
        "awaiting_approval"
    );
}

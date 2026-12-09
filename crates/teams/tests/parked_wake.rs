// A parked team's Manager answers a human message (Elroy, 8 Dec, 12:44Z on the e06d850 preview: "Hello" got
// "The Manager (gpt-6.1-sol) could not start: Manager received team-plan-10 and exited without proposing a plan").
// Builds before 085f763 stored a parked plan as the Manager's lastError, and a stored lastError refuses every wake.
use serde_json::{Value, json};
use tiller_teams::{Request, Store};

const OLD_PARK: &str = "Manager received team-plan-10 and exited without proposing a plan. Open the manager conversation or request a fresh plan.";

fn raw_update(root: &std::path::Path, project: &str, id: &str, edit: impl FnOnce(&mut Value)) {
    let db = rusqlite::Connection::open(root.join("teams-v1.sqlite3")).unwrap();
    let data: String = db
        .query_row(
            "SELECT data FROM teams WHERE project=?1 AND id=?2",
            [project, id],
            |r| r.get(0),
        )
        .unwrap();
    let mut team: Value = serde_json::from_str(&data).unwrap();
    edit(&mut team);
    db.execute(
        "UPDATE teams SET data=?1 WHERE project=?2 AND id=?3",
        [team.to_string(), project.into(), id.into()],
    )
    .unwrap();
}

fn parked_team(root: &std::path::Path) -> (Store, String) {
    let store = Store::open(root).unwrap();
    let mut spec = store.snapshot("project").unwrap()["templates"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == "review")
        .unwrap()["spec"]
        .clone();
    spec["limits"]["dailyTokens"] = json!(1_000_000);
    spec["source"] = json!({"kind":"goal","text":"Build a page"});
    spec["managerModel"]["id"] = json!("fixture-gpt");
    for lane in spec["lanes"].as_array_mut().unwrap() {
        if let Some(provider) = lane["model"]["provider"].as_str() {
            lane["model"]["id"] = json!(if provider == "openai-codex" {
                "fixture-gpt"
            } else {
                "fixture-claude"
            });
        }
    }
    let created = store
        .execute(
            "project",
            &Request {
                request_id: "create".into(),
                team_id: None,
                revision: None,
                command: json!({"kind":"create","spec":spec}),
            },
            0,
        )
        .unwrap();
    let id = created["teamId"].as_str().unwrap().to_owned();
    (store, id)
}

/// The shape an older build left: parked, with the park stored as the Manager's start error.
fn as_old_build_left_it(team: &mut Value, error: &str) {
    team["state"] = json!("planning");
    team["planningStopped"] = json!(true);
    if !team["manager"].is_object() {
        team["manager"] = json!({"id": "manager-session", "model": {"provider":"openai-codex","id":"gpt-6.1-sol"}});
    }
    team["manager"]["lastError"] = json!(error);
}

#[test]
fn opening_the_store_clears_a_park_that_an_older_build_stored_as_a_start_error() {
    let root = tempfile::tempdir().unwrap();
    let (_, id) = parked_team(root.path());
    raw_update(root.path(), "project", &id, |t| {
        as_old_build_left_it(t, OLD_PARK)
    });
    let team = Store::open(root.path())
        .unwrap()
        .team("project", &id)
        .unwrap();
    assert!(
        team["manager"]["lastError"].is_null(),
        "a stored park still blocks the Manager: {}",
        team["manager"]
    );
    assert_eq!(
        team["planningStopped"], true,
        "the plan stays parked; only the stale error goes"
    );
}

#[test]
fn opening_the_store_keeps_a_real_start_failure() {
    let root = tempfile::tempdir().unwrap();
    let (_, id) = parked_team(root.path());
    raw_update(root.path(), "project", &id, |t| {
        as_old_build_left_it(t, "Pi exited with status 1.")
    });
    let team = Store::open(root.path())
        .unwrap()
        .team("project", &id)
        .unwrap();
    assert_eq!(team["manager"]["lastError"], "Pi exited with status 1.");
}

#[test]
fn a_human_message_to_the_team_clears_a_stored_start_error_so_the_manager_is_tried_again() {
    let root = tempfile::tempdir().unwrap();
    let (store, id) = parked_team(root.path());
    raw_update(root.path(), "project", &id, |t| {
        as_old_build_left_it(t, "Pi exited with status 1.")
    });
    let store = {
        drop(store);
        Store::open(root.path()).unwrap()
    };
    let revision = store.team("project", &id).unwrap()["revision"].as_u64();
    store
        .execute(
            "project",
            &Request {
                request_id: "hello".into(),
                team_id: Some(id.clone()),
                revision,
                command: json!({"kind":"message","to":"team","text":"Hello"}),
            },
            1,
        )
        .unwrap();
    let team = store.team("project", &id).unwrap();
    assert!(
        team["manager"]["lastError"].is_null(),
        "the Manager is still refused after a human message: {}",
        team["manager"]
    );
    assert_eq!(team["planningStopped"], true);
}

/// Elroy's own preview data, read only: TILLER_PARKED_DB names his teams-v1.sqlite3, which is copied to a temporary
/// folder first, so his runtime is never opened for writing. Run with --ignored.
#[test]
#[ignore]
fn elroys_parked_team_answers_hello() {
    let source =
        std::path::PathBuf::from(std::env::var("TILLER_PARKED_DB").expect("TILLER_PARKED_DB"));
    let team_id = std::env::var("TILLER_PARKED_TEAM").expect("TILLER_PARKED_TEAM");
    let root = tempfile::tempdir().unwrap();
    std::fs::copy(&source, root.path().join("teams-v1.sqlite3")).unwrap();
    let store = Store::open(root.path()).unwrap();
    let (project, _) = store
        .team_keys()
        .unwrap()
        .into_iter()
        .find(|(_, id)| *id == team_id)
        .expect("his team in the copy");
    let before = store.team(&project, &team_id).unwrap();
    println!(
        "copy at open: planningStopped {} lastError {}",
        before["planningStopped"], before["manager"]["lastError"]
    );
    assert!(
        before["manager"]["lastError"].is_null(),
        "his Manager is refused on open: {}",
        before["manager"]["lastError"]
    );
    store
        .execute(
            &project,
            &Request {
                request_id: "elroy-hello-copy".into(),
                team_id: Some(team_id.clone()),
                revision: before["revision"].as_u64(),
                command: json!({"kind":"message","to":"team","text":"Hello"}),
            },
            1,
        )
        .unwrap();
    let after = store.team(&project, &team_id).unwrap();
    println!(
        "after Hello: planningStopped {} lastError {}",
        after["planningStopped"], after["manager"]["lastError"]
    );
    assert!(after["manager"]["lastError"].is_null());
}

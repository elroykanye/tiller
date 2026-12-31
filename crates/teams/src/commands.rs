use crate::store::{Error, Result, id, lane};
use crate::{LaneSpec, TeamSpec, text};
use serde_json::{Value, json};

fn invalid(s: &str) -> Error {
    Error::Invalid(s.into())
}
fn conflict(s: &str) -> Error {
    Error::Conflict(s.into())
}
fn check_expected(current: &Value, changes: &Value, expected: Option<&Value>) -> Result<()> {
    let Some(expected) = expected else {
        return Ok(());
    };
    let changes = changes
        .as_object()
        .ok_or_else(|| invalid("Invalid settings changes"))?;
    let expected = expected
        .as_object()
        .ok_or_else(|| invalid("Invalid settings baseline"))?;
    if changes.len() != expected.len() || changes.keys().any(|key| !expected.contains_key(key)) {
        return Err(invalid(
            "Settings baseline does not match the changed fields",
        ));
    }
    if expected.iter().any(|(key, value)| &current[key] != value) {
        return Err(conflict(
            "Team settings changed elsewhere; review the current values before saving",
        ));
    }
    Ok(())
}
fn field<'a>(v: &'a Value, key: &str, limit: usize) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| text(s, limit))
        .ok_or_else(|| invalid(&format!("Invalid {key}")))
}
fn project_fields(v: &Value, keys: &[&str]) -> Value {
    Value::Object(keys.iter().map(|&k| (k.to_owned(), v[k].clone())).collect())
}
const OPTIONS: &[&str] = &["name", "managerModel", "source", "jobs", "rules", "limits"];
const LANE_OPTIONS: &[&str] = &[
    "name",
    "model",
    "scope",
    "projectId",
    "environment",
    "dockerImage",
    "mode",
    "dailyTokens",
    "deadline",
    "showStatus",
];
pub fn spec(team: &Value) -> Result<TeamSpec> {
    let mut v = project_fields(team, OPTIONS);
    v["lanes"] = Value::Array(
        team["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|l| project_fields(l, LANE_OPTIONS))
            .collect(),
    );
    let spec: TeamSpec = serde_json::from_value(v)?;
    spec.validate().map_err(Error::Invalid)?;
    Ok(spec)
}
fn patch(v: &mut Value, changes: &Value, allowed: &[&str]) -> Result<()> {
    for (k, val) in changes
        .as_object()
        .ok_or_else(|| invalid("Expected changes"))?
    {
        if !allowed.contains(&k.as_str()) {
            return Err(invalid("Unknown configuration field"));
        }
        v[k] = val.clone();
    }
    Ok(())
}
pub(crate) fn find<'a>(team: &'a mut Value, key: &str, id: &str) -> Result<&'a mut Value> {
    team[key]
        .as_array_mut()
        .into_iter()
        .flatten()
        .find(|l| l["id"] == id)
        .ok_or_else(|| Error::Missing(format!("{key} entry not found")))
}
pub(crate) fn decision_target(team: &mut Value, command: &Value) -> Result<Value> {
    let lane = find(team, "lanes", field(command, "laneId", 128)?)?;
    let mut before =
        json!({"laneName":lane["name"],"laneState":lane["state"],"laneTask":lane["taskId"]});
    match command["kind"].as_str() {
        Some("move_task") => {
            let task = find(team, "tasks", field(command, "taskId", 128)?)?;
            before["task"] = json!({"state":task["state"],"laneId":task["laneId"],"claim":task["claim"],"pendingLaneId":task["pendingLaneId"],"title":task["title"]});
        }
        Some("pause_lane") => {}
        _ => return Err(invalid("Unknown decision operation")),
    }
    Ok(before)
}
fn reset_plan(team: &mut Value) {
    team["planningStopped"] = json!(false);
    team["planGeneration"] = json!(team["planGeneration"].as_u64().unwrap_or(0) + 1);
    let state = if team["source"]["kind"] == "conversation" {
        "active"
    } else {
        "planning"
    };
    if team["state"] == "paused" {
        team["beforePause"] = json!(state);
    } else {
        team["state"] = json!(state);
    }
    if team["manager"].is_object() {
        team["manager"]["lastError"] = Value::Null;
    }
}
fn unapproved_plan(team: &Value) -> bool {
    let state = if team["state"] == "paused" {
        &team["beforePause"]
    } else {
        &team["state"]
    };
    matches!(state.as_str(), Some("planning" | "awaiting_approval"))
}
fn provider_id(provider: &str) -> &str {
    match provider {
        "GPT" => "openai-codex",
        "Claude" => "claude-code-cli",
        other => other,
    }
}

fn has_work(l: &Value) -> bool {
    l["mailSlot"].is_object()
        || !l["taskId"].is_null()
        || matches!(l["state"].as_str(), Some("running" | "pausing"))
}
fn expire_lane_commands(team: &mut Value, lane: &str, at: &str) -> Result<()> {
    let mut affected = Vec::new();
    for item in team["inbox"].as_array_mut().unwrap() {
        if item["laneId"] == lane
            && item["approvedCommand"].is_object()
            && item["consumedEntryId"].is_null()
            && (item["status"] == "pending" || item["answer"] == "allow")
            && item["status"] != "expired"
        {
            item["status"] = json!("expired");
            item["expiredAt"] = json!(at);
            item["expiredReason"] = json!("Lane execution environment changed");
            affected.push(item["taskId"].clone());
        }
    }
    let pending = team["inbox"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["laneId"] == lane && i["status"] == "pending")
        .map(|i| i["taskId"].clone())
        .collect::<Vec<_>>();
    for task in team["tasks"].as_array_mut().unwrap() {
        if task["waitingForDecision"] == true
            && affected.contains(&task["id"])
            && !pending.contains(&task["id"])
        {
            task["waitingForDecision"] = json!(false);
            task["progress"] = json!(
                "The lane environment changed. Requeue the task to request fresh command approval."
            );
        }
    }
    let lane = find(team, "lanes", lane)?;
    if pending.is_empty() && lane["state"] == "needs_you" {
        lane["state"] = json!("idle");
    }
    Ok(())
}

fn remove_lane(team: &mut Value, lane_id: &str, at: &str) -> Result<()> {
    let lane = find(team, "lanes", lane_id)?;
    if has_work(lane) {
        return Err(conflict(
            "Move or finish the current task before removing the lane",
        ));
    }
    let archived = json!({"id":lane_id,"name":lane["name"],"session":lane["session"],"previousSessions":lane["previousSessions"].as_array().cloned().unwrap_or_default(),"removedAt":at});
    team.as_object_mut()
        .unwrap()
        .entry("removedLanes")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .unwrap()
        .push(archived);
    team["lanes"]
        .as_array_mut()
        .unwrap()
        .retain(|l| l["id"] != lane_id);
    for task in team["tasks"].as_array_mut().unwrap() {
        if task["pendingLaneId"] == lane_id {
            // Finish the in-flight handover into the backlog.
            task["pendingLaneId"] = Value::Null;
        }
        if task["laneId"] != lane_id {
            continue;
        }
        if matches!(
            task["state"].as_str(),
            Some("complete" | "ready_for_review")
        ) {
            continue;
        }
        task["laneId"] = Value::Null;
        task["waitingForDecision"] = json!(false);
        if task["state"] == "queued" {
            task["state"] = json!("backlog");
        }
    }
    for item in team["inbox"].as_array_mut().unwrap() {
        if item["status"] == "pending"
            && (item["laneId"] == lane_id || item["command"]["laneId"] == lane_id)
        {
            item["status"] = json!("expired");
            item["expiredAt"] = json!(at);
        }
    }
    if unapproved_plan(team) {
        reset_plan(team);
    }
    Ok(())
}
fn pause(l: &mut Value) {
    if l["state"] != "stopped" {
        l["state"] = json!(if has_work(l) { "pausing" } else { "paused" })
    }
}
fn remember_unbound_setup_error(l: &mut Value) {
    if l["state"] == "interrupted"
        && l["session"].is_null()
        && l["taskId"].is_null()
        && l["mailSlot"].is_null()
        && l["setupError"].is_null()
        && l["status"]
            .as_str()
            .is_some_and(|status| !status.is_empty())
    {
        l["setupError"] = l["status"].clone();
    }
}
fn resume(l: &mut Value) -> Result<()> {
    if crate::budget_exhausted(&l["budget"]) {
        return Err(conflict("Lane token budget exhausted"));
    }
    if l["state"] == "needs_you" {
        return Err(conflict("Resolve the outstanding decision first"));
    }
    remember_unbound_setup_error(l);
    l["state"] = json!(if l["taskId"].is_null() {
        "idle"
    } else {
        "running"
    });
    Ok(())
}
pub(crate) fn note(
    team: &mut Value,
    from: &str,
    to: &str,
    body: &str,
    at: &str,
    task: Option<&str>,
) -> String {
    let key = id();
    team["channel"].as_array_mut().unwrap().push(
        json!({"id":key,"from":from,"to":to,"text":body,"at":at,"taskId":task,"entryId":null}),
    );
    key
}
pub(crate) fn apply(
    team: &mut Value,
    c: &Value,
    ms: i64,
    at: &str,
) -> Result<(&'static str, String)> {
    let tid = field(team, "id", 128)?.to_owned();
    let kind = field(c, "kind", 64)?;
    if kind == "resume_team" && crate::budget_exhausted(&team["budget"]) {
        return Err(conflict("Raise the daily budget before resuming the team"));
    }
    match kind {
        "create" => Ok(("team", tid)),
        "save_template" => {
            field(c, "name", 128)?;
            Ok(("template", id()))
        }
        "retry_plan" => {
            if !matches!(
                team["state"].as_str(),
                Some("planning" | "awaiting_approval")
            ) {
                return Err(conflict("Only an unapproved plan can be requested again"));
            }
            reset_plan(team);
            Ok(("plan", tid))
        }
        "configure" => {
            check_expected(team, &c["changes"], c.get("expected"))?;
            let changes_source = c["changes"]
                .get("source")
                .is_some_and(|v| v != &team["source"]);
            let changes_manager = c["changes"]
                .get("managerModel")
                .is_some_and(|v| v != &team["managerModel"]);
            let planning = unapproved_plan(team);
            if changes_source && !planning {
                return Err(conflict("Changing the source requires a new team plan"));
            }
            patch(team, &c["changes"], OPTIONS)?;
            if planning && (changes_source || changes_manager) {
                reset_plan(team);
            }
            let cfg = spec(team)?;
            if c["changes"].get("rules").is_some() {
                let rules = team["rules"].clone();
                let mut expired = std::collections::HashSet::new();
                for action in team
                    .get_mut("pullActions")
                    .and_then(Value::as_array_mut)
                    .into_iter()
                    .flatten()
                {
                    if matches!(
                        action["status"].as_str(),
                        Some("awaiting_approval" | "ready")
                    ) && action["rule"]
                        .as_str()
                        .is_some_and(|r| rules[r] != action["authority"])
                    {
                        action["status"] = json!("expired");
                        if let Some(id) = action["decisionId"].as_str() {
                            expired.insert(id.to_owned());
                        }
                    }
                }
                for item in team["inbox"].as_array_mut().unwrap() {
                    if item["id"].as_str().is_some_and(|id| expired.contains(id))
                        && item["status"] == "pending"
                    {
                        item["status"] = json!("expired");
                        item["expiredAt"] = json!(at);
                        item["expiredReason"] = json!("Team publication authority changed");
                    }
                }
            }
            team["budget"]["limit"] = json!(cfg.limits.daily_tokens);
            Ok(("team", tid))
        }
        "approve_plan" => {
            if !(team["state"] == "awaiting_approval"
                || (team["source"]["kind"] == "conversation"
                    && team["state"] == "active"
                    && team["plan"]["approved"] == false))
                || !c["planRevision"].is_u64()
                || team["plan"]["revision"] != c["planRevision"]
            {
                return Err(conflict("Plan revision is not awaiting approval"));
            }
            let proposed = team["plan"]["proposedTasks"]
                .as_array()
                .cloned()
                .ok_or_else(|| conflict("Missing plan tasks"))?;
            let tasks = team["tasks"].as_array_mut().unwrap();
            for task in proposed {
                if !task["sourceRef"].is_null()
                    && tasks.iter().any(|t| t["sourceRef"] == task["sourceRef"])
                {
                    return Err(conflict("A plan task is already in the backlog"));
                }
                tasks.push(task);
            }
            team["plan"]["approved"] = json!(true);
            team["state"] = json!("active");
            Ok(("plan", tid))
        }
        "add_lane" => {
            let s: LaneSpec = serde_json::from_value(c["spec"].clone())?;
            s.validate().map_err(Error::Invalid)?;
            let mut l = lane(&s, ms, team["limits"]["timezone"].as_str().unwrap())?;
            if let Some(session) = c.get("chatSession") {
                let session = session
                    .as_str()
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .ok_or_else(|| invalid("Choose a valid Pi chat"))?;
                if s.environment != crate::Environment::Project {
                    return Err(invalid(
                        "An existing project chat joins a lane in its current folder",
                    ));
                }
                l["nextSessionId"] = json!(session.to_string());
            }
            let key = l["id"].as_str().unwrap().to_owned();
            team["lanes"].as_array_mut().unwrap().push(l);
            spec(team)?;
            if unapproved_plan(team) {
                reset_plan(team);
            }
            Ok(("lane", key))
        }
        "edit_lane" | "remove_lane" | "pause_lane" | "resume_lane" | "stop_lane"
        | "handover_lane" => {
            let key = field(c, "laneId", 128)?;
            let active = team["state"] == "active";
            let l = find(team, "lanes", key)?;
            match kind {
                "edit_lane" => {
                    check_expected(l, &c["changes"], c.get("expected"))?;
                    if has_work(l)
                        && ["environment", "dockerImage", "model", "scope", "projectId"]
                            .iter()
                            .any(|k| c["changes"].get(k).is_some())
                    {
                        return Err(conflict(
                            "Hand over or finish the current task before changing its execution settings",
                        ));
                    }
                    let changes_plan = ["name", "scope", "projectId"]
                        .iter()
                        .any(|k| c["changes"].get(*k).is_some_and(|v| v != &l[*k]));
                    let command_context_changed = ["environment", "dockerImage", "projectId"]
                        .iter()
                        .any(|k| c["changes"].get(*k).is_some_and(|v| v != &l[*k]));
                    if ["environment", "projectId"].iter().any(|key| {
                        c["changes"]
                            .get(*key)
                            .is_some_and(|value| value != &l[*key])
                    }) {
                        // Older records did not separately identify a setup failure.
                        // Preserve its text until the replacement session really binds.
                        remember_unbound_setup_error(l);
                        if !l["session"].is_null() {
                            let previous = l["session"].take();
                            l.as_object_mut()
                                .unwrap()
                                .entry("previousSessions")
                                .or_insert_with(|| json!([]))
                                .as_array_mut()
                                .unwrap()
                                .push(previous);
                        }
                        l["nextSessionId"] = json!(id());
                        l["rebind"] = json!(true);
                    }
                    if (c["changes"].get("mode").is_some() && !has_work(l))
                        || c["changes"].get("dockerImage").is_some()
                    {
                        l["rebind"] = json!(true);
                    }
                    patch(l, &c["changes"], LANE_OPTIONS)?;
                    l["budget"]["limit"] = l["dailyTokens"].clone();
                    if command_context_changed {
                        expire_lane_commands(team, key, at)?;
                    }
                    spec(team)?;
                    if changes_plan && unapproved_plan(team) {
                        reset_plan(team);
                    }
                }
                "remove_lane" => remove_lane(team, key, at)?,
                "pause_lane" => pause(l),
                "resume_lane" => {
                    if !active {
                        return Err(conflict("Resume the team and approve its plan first"));
                    }
                    resume(l)?;
                }
                _ => {
                    l["beforeTeamStop"] = Value::Null;
                    request_stop(l, kind == "handover_lane");
                }
            }
            Ok(("lane", key.into()))
        }
        "pause_team" | "resume_team" | "stop_team" | "stop_provider" | "handover_team" => {
            if kind == "resume_team" && team["state"] == "stopped" {
                resume_stopped_team(team)?;
                return Ok(("team", tid));
            }
            if kind == "resume_team" && team["state"] != "paused" {
                return Err(conflict("Only a paused or stopped team can resume"));
            }
            if kind == "pause_team"
                && !matches!(
                    team["state"].as_str(),
                    Some("active" | "planning" | "awaiting_approval")
                )
            {
                return Err(conflict("This team cannot pause"));
            }
            if kind == "pause_team" {
                team["beforePause"] = team["state"].clone();
            }
            let stopping_team = kind == "stop_team" && team["state"] != "stopped";
            if stopping_team {
                team["beforeStop"] = if team["state"] == "paused" {
                    team["beforePause"].clone()
                } else {
                    team["state"].clone()
                };
            }

            let provider = if kind == "stop_provider" {
                Some(field(c, "provider", 128)?)
            } else {
                None
            };
            for l in team["lanes"].as_array_mut().unwrap() {
                if provider.is_some_and(|requested| {
                    let configured = l["model"]["provider"].as_str();
                    let effective = if has_work(l) {
                        l["session"]["model"]["provider"].as_str().or(configured)
                    } else {
                        configured
                    };
                    effective.map(provider_id) != Some(provider_id(requested))
                }) {
                    continue;
                }
                match kind {
                    "pause_team"
                        if matches!(l["state"].as_str(), Some("queued" | "running" | "idle")) =>
                    {
                        l["teamPause"] = json!(true);
                        pause(l);
                    }
                    "pause_team" => {}
                    "resume_team" => {
                        if l["teamPause"] == true
                            && matches!(l["state"].as_str(), Some("paused" | "pausing"))
                        {
                            if !crate::budget_exhausted(&l["budget"]) {
                                resume(l)?;
                            }
                            l["teamPause"] = Value::Null;
                        }
                    }
                    "stop_team" => {
                        if stopping_team
                            && l["stopRequested"].is_null()
                            && (l["teamPause"] == true
                                || matches!(
                                    l["state"].as_str(),
                                    Some("idle" | "queued" | "running")
                                ))
                        {
                            l["beforeTeamStop"] = json!({"taskId":l["taskId"]});
                        }
                        request_stop(l, false);
                    }
                    _ => {
                        l["beforeTeamStop"] = Value::Null;
                        request_stop(l, kind == "handover_team");
                    }
                }
            }
            match kind {
                "pause_team" => team["state"] = json!("paused"),
                "resume_team" => {
                    team["state"] = team["beforePause"]
                        .as_str()
                        .map_or(json!("active"), |v| json!(v));
                    team["beforePause"] = Value::Null;
                }
                "stop_team" | "handover_team" => team["state"] = json!("stopped"),
                _ => {}
            }
            Ok(("team", tid))
        }
        "delete_team" => {
            if team["lanes"].as_array().unwrap().iter().any(has_work) {
                return Err(conflict(
                    "Finish or hand over active tasks before deleting a team",
                ));
            }
            Ok(("deleted", tid))
        }
        "add_task" => {
            let title = field(c, "title", 8000)?;
            if !c["visualEvidenceRequired"].is_null() && !c["visualEvidenceRequired"].is_boolean() {
                return Err(invalid("Visual evidence setting must be true or false"));
            }
            let key = id();
            if !c["sourceRef"].is_null()
                && team["tasks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["sourceRef"] == c["sourceRef"])
            {
                return Err(conflict("Task source is already in this team"));
            }
            team["tasks"].as_array_mut().unwrap().push(json!({"id":key,"operatorOrigin":format!("team-task:{key}"),"title":title,"sourceRef":c["sourceRef"],"visualEvidenceRequired":c["visualEvidenceRequired"].as_bool().unwrap_or(false),"laneId":null,"state":"backlog","checkpoint":null}));
            Ok(("task", key))
        }
        "review_task" => {
            let team_lane_ids: std::collections::HashSet<String> = team["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|l| l["id"].as_str().map(str::to_owned))
                .collect();
            let key = field(c, "taskId", 128)?;
            let task = find(team, "tasks", key)?;
            if task["state"] != "ready_for_review" {
                return Err(conflict("Task is not awaiting review"));
            }
            let accepted = c["accepted"]
                .as_bool()
                .ok_or_else(|| invalid("Choose accept or return"))?;
            if let Some(expected) = c.get("entryId")
                && (!expected.is_string() || expected != &task["checkpoint"]["entryId"])
            {
                return Err(conflict(
                    "A newer checkpoint is awaiting review. Open that checkpoint before answering.",
                ));
            }
            let note = match c.get("note") {
                None | Some(Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_str()
                        .filter(|s| !s.trim().is_empty() && s.len() <= 4000)
                        .ok_or_else(|| invalid("Enter a review note of up to 4000 bytes"))?,
                ),
            };
            // Preserve which Pi entry the operator saw even if another assignment
            // later replaces the task's current checkpoint.
            let review = json!({"at":at,"accepted":accepted,"note":note,"entryId":task["checkpoint"]["entryId"],
                "sessionId":task["checkpoint"]["sessionId"],"claim":task["checkpoint"]["claim"],
                "commit":task["checkpoint"]["commit"],"laneId":task["laneId"]});
            task.as_object_mut()
                .unwrap()
                .entry("reviews")
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .unwrap()
                .push(review);
            if !accepted
                && !task["laneId"]
                    .as_str()
                    .is_some_and(|id| team_lane_ids.contains(id))
            {
                task["laneId"] = Value::Null;
            }
            task["state"] = json!(if accepted {
                "complete"
            } else if task["laneId"].is_null() {
                "backlog"
            } else {
                "queued"
            });
            task["progress"] = json!(if accepted {
                "Accepted by operator"
            } else {
                "Returned by operator for further work"
            });
            let reviewed_entry = task["checkpoint"]["entryId"].clone();
            for item in team["inbox"]
                .as_array_mut()
                .into_iter()
                .flatten()
                .filter(|item| {
                    item["kind"] == "task_review"
                        && item["taskId"] == key
                        && item["checkpointEntryId"] == reviewed_entry
                        && item["status"] == "pending"
                })
            {
                item["status"] = json!("expired");
            }
            Ok(("task", key.to_owned()))
        }
        "retry_task" => {
            let key = field(c, "taskId", 128)?;
            let interrupted = c
                .get("interruptedClaim")
                .map(|_| field(c, "interruptedClaim", 128))
                .transpose()?;
            let entry = c
                .get("checkpointEntryId")
                .map(|_| field(c, "checkpointEntryId", 128))
                .transpose()?;
            if !crate::runtime::ready_for_dispatch(team) {
                return Err(conflict(
                    "Resume the approved team before retrying this task",
                ));
            }
            let task = find(team, "tasks", key)?;
            if task["unknownClaim"].is_string() {
                return Err(conflict(
                    "The previous lane outcome is unknown. Inspect its session before retrying.",
                ));
            }
            let expired = task["state"] == "blocked" && task["editApproval"]["reason"] == "expired";
            let same_attempt = match (task["interruptedClaim"].as_str(), interrupted, entry) {
                (Some(old), Some(asked), None) => old == asked,
                (None, None, Some(asked)) => {
                    task["checkpoint"]["entryId"]
                        .as_str()
                        .or_else(|| task["lastReceivedEntryId"].as_str())
                        == Some(asked)
                }
                _ => false,
            };
            let saved_without_report = task["state"] == "blocked"
                && task["report"].is_null()
                && task["checkpoint"]["entryId"].is_string()
                && task["changes"]["files"]
                    .as_u64()
                    .is_some_and(|count| count > 0);
            if (!expired && !saved_without_report && task["state"] != "stopped")
                || !same_attempt
                || task["waitingForDecision"] == true
                || task["handoverRequested"] == true
                || !task["claim"].is_null()
            {
                return Err(conflict("This task is no longer waiting to be retried"));
            }
            let lane_id = task["laneId"]
                .as_str()
                .ok_or_else(|| conflict("The task has no assigned lane"))?
                .to_owned();
            let lane = find(team, "lanes", &lane_id)?;
            if lane["state"] == "stopped" || lane["state"] == "interrupted" {
                if has_work(lane) {
                    return Err(conflict(
                        "Wait for the lane to finish stopping before retrying",
                    ));
                }
                resume(lane)?;
            }
            let task = find(team, "tasks", key)?;
            task["state"] = json!("queued");
            task["progress"] = json!(if expired {
                "Queued to request fresh edit approval."
            } else {
                "Queued to retry on the same lane."
            });
            Ok(("task", key.into()))
        }
        "move_task" => {
            let key = field(c, "taskId", 128)?;
            if let Some(to) = c["laneId"].as_str() {
                find(team, "lanes", to)?;
            } else if !c["laneId"].is_null() {
                return Err(invalid("Invalid destination lane"));
            }
            let has_team_plan = team["plan"]["entryId"].is_string();
            let task = find(team, "tasks", key)?;
            if task["unknownClaim"].is_string() {
                return Err(conflict(
                    "The previous lane outcome is unknown. Inspect its session before moving the task.",
                ));
            }
            if task["state"] == "running" {
                task["pendingLaneId"] = c["laneId"].clone();
                task["handoverRequested"] = json!(true);
            } else if matches!(
                task["state"].as_str(),
                Some("backlog" | "queued" | "stopped" | "blocked")
            ) {
                if task["waitingForDecision"] == true {
                    return Err(conflict(
                        "Resolve the outstanding decision before reassigning this task",
                    ));
                }
                // Older operator-created tasks have no plan entry. Bind their
                // first authorized assignment to their durable task identity.
                if !c["laneId"].is_null()
                    && !has_team_plan
                    && !task["planEntryId"].is_string()
                    && !task["operatorOrigin"].is_string()
                {
                    task["operatorOrigin"] = json!(format!("team-task:{key}"));
                }
                task["laneId"] = c["laneId"].clone();
                task["state"] = json!(if c["laneId"].is_null() {
                    "backlog"
                } else {
                    "queued"
                });
            } else {
                return Err(conflict("Task cannot move in this state"));
            }
            Ok(("task", key.into()))
        }
        "message" => {
            let to = field(c, "to", 128)?;
            if to != "team" && to != team["manager"]["id"].as_str().unwrap_or("manager") {
                find(team, "lanes", to)?;
            } else if team["manager"].is_object() {
                // A message from you is the request to try the Manager again: a stored start error never refuses it. Only a
                // start that fails after this message records a new one (Elroy, 8 Dec).
                team["manager"]["lastError"] = Value::Null;
            }
            Ok((
                "channel",
                note(team, "human", to, field(c, "text", 8000)?, at, None),
            ))
        }
        "reopen_pull" => {
            let key = field(c, "actionId", 128)?;
            let action = find(team, "pullActions", key)?.clone();
            if team["state"] != "active"
                || !matches!(action["status"].as_str(), Some("denied" | "expired"))
                || !action["sentAt"].is_null()
            {
                return Err(conflict(
                    "Only a previously denied or expired, unsent proposal can be reopened on an active team",
                ));
            }
            let authority = team["rules"][field(&action, "rule", 32)?].clone();
            if !matches!(authority.as_str(), Some("ask" | "manager")) {
                return Err(conflict("Current team rules forbid this action"));
            }
            let task = find(team, "tasks", field(&action, "taskId", 128)?)?;
            if !matches!(
                task["state"].as_str(),
                Some("ready_for_review" | "complete")
            ) || task["checkpoint"]["entryId"] != action["input"]["entryId"]
                || task["checkpoint"]["commit"] != action["input"]["branch"]["head"]
            {
                return Err(conflict(
                    "The task changed. Request a proposal for the new checkpoint.",
                ));
            }
            let decision = if authority == "ask" || action["rule"] == "merge" {
                let prior = team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .rev()
                    .find(|i| i["pullActionId"] == key);
                let new_id = id();
                let item = json!({"id":new_id,"kind":action["rule"],"sessionId":team["manager"]["id"],"entryId":action["entryId"],
                    "taskId":action["taskId"],"laneId":null,"pullActionId":key,"pullInput":action["input"],"at":at,
                    "status":"pending","title":"Reconsider the pull request operation","proposed":action["input"].to_string(),
                    "tried":prior.map(|i|&i["tried"]).unwrap_or(&Value::Null).as_str().unwrap_or("The earlier proposal expired before dispatch."),
                    "recommendation":prior.and_then(|i|i["recommendation"].as_str()).unwrap_or("Review the exact operation before allowing it."),
                    "choices":[{"id":"allow","label":"Allow once"},{"id":"deny","label":"Deny"}]});
                team["inbox"].as_array_mut().unwrap().push(item);
                Some(new_id)
            } else {
                let manager = field(&team["manager"], "id", 128)?.to_owned();
                note(
                    team,
                    "human",
                    &manager,
                    &format!(
                        "I reopened pull action {key}. Continue it with team_pull using its saved id."
                    ),
                    at,
                    action["taskId"].as_str(),
                );
                None
            };
            let record = find(team, "pullActions", key)?;
            record["status"] = json!(if decision.is_some() {
                "awaiting_approval"
            } else {
                "ready"
            });
            record["authority"] = authority;
            record["decisionId"] = json!(decision);
            record["reopenedAt"] = json!(at);
            Ok(("task", field(&action, "taskId", 128)?.to_owned()))
        }
        "answer" => {
            let key = field(c, "itemId", 128)?;
            let choice = field(c, "choiceId", 128)?;
            if let Some(item) = team["inbox"].as_array().into_iter().flatten()
                .find(|item| item["id"] == key && item["kind"] == "premium_review")
            {
                let current = team["tasks"].as_array().into_iter().flatten().any(|task| {
                    task["id"] == item["taskId"] && task["state"] == "ready_for_review"
                        && task["checkpoint"]["entryId"] == item["checkpointEntryId"]
                        && task["checkpoint"]["commit"] == item["reviewHead"]
                        && task["checkpoint"] == item["checkpointSnapshot"]
                        && task["sourceRef"].as_str().filter(|value| !value.is_empty())
                            .unwrap_or_else(|| task["id"].as_str().unwrap_or("")) == item["reviewTicket"].as_str().unwrap_or("")
                });
                if !current { return Err(conflict("The review checkpoint changed. Request a new decision.")); }
            }
            let budget_change = {
                let item = team["inbox"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|item| item["id"] == key)
                    .ok_or_else(|| conflict("Decision is unavailable"))?;
                if item["kind"] == "budget" && choice != "keep_paused" {
                    let new_limit = item["choices"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|row| row["id"] == choice)
                        .and_then(|row| row["limit"].as_u64())
                        .ok_or_else(|| conflict("Choose a proposed budget"))?;
                    let lane_id = item["laneId"].as_str().map(str::to_owned);
                    let budget = if let Some(lane_id) = lane_id.as_deref() {
                        let lane = team["lanes"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .find(|lane| lane["id"] == lane_id)
                            .filter(|lane| {
                                matches!(lane["state"].as_str(), Some("paused" | "pausing"))
                            })
                            .ok_or_else(|| conflict("The lane is no longer paused"))?;
                        &lane["budget"]
                    } else {
                        if team["state"] != "paused" {
                            return Err(conflict("The team is no longer paused"));
                        }
                        &team["budget"]
                    };
                    if budget["day"] != item["budgetDay"]
                        || budget["limit"] != item["previousLimit"]
                        || budget["used"].as_u64().is_none_or(|used| used >= new_limit)
                        || budget["limit"]
                            .as_u64()
                            .is_none_or(|limit| limit >= new_limit)
                    {
                        return Err(conflict(
                            "This budget decision is out of date. Review the team or lane limit in settings, or turn it off, then resume the team or lane.",
                        ));
                    }
                    Some((lane_id, new_limit))
                } else {
                    None
                }
            };
            let item = find(team, "inbox", key)?;
            if item["status"] != "pending"
                || !item["choices"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|x| x["id"] == choice)
            {
                return Err(conflict("Decision or choice is stale"));
            }
            item["status"] = json!("answered");
            item["answer"] = json!(choice);
            if !c["note"].is_null() && !c["note"].as_str().is_some_and(|n| n.len() <= 8000) {
                return Err(invalid("Invalid decision note"));
            }
            item["answerNote"] = c["note"].clone();
            if item["kind"] == "premium_review" {
                return Ok(("inbox", key.into()));
            }
            let is_budget = item["kind"] == "budget";
            if let Some((lane_id, limit)) = budget_change {
                if let Some(lane_id) = lane_id {
                    let active = team["state"] == "active";
                    let lane = find(team, "lanes", &lane_id)?;
                    lane["budget"]["limit"] = json!(limit);
                    lane["dailyTokens"] = json!(limit);
                    if active {
                        resume(lane)?;
                    }
                } else {
                    team["budget"]["limit"] = json!(limit);
                    team["limits"]["dailyTokens"] = json!(limit);
                    apply(team, &json!({"kind":"resume_team"}), ms, at)?;
                }
                return Ok(("inbox", key.into()));
            }
            if is_budget {
                return Ok(("inbox", key.into()));
            }
            if item["kind"] == "task_review" {
                let review = json!({"kind":"review_task","taskId":item["taskId"],"entryId":item["checkpointEntryId"],
                    "accepted":choice=="accept","note":c["note"]});
                apply(team, &review, ms, at)?;
                return Ok(("inbox", key.into()));
            }
            if let Some(pull_id) = item["pullActionId"].as_str().map(str::to_owned) {
                let action = find(team, "pullActions", &pull_id)?;
                if action["status"] != "awaiting_approval" || action["decisionId"] != key {
                    return Err(conflict("The pull action is no longer waiting"));
                }
                action["status"] = json!(if choice == "allow" { "ready" } else { "denied" });
                return Ok(("inbox", key.into()));
            }
            let intent = item["command"].clone();
            let before = item["before"].clone();
            let rule = item["kind"].clone();
            let task_id = item["taskId"].as_str().map(str::to_owned);
            let lane = item["laneId"].as_str().map(str::to_owned);
            if !intent.is_null() && choice == "allow" {
                if team["state"] != "active"
                    || rule.as_str().is_none_or(|k| team["rules"][k] != "ask")
                    || before != decision_target(team, &intent)?
                {
                    return Err(conflict(
                        "The proposed action or its authority changed. Request a new decision",
                    ));
                }
                apply(team, &intent, ms, at)?;
            }
            if intent.is_null()
                && let Some(id) = task_id
            {
                let decision_ids = find(team, "tasks", &id)?["decisionIds"].clone();
                let group = team["inbox"].as_array().unwrap().iter().filter(|i| {
                    i["taskId"] == id
                        && decision_ids
                            .as_array()
                            .is_none_or(|ids| ids.contains(&i["id"]))
                });
                let pending = group.clone().any(|i| i["status"] == "pending");
                let allowed = choice == "allow"
                    && (decision_ids.is_null()
                        || group
                            .clone()
                            .all(|i| i["answer"] == "allow" && i["status"] == "answered"));
                let task = find(team, "tasks", &id)?;
                if task["waitingForDecision"] == true && !pending {
                    task["waitingForDecision"] = json!(false);
                    let may_queue = allowed && !task["unknownClaim"].is_string();
                    task["state"] = json!(if may_queue { "queued" } else { "blocked" });
                    task["progress"] = json!(if may_queue {
                        "Operator answered. Queued to continue."
                    } else if task["unknownClaim"].is_string() {
                        "The previous lane outcome is unknown. Inspect its session before continuing."
                    } else {
                        "An approval was denied or expired. Review the task before requeuing."
                    });
                }
            }
            if let Some(lane) = lane
                && !team["inbox"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|i| i["laneId"] == lane && i["status"] == "pending")
            {
                let l = find(team, "lanes", &lane)?;
                if l["state"] == "needs_you" {
                    l["state"] = json!(if l["taskId"].is_null() {
                        "idle"
                    } else {
                        "running"
                    })
                }
            }
            Ok(("inbox", key.into()))
        }
        _ => Err(invalid("Unknown team command")),
    }
}
fn resume_stopped_team(team: &mut Value) -> Result<()> {
    let lanes = team["lanes"].as_array_mut().unwrap();
    if lanes.iter().any(|lane| lane["stopRequested"].is_string()) {
        return Err(conflict("Wait for the lanes to stop before resuming"));
    }
    let mut interrupted = std::collections::HashSet::new();
    for lane in lanes {
        let before = lane["beforeTeamStop"].take();
        if before.is_object() && lane["state"] == "stopped" {
            lane["state"] = json!("idle");
            lane["teamPause"] = Value::Null;
            if let Some(task) = before["taskId"].as_str() {
                interrupted.insert(task.to_owned());
            }
        }
    }
    for task in team["tasks"].as_array_mut().unwrap() {
        if task["state"] == "stopped"
            && task["waitingForDecision"] != true
            && task["id"]
                .as_str()
                .is_some_and(|id| interrupted.contains(id))
        {
            task["state"] = json!("queued");
            task["progress"] = json!("Queued to continue after stopping");
        }
    }
    let previous = team["beforeStop"].take();
    team["state"] = match previous.as_str() {
        Some(state @ ("active" | "planning" | "awaiting_approval")) => json!(state),
        _ if team["plan"]["approved"] == false => json!("awaiting_approval"),
        _ if team["plan"]["approved"] == true || team["source"]["kind"] == "conversation" => {
            json!("active")
        }
        _ => json!("planning"),
    };
    team["beforePause"] = Value::Null;
    Ok(())
}

fn request_stop(l: &mut Value, handover: bool) {
    if has_work(l) {
        l["stopRequested"] = json!(if handover { "handover" } else { "immediate" });
        l["state"] = json!("pausing");
    } else {
        l["state"] = json!("stopped");
    }
}

#[cfg(test)]
mod decision_tests {
    use super::*;

    #[test]
    fn resuming_an_old_unbound_setup_keeps_the_error_until_binding() {
        let mut lane = json!({"state":"interrupted","session":null,"taskId":null,"mailSlot":null,
            "status":"Setup failed.","budget":{"used":0,"limit":0}});
        resume(&mut lane).unwrap();
        assert_eq!(lane["state"], "idle");
        assert_eq!(lane["status"], "Setup failed.");
        assert_eq!(lane["setupError"], "Setup failed.");
        let mut active = json!({"state":"interrupted","session":{"id":"old"},"taskId":null,
            "status":"Existing session needs review.","budget":{"used":0,"limit":0}});
        remember_unbound_setup_error(&mut active);
        assert!(active["setupError"].is_null());
    }

    #[test]
    fn assigning_a_legacy_operator_task_records_a_stable_origin() {
        let mut team = json!({"id":"team","state":"active","plan":null,
            "lanes":[{"id":"lane","state":"idle"}],
            "tasks":[{"id":"legacy","laneId":null,"state":"backlog"}]});
        apply(
            &mut team,
            &json!({"kind":"move_task","taskId":"legacy","laneId":"lane"}),
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["operatorOrigin"], "team-task:legacy");
        assert_eq!(team["tasks"][0]["state"], "queued");
        let mut planned = json!({"id":"team","state":"active","plan":{"entryId":"plan"},
            "lanes":[{"id":"lane","state":"idle"}],
            "tasks":[{"id":"planned","laneId":null,"state":"backlog"}]});
        apply(
            &mut planned,
            &json!({"kind":"move_task","taskId":"planned","laneId":"lane"}),
            0,
            "now",
        )
        .unwrap();
        assert!(planned["tasks"][0]["operatorOrigin"].is_null());
    }

    #[test]
    fn task_retry_keeps_assignment_and_requires_the_current_checkpoint() {
        let fixture = json!({"id":"team","state":"active","source":{"kind":"conversation"},
            "lanes":[{"id":"build","state":"idle"},{"id":"review","state":"idle"}],
            "tasks":[{"id":"task","laneId":"build","state":"blocked","checkpoint":{"entryId":"first"},
                      "editApproval":{"reason":"expired","path":"elroy.html"}}]});
        let retry = |entry| json!({"kind":"retry_task","taskId":"task","checkpointEntryId":entry});
        let mut team = fixture.clone();
        assert!(apply(&mut team, &retry("stale"), 0, "now").is_err());
        assert_eq!(team, fixture);
        apply(&mut team, &retry("first"), 0, "now").unwrap();
        assert_eq!(team["tasks"][0]["laneId"], "build");
        assert_eq!(team["tasks"][0]["state"], "queued");
        assert!(team["tasks"][0]["claim"].is_null());
        assert!(apply(&mut team, &retry("first"), 0, "now").is_err());

        let mut pending = fixture.clone();
        pending["tasks"][0]["waitingForDecision"] = json!(true);
        assert!(apply(&mut pending, &retry("first"), 0, "now").is_err());

        let mut stopped = fixture;
        stopped["tasks"][0]["state"] = json!("stopped");
        stopped["tasks"][0]["editApproval"] = Value::Null;
        stopped["tasks"][0]["laneId"] = json!("review");
        apply(&mut stopped, &retry("first"), 0, "now").unwrap();
        assert_eq!(stopped["tasks"][0]["laneId"], "review");
        assert_eq!(stopped["tasks"][0]["state"], "queued");
    }

    #[test]
    fn review_records_the_displayed_checkpoint_and_preserves_previous_rounds() {
        let mut team = json!({"id":"team","lanes":[{"id":"lane"}],"tasks":[{"id":"task","laneId":"lane","state":"ready_for_review","checkpoint":{"entryId":"first","sessionId":"pi","commit":"a"}}]});
        let review = |entry, accepted| json!({"kind":"review_task","taskId":"task","entryId":entry,"accepted":accepted,"note":"Review the heading"});
        assert!(apply(&mut team, &review("stale", true), 0, "one").is_err());
        assert_eq!(team["tasks"][0]["state"], "ready_for_review");
        apply(&mut team, &review("first", false), 0, "two").unwrap();
        team["tasks"][0]["state"] = json!("ready_for_review");
        team["tasks"][0]["checkpoint"] = json!({"entryId":"second","sessionId":"pi","commit":"b"});
        apply(&mut team, &review("second", true), 0, "three").unwrap();
        let task = &team["tasks"][0];
        assert_eq!(task["reviews"][0]["commit"], "a");
        assert_eq!(task["reviews"][0]["accepted"], false);
        assert_eq!(task["reviews"][1]["entryId"], "second");
        assert_eq!(task["state"], "complete");
    }
    #[test]
    fn a_second_answer_cannot_requeue_work_after_a_denial() {
        for answers in [["deny", "allow"], ["allow", "deny"], ["allow", "allow"]] {
            let item = |id| json!({"id":id,"taskId":"task","laneId":"lane","status":"pending","choices":[{"id":"allow"},{"id":"deny"}]});
            let mut team = json!({"id":"team","state":"active","lanes":[{"id":"lane","state":"needs_you"}],
                "tasks":[{"id":"task","state":"blocked","waitingForDecision":true,"decisionIds":["a","b"]}],
                "inbox":[item("a"),item("b")]});
            for (id, choice) in ["a", "b"].into_iter().zip(answers) {
                apply(
                    &mut team,
                    &json!({"kind":"answer","itemId":id,"choiceId":choice}),
                    0,
                    "now",
                )
                .unwrap();
            }
            assert_eq!(
                team["tasks"][0]["state"],
                if answers.contains(&"deny") {
                    "blocked"
                } else {
                    "queued"
                }
            );
            assert_eq!(team["lanes"][0]["state"], "idle");
        }
    }

    #[test]
    fn changing_working_directory_expires_unconsumed_command_grants() {
        let mut team = json!({"lanes":[{"id":"lane","state":"needs_you"}],
            "tasks":[{"id":"task","state":"blocked","waitingForDecision":true}],
            "inbox":[{"laneId":"lane","taskId":"task","status":"pending","approvedCommand":{"command":"example"}},
                     {"laneId":"lane","taskId":"task","status":"answered","answer":"allow","approvedCommand":{"command":"example"}},
                     {"laneId":"lane","taskId":"task","status":"answered","answer":"allow","consumedEntryId":"proof","approvedCommand":{"command":"example"}}]});
        expire_lane_commands(&mut team, "lane", "now").unwrap();
        assert_eq!(team["inbox"][0]["status"], "expired");
        assert_eq!(team["inbox"][1]["status"], "expired");
        assert_eq!(team["inbox"][2]["status"], "answered");
        assert_eq!(team["tasks"][0]["waitingForDecision"], false);
        assert_eq!(team["tasks"][0]["state"], "blocked");
    }
}

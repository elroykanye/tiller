//! Transitions attested by the local Pi adapter. Desktop commands cannot construct these.
use crate::commands::{find, note};
use crate::store::{Error, Result, id};
use crate::{Action, Authority, Model, Rules, budget_day, text};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanTask {
    pub title: String,
    pub lane_id: Option<String>,
    pub source_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub depends_on: Vec<usize>,
    #[serde(default)]
    pub acceptance_criteria: Vec<String>,
    #[serde(default)]
    pub definition_of_done: Vec<String>,
    #[serde(default)]
    pub deadline: Option<String>,
    #[serde(default)]
    pub visual_evidence_required: bool,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum RuntimeEvent {
    PremiumReviewRequested {
        session_id: String,
        entry_id: String,
        task_id: String,
        checkpoint_entry: String,
        head: String,
        checkpoint: Value,
        ticket: String,
        models: Vec<Model>,
    },
    PremiumReviewAdmitted {
        session_id: String,
        decision_id: String,
        task_id: String,
        checkpoint_entry: String,
        head: String,
        checkpoint: Value,
        ticket: String,
        model: Model,
        reviewer: String,
    },
    PremiumReviewInterrupted {
        session_id: String,
        decision_id: String,
        reviewer: String,
        attempt: String,
    },
    PremiumReviewReleased {
        session_id: String,
        reviewer: String,
        delivery: String,
        terminal_entry: String,
        operation_id: String,
    },
    TurnMessage {
        session_id: String,
        entry_id: String,
        text: String,
        failed: bool,
    },
    Letter {
        #[serde(default)]
        reply: bool,
        session_id: String,
        to: String,
        text: String,
        entry_id: String,
    },
    FallbackRequested {
        lane_id: String,
        session_id: String,
        claim: String,
    },
    GptBudgetInterrupted {
        lane_id: String,
        session_id: String,
        claim: String,
    },
    ClaimInterrupted {
        lane_id: String,
        task_id: String,
        claim: String,
        detail: String,
        received_entry: Option<String>,
    },
    /// Bind an old, not-yet-delivered operator task to its durable identity.
    BindClaimOrigin {
        lane_id: String,
        session_id: String,
        task_id: String,
        claim: String,
    },
    ClaimOutcomeUnknown {
        lane_id: String,
        session_id: String,
        task_id: String,
        claim: String,
        received_entry: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    ClaimResolvedWithoutReplay {
        lane_id: String,
        session_id: String,
        task_id: String,
        claim: String,
    },
    ClaimUnsupervisedOwner {
        lane_id: String,
        session_id: String,
        claim: String,
        epoch: String,
    },
    CrashRecovery {
        lane_id: String,
        task_id: String,
        claim: String,
        received_entry: String,
    },
    Report {
        lane_id: String,
        session_id: String,
        task_id: String,
        claim: String,
        outcome: Outcome,
        summary: String,
        entry_id: String,
    },
    UseCommand {
        lane_id: String,
        session_id: String,
        claim: String,
        entry_id: String,
        command: String,
    },
    Ask {
        #[serde(default)]
        command: Option<String>,
        lane_id: Option<String>,
        session_id: String,
        action: Action,
        proposed: String,
        tried: String,
        recommendation: String,
        entry_id: String,
    },
    SessionReady {
        lane_id: Option<String>,
        session_id: String,
        model: Model,
        cwd: String,
    },
    Plan {
        #[serde(default)]
        generation: u64,
        #[serde(default)]
        approval_required: bool,
        session_id: String,
        entry_id: String,
        text: String,
        tasks: Vec<PlanTask>,
    },
    Claim {
        lane_id: String,
        task_id: String,
    },
    PullProposal {
        id: String,
        session_id: String,
        entry_id: String,
        task_id: String,
        input: Value,
        tried: String,
        recommendation: String,
    },
    PullClaim {
        id: String,
        session_id: String,
    },
    PullResult {
        id: String,
        confirmed: bool,
        result: Value,
    },
    PlanningFailed {
        generation: u64,
        session_id: String,
        key: String,
    },
    ManagerAction {
        session_id: String,
        entry_id: String,
        operation: ManagerOperation,
        tried: Option<String>,
        recommendation: Option<String>,
        lane_id: String,
        task_id: Option<String>,
    },
    ManagerReview {
        session_id: String,
        entry_id: String,
        task_id: String,
        checkpoint_entry: String,
        note: String,
    },
    NeedsReview {
        manager_id: String,
        task_id: String,
        checkpoint_entry: String,
    },
    TaskEvidence {
        task_id: String,
        lane_id: String,
        claim: String,
        session_id: String,
        entry_id: String,
        branch: Option<String>,
        changes: Option<EditCounts>,
        #[serde(default)]
        visual_required: bool,
    },
    LaunchFailure {
        lane_id: Option<String>,
        reason: String,
    },
    MailStarted {
        lane_id: String,
        session_id: String,
        key: String,
        epoch: String,
    },
    MailEnded {
        lane_id: String,
        key: String,
        epoch: String,
    },
    DayBoundary,
    Usage {
        session_id: String,
        entry_id: String,
        tokens: u64,
        estimated: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
    },
    Settled {
        lane_id: String,
        task_id: String,
        session_id: String,
        entry_id: String,
        claim: String,
        outcome: Outcome,
        summary: String,
        commit: Option<String>,
        #[serde(default)]
        gate_failure: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        edit_approval_expired: Option<String>,
    },
    GateFailed {
        lane_id: String,
        task_id: String,
        session_id: String,
        entry_id: String,
        claim: String,
        reason: String,
    },
    Problem {
        lane_id: Option<String>,
        reason: String,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EditCounts {
    pub added: u64,
    pub removed: u64,
    pub files: u64,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManagerOperation {
    Assign,
    Move,
    Pause,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Complete,
    ReadyForReview,
    Blocked,
    Interrupted,
    Handover,
}
fn conflict(s: &str) -> Error {
    Error::Conflict(s.into())
}
fn forbidden(s: &str) -> Error {
    Error::Forbidden(s.into())
}
pub(crate) fn refresh_days(team: &mut Value, ms: i64) -> Result<()> {
    let day =
        budget_day(ms, team["limits"]["timezone"].as_str().unwrap()).map_err(Error::Invalid)?;
    fn rollover(b: &mut Value, day: &str) {
        if b["day"].as_str().is_none_or(|current| current < day) {
            b["day"] = json!(day);
            b["used"] = json!(0);
            b["estimated"] = json!(false);
            if b.get("providerUsage").is_some() {
                b["providerUsage"] = json!({"providers":{},"unattributed":0});
            }
        }
    }
    rollover(&mut team["budget"], &day);
    for l in team["lanes"].as_array_mut().unwrap() {
        rollover(&mut l["budget"], &day);
    }
    Ok(())
}
fn dependencies_ready(tasks: &[Value], task: &Value) -> bool {
    task["dependsOnTaskIds"]
        .as_array()
        .is_none_or(|dependencies| {
            dependencies.iter().all(|id| {
                tasks.iter().any(|candidate| {
                    &candidate["id"] == id
                        && matches!(
                            candidate["state"].as_str(),
                            Some("ready_for_review" | "complete")
                        )
                })
            })
        })
}

/// Explicit assignments have priority over an idle lane picking up the backlog.
pub fn next_task<'a>(team: &'a Value, lane: &str) -> Option<&'a Value> {
    let tasks = team["tasks"].as_array()?;
    let ready = |task: &Value| {
        matches!(task["state"].as_str(), Some("queued" | "backlog"))
            && dependencies_ready(tasks, task)
    };
    tasks
        .iter()
        .find(|task| task["laneId"] == lane && ready(task))
        .or_else(|| {
            if team["rules"]["next"] != "manager"
                || !team["jobs"].as_array()?.iter().any(|j| j == "idle")
            {
                return None;
            }
            tasks
                .iter()
                .find(|task| task["laneId"].is_null() && ready(task))
        })
}
pub fn occupied_slots(team: &Value) -> usize {
    team["lanes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| !l["taskId"].is_null() || l["mailSlot"].is_object())
        .count()
}
pub fn ready_for_dispatch(team: &Value) -> bool {
    team["state"] == "active"
        && (team["source"]["kind"] == "conversation" || team["plan"]["approved"] == true)
}
pub fn mail_slot_available(team: &Value, lane: &Value) -> bool {
    ready_for_dispatch(team)
        && matches!(lane["state"].as_str(), Some("idle" | "queued"))
        && lane["taskId"].is_null()
        && lane["mailSlot"].is_null()
        && !consumed(&lane["budget"])
        && !consumed(&team["budget"])
        && !provider_budget_exhausted(team, lane_provider(lane).unwrap_or(""))
}

pub fn lane_provider(lane: &Value) -> Option<&str> {
    lane["session"]["model"]["provider"]
        .as_str()
        .or_else(|| lane["model"]["provider"].as_str())
}
/// A zero limit explicitly means no local daily cap. Missing or invalid
/// budget fields remain fail-closed rather than silently disabling a limit.
pub fn budget_exhausted(b: &Value) -> bool {
    match (b["used"].as_u64(), b["limit"].as_u64()) {
        (Some(_), Some(0)) => false,
        (Some(used), Some(limit)) => used >= limit,
        _ => true,
    }
}

/// Only attributed ChatGPT subscription usage belongs to this cap. Unknown
/// history stays unknown rather than being silently charged to either vendor.
pub fn provider_budget_exhausted(team: &Value, provider: &str) -> bool {
    if !matches!(provider, "openai-codex" | "GPT") {
        return false;
    }
    let limit = team["limits"]["dailyGptTokens"].as_u64().unwrap_or(0);
    let usage = &team["budget"]["providerUsage"]["providers"];
    let gpt_usage = usage["openai-codex"]
        .as_u64()
        .unwrap_or(0)
        .saturating_add(usage["GPT"].as_u64().unwrap_or(0));
    limit > 0 && gpt_usage >= limit
}
use self::budget_exhausted as consumed;
fn budget_decision(budget: &Value, lane: Option<&str>, at: &str) -> Value {
    let used = budget["used"].as_u64().unwrap_or(0);
    let limit = budget["limit"].as_u64().unwrap_or(0);
    let raise_25 = limit
        .saturating_add(limit.saturating_add(3) / 4)
        .max(used.saturating_add(1));
    let raise_50 = limit
        .saturating_add(limit.saturating_add(1) / 2)
        .max(used.saturating_add(1));
    json!({"id":id(),"kind":"budget","status":"pending","at":at,"sessionId":null,"entryId":null,"taskId":null,"laneId":lane,
        "title":if lane.is_some(){"Lane token budget reached"}else{"Team token budget reached"},
        "proposed":format!("Used {used} of {limit} tokens. Choose a new limit or keep work paused."),
        "tried":"Work paused at the configured limit.","recommendation":"Keep work paused unless more is authorized.",
        "budgetDay":budget["day"],"previousLimit":limit,
        "choices":[{"id":"raise_25","label":format!("Raise limit to {raise_25} and resume"),"limit":raise_25},
            {"id":"raise_50","label":format!("Raise limit to {raise_50} and resume"),"limit":raise_50},
            {"id":"keep_paused","label":"Keep paused","recommended":true}]})
}
pub(crate) fn enforce_limits(team: &mut Value, at: &str) {
    let pause_team = team["state"] == "active" && consumed(&team["budget"]);
    let mut lane_decisions = Vec::new();
    for lane in team["lanes"].as_array_mut().unwrap() {
        if !matches!(lane["state"].as_str(), Some("idle" | "queued" | "running")) {
            continue;
        }
        if pause_team || consumed(&lane["budget"]) {
            if consumed(&lane["budget"])
                && let Some(id) = lane["id"].as_str()
            {
                lane_decisions.push(budget_decision(&lane["budget"], Some(id), at));
            }
            if pause_team {
                lane["teamPause"] = json!(true);
            }
            let busy = lane["taskId"].is_string() || lane["mailSlot"].is_object();
            lane["state"] = json!(if busy { "pausing" } else { "paused" });
        }
    }
    if let Some(inbox) = team["inbox"].as_array_mut() {
        inbox.extend(lane_decisions);
    }
    if pause_team {
        team["beforePause"] = json!("active");
        team["state"] = json!("paused");
        let decision = budget_decision(&team["budget"], None, at);
        if let Some(inbox) = team["inbox"].as_array_mut() {
            inbox.push(decision);
        }
        note(
            team,
            "service",
            "team",
            "Daily token budget reached. New work is paused.",
            at,
            None,
        );
    }
}
fn charge(b: &mut Value, tokens: u64, estimated: bool) {
    b["used"] = json!(b["used"].as_u64().unwrap_or(0).saturating_add(tokens));
    b["estimated"] = json!(estimated || b["estimated"] == true);
}

fn charge_provider(budget: &mut Value, tokens: u64, provider: Option<&str>) {
    if !budget["providerUsage"].is_object() {
        budget["providerUsage"] =
            json!({"providers":{},"unattributed":budget["used"].as_u64().unwrap_or(0)});
    }
    let usage = &mut budget["providerUsage"];
    if let Some(name) = provider.filter(|name| !name.is_empty() && name.len() <= 200) {
        let current = usage["providers"][name].as_u64().unwrap_or(0);
        usage["providers"][name] = json!(current.saturating_add(tokens));
    } else {
        usage["unattributed"] = json!(
            usage["unattributed"]
                .as_u64()
                .unwrap_or(0)
                .saturating_add(tokens)
        );
    }
}

#[cfg(test)]
mod local_budget_tests {
    use super::*;

    #[test]
    fn gpt_cap_counts_only_attributed_gpt_and_zero_is_unlimited() {
        let mut team = json!({"limits":{"dailyGptTokens":100},"budget":{"providerUsage":{"unattributed":900,"providers":{"openai-codex":100,"claude-code-cli":500}}}});
        assert!(provider_budget_exhausted(&team, "openai-codex"));
        assert!(!provider_budget_exhausted(&team, "claude-code-cli"));
        assert!(!provider_budget_exhausted(&team, "openai"));
        team["limits"]["dailyGptTokens"] = json!(0);
        assert!(!provider_budget_exhausted(&team, "openai-codex"));
        team["limits"]["dailyGptTokens"] = json!(101);
        assert!(!provider_budget_exhausted(&team, "openai-codex"));
    }

    #[test]
    fn gpt_aliases_share_cap_and_preserve_historical_usage() {
        let mut team = json!({"limits":{"dailyGptTokens":100},"budget":{"providerUsage":{"providers":{"openai-codex":60,"GPT":40,"Claude":900}}}});
        assert!(provider_budget_exhausted(&team, "GPT"));
        assert!(provider_budget_exhausted(&team, "openai-codex"));
        assert!(!provider_budget_exhausted(&team, "Claude"));
        team["limits"]["dailyGptTokens"] = json!(101);
        assert!(!provider_budget_exhausted(&team, "GPT"));
        assert!(!provider_budget_exhausted(&team, "openai-codex"));
    }

    #[test]
    fn new_usage_is_charged_once_alongside_old_alias_usage() {
        let mut budget =
            json!({"used":40,"providerUsage":{"providers":{"GPT":40},"unattributed":0}});
        charge_provider(&mut budget, 60, Some("openai-codex"));
        assert_eq!(
            budget["providerUsage"]["providers"],
            json!({"GPT":40,"openai-codex":60})
        );
        let team = json!({"limits":{"dailyGptTokens":100},"budget":budget});
        assert!(provider_budget_exhausted(&team, "GPT"));
        assert!(provider_budget_exhausted(&team, "openai-codex"));
    }

    #[test]
    fn gpt_cap_holds_gpt_dispatch_without_holding_claude() {
        let team = json!({"state":"active","source":{"kind":"conversation"},"limits":{"dailyGptTokens":100},
            "budget":{"used":600,"limit":0,"providerUsage":{"unattributed":50,"providers":{"openai-codex":100,"claude-code-cli":450}}}});
        let mut lane = json!({"state":"idle","taskId":null,"mailSlot":null,"budget":{"used":0,"limit":0},"session":{"model":{"provider":"openai-codex","id":"gpt"}}});
        assert!(!mail_slot_available(&team, &lane));
        lane["session"]["model"]["provider"] = json!("GPT");
        assert!(!mail_slot_available(&team, &lane));
        lane["session"]["model"]["provider"] = json!("claude-code-cli");
        assert!(mail_slot_available(&team, &lane));
    }

    #[test]
    fn existing_usage_is_not_guessed_when_provider_tracking_starts() {
        let mut budget = json!({"used":100,"estimated":false});
        charge_provider(&mut budget, 20, Some("openai-codex"));
        charge(&mut budget, 20, false);
        charge_provider(&mut budget, 5, None);
        charge(&mut budget, 5, false);
        assert_eq!(budget["used"], 125);
        assert_eq!(
            budget["providerUsage"],
            json!({"providers":{"openai-codex":20},"unattributed":105})
        );
    }

    fn board(team_limit: u64, lane_limit: u64) -> Value {
        json!({"id":"team","state":"active","budget":{"day":"2026-01-01","used":100,"limit":team_limit},
            "inbox":[],"channel":[],"lanes":[{"id":"lane","state":"idle","taskId":null,"mailSlot":null,
            "budget":{"day":"2026-01-01","used":100,"limit":lane_limit}}]})
    }

    #[test]
    fn unlimited_team_and_lane_keep_running_but_a_real_cap_still_pauses_work() {
        let mut unlimited = board(0, 0);
        enforce_limits(&mut unlimited, "2026-01-01T00:00:00Z");
        assert_eq!(unlimited["state"], "active");
        assert_eq!(unlimited["lanes"][0]["state"], "idle");
        assert!(unlimited["inbox"].as_array().unwrap().is_empty());

        let mut bounded_team = board(100, 0);
        enforce_limits(&mut bounded_team, "2026-01-01T00:00:00Z");
        assert_eq!(bounded_team["state"], "paused");
        assert_eq!(bounded_team["lanes"][0]["state"], "paused");
        assert_eq!(bounded_team["inbox"].as_array().unwrap().len(), 1);

        let mut bounded_lane = board(0, 100);
        enforce_limits(&mut bounded_lane, "2026-01-01T00:00:00Z");
        assert_eq!(bounded_lane["state"], "active");
        assert_eq!(bounded_lane["lanes"][0]["state"], "paused");
        assert_eq!(bounded_lane["inbox"][0]["laneId"], "lane");
    }
}
pub(crate) fn apply(
    team: &mut Value,
    event: RuntimeEvent,
    ms: i64,
    at: &str,
) -> Result<(&'static str, String)> {
    refresh_days(team, ms)?;
    match event {
        RuntimeEvent::PremiumReviewAdmitted { session_id, decision_id, task_id, checkpoint_entry, head, checkpoint, ticket, model, reviewer } => {
            if team["manager"]["id"] != session_id {
                return Err(Error::Forbidden("Decision has the wrong manager".into()));
            }
            if !team["tasks"].as_array().into_iter().flatten().any(|task| {
                task["id"] == task_id && task["state"] == "ready_for_review"
                    && task["checkpoint"]["entryId"] == checkpoint_entry
                    && task["checkpoint"]["commit"] == head
                    && task["checkpoint"] == checkpoint
                    && task["sourceRef"].as_str().filter(|value| !value.is_empty()).unwrap_or(&task_id) == ticket
            }) {
                return Err(Error::Conflict("The review checkpoint changed".into()));
            }
            let item = find(team, "inbox", &decision_id)?;
            if item["kind"] != "premium_review" || item["status"] != "answered"
                || item["sessionId"] != session_id || item["taskId"] != task_id
                || item["checkpointEntryId"] != checkpoint_entry || item["reviewHead"] != head
                || item["checkpointSnapshot"] != checkpoint || item["reviewTicket"] != ticket
            {
                return Err(Error::Conflict("The review approval changed".into()));
            }
            let index = item["answer"].as_str().and_then(|answer| answer.strip_prefix("model-"))
                .and_then(|index| index.parse::<usize>().ok())
                .ok_or_else(|| Error::Conflict("The review was not approved".into()))?;
            if item["premiumModels"][index] != serde_json::to_value(&model)? || !item["admission"].is_null() {
                return Err(Error::Conflict("The approved review model changed or was already admitted".into()));
            }
            if uuid::Uuid::parse_str(&reviewer).is_err() { return Err(Error::Invalid("Invalid reviewer identity".into())); }
            item["admission"] = json!({"state":"active","taskId":task_id,"checkpointEntryId":checkpoint_entry,"head":head,"checkpoint":checkpoint,"ticket":ticket,"model":model,"reviewer":reviewer,"delivery":format!("peer:{reviewer}")});
            Ok(("inbox", decision_id))
        }
        RuntimeEvent::PremiumReviewInterrupted {session_id, decision_id, reviewer, attempt} => {
            if team["manager"]["id"] != session_id || uuid::Uuid::parse_str(&attempt).is_err() {
                return Err(Error::Conflict("Invalid interrupted review".into()));
            }
            let item = team["inbox"].as_array_mut().ok_or_else(|| Error::Conflict("Missing review decision".into()))?
                .iter_mut().find(|item| item["id"] == decision_id && item["kind"] == "premium_review"
                    && item["sessionId"] == session_id && item["admission"]["state"] == "active"
                    && item["admission"]["reviewer"] == reviewer && item["admission"]["delivery"] == format!("peer:{reviewer}"))
                .ok_or_else(|| Error::Conflict("Review admission changed".into()))?;
            item["admission"]["state"] = json!("interrupted");
            item["admission"]["interruptedAttempt"] = json!(attempt);
            Ok(("inbox", decision_id))
        }
        RuntimeEvent::PremiumReviewReleased { session_id, reviewer, delivery, terminal_entry, operation_id } => {
            if team["manager"]["id"] != session_id || delivery != format!("peer:{reviewer}")
                || !text(&terminal_entry, 128) || !text(&operation_id, 128) {
                return Err(Error::Conflict("Invalid review settlement".into()));
            }
            let item = team["inbox"].as_array_mut().ok_or_else(|| Error::Conflict("Missing review decision".into()))?
                .iter_mut().find(|item| item["kind"] == "premium_review" && item["sessionId"] == session_id
                    && item["admission"]["state"] == "active" && item["admission"]["reviewer"] == reviewer
                    && item["admission"]["delivery"] == delivery)
                .ok_or_else(|| Error::Conflict("Review admission changed".into()))?;
            item["admission"]["state"] = json!("settled");
            item["admission"]["terminalEntry"] = json!(terminal_entry);
            item["admission"]["operationId"] = json!(operation_id);
            Ok(("inbox", item["id"].as_str().unwrap_or("").into()))
        }
        RuntimeEvent::PremiumReviewRequested { session_id, entry_id, task_id, checkpoint_entry, head, checkpoint, ticket, models } => {
            if team["manager"]["id"] != session_id {
                return Err(Error::Forbidden("Decision has the wrong manager".into()));
            }
            let task = team["tasks"].as_array().into_iter().flatten().find(|task| {
                task["id"] == task_id && task["state"] == "ready_for_review"
                    && task["checkpoint"]["entryId"] == checkpoint_entry
                    && task["checkpoint"]["commit"] == head
                    && task["checkpoint"] == checkpoint
                    && task["sourceRef"].as_str().filter(|value| !value.is_empty()).unwrap_or(&task_id) == ticket
            }).ok_or_else(|| Error::Conflict("The review checkpoint changed".into()))?;
            if models.is_empty() || models.len() > 50 || models.iter().any(|model| {
                !matches!(model.provider.as_str(), "openai-codex" | "claude-code-cli") || !text(&model.id, 256)
            }) {
                return Err(Error::Invalid("Choose available premium models".into()));
            }
            let title = format!("Use a premium model to review {}?", task["title"].as_str().unwrap_or(&task_id));
            let mut choices: Vec<Value> = models.iter().enumerate().map(|(i, model)| json!({
                "id": format!("model-{i}"), "label": format!("Approve {} / {}", model.provider, model.id)
            })).collect();
            choices.push(json!({"id":"decline","label":"Continue without premium review"}));
            let key = id();
            team["inbox"].as_array_mut().unwrap().push(json!({
                "id":key,"kind":"premium_review","status":"pending","at":at,"sessionId":session_id,
                "entryId":entry_id,"taskId":task_id,"laneId":null,"checkpointEntryId":checkpoint_entry,
                "reviewHead":head,"checkpointSnapshot":checkpoint,"reviewTicket":ticket,"premiumModels":models,"title":title,
                "proposed":"An independent OpenCode Go reviewer is unavailable. The chosen provider receives the task, checkpoint and project context, and may use your allowance or incur charges. This approval covers this review only.",
                "tried":"No configured independent OpenCode Go review model is available.",
                "recommendation":"Choose a model for this review or continue without it.",
                "choices":choices,"answer":null
            }));
            Ok(("inbox", key))
        }
        RuntimeEvent::TurnMessage {
            session_id,
            entry_id,
            text: body,
            failed,
        } => {
            if !text(&body, 8000) || !text(&entry_id, 128) {
                return Err(Error::Invalid("Invalid Pi turn message".into()));
            }
            if team["manager"]["id"] != session_id
                && !team["lanes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|lane| lane["session"]["id"] == session_id)
            {
                return Err(forbidden("Sender is no longer active on this team"));
            }
            let key = note(team, &session_id, "team", &body, at, None);
            let item = team["channel"].as_array_mut().unwrap().last_mut().unwrap();
            item["entryId"] = json!(entry_id);
            item["sessionId"] = json!(session_id);
            item["kind"] = json!(if failed { "error" } else { "assistant" });
            Ok(("channel", key))
        }
        RuntimeEvent::Letter {
            reply,
            session_id,
            to,
            text: body,
            entry_id,
        } => {
            if !text(&body, 8000) || !text(&entry_id, 128) {
                return Err(Error::Invalid("Invalid team message".into()));
            }
            let lanes = team["lanes"].as_array().unwrap();
            if team["manager"]["id"] != session_id
                && !lanes.iter().any(|l| l["session"]["id"] == session_id)
            {
                return Err(forbidden("Sender is no longer active on this team"));
            }
            let to = if to == "team" || team["manager"]["id"] == to {
                to
            } else {
                lanes
                    .iter()
                    .find(|l| l["id"] == to || l["session"]["id"] == to)
                    .and_then(|l| l["id"].as_str())
                    .ok_or_else(|| conflict("Recipient is no longer active on this team"))?
                    .to_owned()
            };
            let key = note(team, &session_id, &to, &body, at, None);
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["entryId"] =
                json!(entry_id);
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["reply"] = json!(reply);
            Ok(("channel", key))
        }
        RuntimeEvent::FallbackRequested {
            lane_id,
            session_id,
            claim,
        } => {
            let lane = team["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|l| l["id"] == lane_id)
                .ok_or_else(|| conflict("Lane no longer exists"))?;
            let model = &lane["session"]["model"];
            let target = model["provider"]
                .as_str()
                .map(|p| &team["limits"]["smallerModels"][p])
                .filter(|m| m.is_object() && *m != model)
                .ok_or_else(|| conflict("No different fallback model configured"))?
                .clone();
            if team["state"] != "active"
                || team["limits"]["exhaustion"] != "smaller"
                || !consumed(&team["budget"])
                || consumed(&lane["budget"])
                || lane["session"]["id"] != session_id
                || lane["state"] != "running"
            {
                return Err(conflict("The current lane cannot switch models"));
            }
            let task_id = lane["taskId"]
                .as_str()
                .ok_or_else(|| conflict("No assigned task"))?
                .to_owned();
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim
                || !task["report"].is_null()
                || task["handoverRequested"] == true
            {
                return Err(conflict("Assignment changed before model handoff"));
            }
            task["fallbackRequest"] = json!({"claim":claim,"target":target});
            Ok(("task", task_id))
        }
        RuntimeEvent::GptBudgetInterrupted {
            lane_id,
            session_id,
            claim,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if lane["session"]["id"] != session_id || lane["state"] != "running" {
                return Err(conflict("Lane no longer owns this request"));
            }
            let task_id = lane["taskId"]
                .as_str()
                .ok_or_else(|| conflict("No assigned task"))?
                .to_owned();
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim {
                return Err(conflict("Stale task claim"));
            }
            task["gptBudgetInterruptedClaim"] = json!(claim);
            Ok(("task", task_id))
        }
        RuntimeEvent::CrashRecovery {
            lane_id,
            task_id,
            claim,
            received_entry,
        } => {
            if team["state"] != "active" || !text(&received_entry, 128) {
                return Err(conflict("This team cannot recover the assignment"));
            }
            let lane = find(team, "lanes", &lane_id)?;
            if lane["state"] != "running"
                || lane["taskId"] != task_id
                || lane["stopRequested"].is_string()
                || lane["mailSlot"].is_object()
            {
                return Err(conflict(
                    "The lane is stopped or no longer owns this assignment",
                ));
            }
            let task = find(team, "tasks", &task_id)?;
            if task["state"] != "running"
                || task["claim"] != claim
                || task["handoverRequested"] == true
                || task["recoveryCount"].as_u64().unwrap_or(0) >= 2
            {
                return Err(conflict("The assignment cannot be automatically recovered"));
            }
            let attempts = task["recoveryCount"].as_u64().unwrap_or(0) + 1;
            task["recoveryCount"] = json!(attempts);
            task["lastReceivedEntryId"] = json!(received_entry);
            task["recoveryReport"] = task["report"].take();
            task["claim"] = Value::Null;
            task["state"] = json!("queued");
            task["progress"] = json!(
                "Resuming after an unexpected shutdown; inspect the prior Pi history and existing effects before continuing."
            );
            let lane = find(team, "lanes", &lane_id)?;
            lane["taskId"] = Value::Null;
            lane["state"] = json!("idle");
            lane["session"]["status"] = json!("recovering");
            note(
                team,
                "service",
                &lane_id,
                "Requeued the interrupted assignment in its existing Pi session.",
                at,
                Some(&task_id),
            );
            Ok(("task", task_id))
        }
        RuntimeEvent::BindClaimOrigin {
            lane_id,
            session_id,
            task_id,
            claim,
        } => {
            if team["state"] != "active" || team["plan"]["entryId"].is_string() {
                return Err(conflict("The task origin has changed"));
            }
            let lane = find(team, "lanes", &lane_id)?;
            if lane["session"]["id"] != session_id
                || lane["taskId"] != task_id
                || lane["state"] != "running"
                || lane["stopRequested"].is_string()
            {
                return Err(conflict("The lane claim has changed"));
            }
            let task = find(team, "tasks", &task_id)?;
            if task["state"] != "running"
                || task["laneId"] != lane_id
                || task["claim"] != claim
                || task["claimProtocol"] != "supervised-v1"
                || task["planEntryId"].is_string()
                || task["operatorOrigin"].is_string()
                || task["unknownClaim"].is_string()
            {
                return Err(conflict("The task claim or origin has changed"));
            }
            task["operatorOrigin"] = json!(format!("team-task:{task_id}"));
            Ok(("task", task_id))
        }
        RuntimeEvent::ClaimOutcomeUnknown {
            lane_id,
            session_id,
            task_id,
            claim,
            received_entry,
            reason,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if !matches!(lane["state"].as_str(), Some("running" | "pausing"))
                || lane["taskId"] != task_id
                || lane["session"]["id"] != session_id
            {
                return Err(conflict("This lane no longer owns the unknown assignment"));
            }
            let task = find(team, "tasks", &task_id)?;
            if task["state"] != "running" || task["claim"] != claim {
                return Err(conflict("This unknown outcome belongs to an older claim"));
            }
            let detail = reason.as_deref().unwrap_or("The lane stopped unexpectedly. Its previous work may still be running or may have changed the project. Inspect the session; Tiller has not resent the assignment.");
            task["state"] = json!("blocked");
            task["claim"] = Value::Null;
            task["interruptedClaim"] = json!(claim);
            task["unknownClaim"] = task["interruptedClaim"].clone();
            task["unknownReceived"] =
                json!({"claim":task["unknownClaim"],"entry":received_entry.clone()});
            if let Some(entry) = received_entry {
                task["lastReceivedEntryId"] = json!(entry);
            }
            task["progress"] = json!(detail);
            let lane = find(team, "lanes", &lane_id)?;
            lane["taskId"] = Value::Null;
            lane["state"] = json!("interrupted");
            lane["session"]["status"] = json!("interrupted");
            lane["status"] = json!(detail);
            note(team, "service", &lane_id, detail, at, Some(&task_id));
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] = json!("error");
            Ok(("task", task_id))
        }
        RuntimeEvent::ClaimUnsupervisedOwner {
            lane_id,
            session_id,
            claim,
            epoch,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if lane["session"]["id"] != session_id {
                return Err(conflict("Lane owner changed"));
            }
            let task_id = lane["taskId"]
                .as_str()
                .ok_or_else(|| conflict("Lane has no assignment"))?
                .to_owned();
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim || task["state"] != "running" {
                return Err(conflict("Assignment changed"));
            }
            if task["claimProtocol"] != "supervised-v1" {
                return Err(conflict("Assignment writer already changed"));
            }
            task["claimProtocol"] = json!(format!("existing-writer:{epoch}"));
            Ok(("task", task_id))
        }
        RuntimeEvent::ClaimResolvedWithoutReplay {
            lane_id,
            session_id,
            task_id,
            claim,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if lane["session"]["id"] != session_id || !lane["taskId"].is_null() {
                return Err(conflict("Lane ownership changed before recovery"));
            }
            if lane["stopRequested"].is_string() {
                lane["state"] = json!("stopped");
            }
            lane["stopRequested"] = Value::Null;
            let task = find(team, "tasks", &task_id)?;
            if task["laneId"] != lane_id
                || task["unknownClaim"] != claim
                || !task["claim"].is_null()
            {
                return Err(conflict("This recovery belongs to an older assignment"));
            }
            task["unknownClaim"] = Value::Null;
            task["state"] = json!("stopped");
            task["progress"] = json!(
                "The prior local worker stopped. Its effects remain in the project; this assignment will not be delivered again."
            );
            note(
                team,
                "service",
                &lane_id,
                "The operator chose to continue without re-delivering the prior assignment.",
                at,
                Some(&task_id),
            );
            Ok(("task", task_id))
        }
        RuntimeEvent::ClaimInterrupted {
            lane_id,
            task_id,
            claim,
            detail,
            received_entry,
        } => {
            let l = find(team, "lanes", &lane_id)?;
            if l["taskId"] != task_id {
                return Err(conflict("This lane no longer owns the interrupted task"));
            }
            let stopping = l["stopRequested"].is_string();
            let paused = l["state"] == "pausing";
            l["taskId"] = Value::Null;
            l["stopRequested"] = Value::Null;
            l["state"] = json!(if stopping {
                "stopped"
            } else if paused {
                "paused"
            } else {
                "interrupted"
            });
            l["session"]["status"] = json!("interrupted");
            l["status"] = json!(detail);
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim {
                return Err(conflict("This interruption belongs to an older claim"));
            }
            task["claim"] = Value::Null;
            task["progress"] = json!(detail);
            task["lastReceivedEntryId"] = json!(received_entry);
            task["interruptedClaim"] = json!(claim);
            task["state"] = json!("stopped");
            if task["handoverRequested"] == true {
                task["laneId"] = task["pendingLaneId"].take();
                task["handoverRequested"] = json!(false);
                task["state"] = json!(if task["laneId"].is_null() {
                    "backlog"
                } else {
                    "queued"
                });
            }
            note(team, "service", &lane_id, &detail, at, Some(&task_id));
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] =
                json!(if stopping || paused {
                    "status"
                } else {
                    "error"
                });
            Ok(("task", task_id))
        }
        RuntimeEvent::Report {
            lane_id,
            session_id,
            task_id,
            claim,
            outcome,
            summary,
            entry_id,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if lane["session"]["id"] != session_id
                || lane["taskId"] != task_id
                || !text(&summary, 8000)
            {
                return Err(conflict("Report must describe this lane's active task"));
            }
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim {
                return Err(conflict("Stale task report"));
            }
            task["report"] = json!({"outcome":outcome,"summary":summary,"entryId":entry_id});
            Ok(("task", task_id))
        }
        RuntimeEvent::UseCommand {
            lane_id,
            session_id,
            claim,
            entry_id,
            command,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            let task_id = lane["taskId"].clone();
            let expected =
                json!({"command":command,"cwd":lane["session"]["cwd"],"image":lane["dockerImage"]});
            if lane["session"]["id"] != session_id
                || lane["state"] != "running"
                || !task_id.is_string()
            {
                return Err(forbidden("This lane has no running task"));
            }
            let original_session = lane["previousSessions"]
                .as_array()
                .is_none_or(Vec::is_empty);
            let task = find(team, "tasks", task_id.as_str().unwrap())?;
            if task["claim"] != claim || team["state"] != "active" || team["rules"]["cmd"] != "ask"
            {
                return Err(conflict("The task or command authority changed"));
            }
            let item = team["inbox"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|i| {
                    i["taskId"] == task_id
                        && i["laneId"] == lane_id
                        && i["kind"] == "cmd"
                        && i["status"] == "answered"
                        && (i["sessionId"] == session_id
                            || original_session && i["sessionId"].is_null())
                        && i["approvedCommand"] == expected
                        && i["answer"] == "allow"
                        && i["consumedEntryId"].is_null()
                })
                .ok_or_else(|| {
                    forbidden("Request approval with team_decide for this exact command first")
                })?;
            item["consumedEntryId"] = json!(entry_id);
            Ok(("inbox", item["id"].as_str().unwrap().into()))
        }
        RuntimeEvent::Ask {
            command,
            lane_id,
            session_id,
            action,
            proposed,
            tried,
            recommendation,
            entry_id,
        } => {
            if !(text(&proposed, 8000) && text(&tried, 4000) && text(&recommendation, 4000)) {
                return Err(Error::Invalid(
                    "Provide the proposal, prior attempt and recommendation".into(),
                ));
            }
            let rules: Rules = serde_json::from_value(team["rules"].clone())?;
            if rules.authority(action) != Authority::Ask {
                return Err(forbidden("Only Ask me decisions enter the operator inbox"));
            }
            let task = if let Some(key) = &lane_id {
                let lane = find(team, "lanes", key)?;
                if lane["session"]["id"] != session_id {
                    return Err(forbidden("Decision has the wrong lane"));
                }
                lane["state"] = json!("needs_you");
                lane["taskId"].clone()
            } else {
                if team["manager"]["id"] != session_id {
                    return Err(forbidden("Decision has the wrong manager"));
                }
                Value::Null
            };
            let approved_command = if let Some(command) = command {
                let lane = find(
                    team,
                    "lanes",
                    lane_id
                        .as_deref()
                        .ok_or_else(|| conflict("A command needs an assigned lane"))?,
                )?;
                if action != Action::Cmd || !task.is_string() || !text(&command, 8000) {
                    return Err(conflict("Choose a running lane command"));
                }
                json!({"command":command,"cwd":lane["session"]["cwd"],"image":lane["dockerImage"]})
            } else {
                Value::Null
            };
            let proposed = if let Some(cmd) = approved_command["command"].as_str() {
                format!(
                    "{proposed}\nCommand: {cmd}\nWorking directory: {}\nExecution environment: {}",
                    approved_command["cwd"].as_str().unwrap_or_default(),
                    approved_command["image"]
                        .as_str()
                        .unwrap_or("local project sandbox")
                )
            } else {
                proposed
            };
            let key = id();
            let claim = team["tasks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["id"] == task)
                .map(|t| t["claim"].clone());
            team["inbox"].as_array_mut().unwrap().push(json!({"id":key,"sessionId":session_id,"claim":claim,"approvedCommand":approved_command,"at":at,"kind":action,"title":proposed,"proposed":proposed,"tried":tried,"recommendation":recommendation,"entryId":entry_id,"laneId":lane_id,"taskId":task,"status":"pending","answer":null,"choices":[{"id":"allow","label":"Allow once"},{"id":"deny","label":"Deny"}]}));
            Ok(("inbox", key))
        }
        RuntimeEvent::SessionReady {
            lane_id,
            session_id,
            model,
            cwd,
        } => {
            model.validate().map_err(Error::Invalid)?;
            if !text(&cwd, 4096) || !text(&session_id, 128) {
                return Err(Error::Invalid("Invalid managed session".into()));
            }
            let slot = if let Some(key) = lane_id.as_ref() {
                let lane = find(team, "lanes", key)?;
                if lane["nextSessionId"].is_string() && lane["nextSessionId"] != session_id {
                    return Err(conflict("Lane environment changed during setup"));
                }
                if !lane["session"].is_null() && lane["session"]["id"] != session_id {
                    return Err(conflict("Session binding already exists"));
                }
                lane["rebind"] = json!(false);
                if lane["setupError"].is_string() && lane["status"] == lane["setupError"] {
                    lane["status"] = json!("");
                }
                lane["setupError"] = Value::Null;
                &mut lane["session"]
            } else {
                &mut team["manager"]
            };
            if !slot.is_null() && slot["id"] != session_id {
                return Err(conflict("Session binding already exists"));
            }
            let entry = slot["entryId"].clone();
            *slot = json!({"id":session_id,"model":model,"cwd":cwd,"status":"idle","entryId":entry,"lastError":null});
            Ok(("session", session_id))
        }
        RuntimeEvent::PlanningFailed {
            generation,
            session_id,
            key,
        } => {
            if team["state"] != "planning"
                || team["manager"]["id"] != session_id
                || team["planGeneration"].as_u64().unwrap_or(0) != generation
            {
                return Err(conflict("Planning request changed"));
            }
            if team["planningStopped"] == true {
                return Ok(("team", session_id));
            }
            let reason = format!(
                "Manager received {key} and exited without proposing a plan. Open the manager conversation or request a fresh plan."
            );
            // A parked plan is a state, not a start failure (TILLER-SPEC-0.1.0, 8 Dec): planningStopped records it, and the
            // Manager stays wakeable, so a message to it starts its Pi session and gets an answer.
            team["planningStopped"] = json!(true);
            // A team parked before planningStopped existed already carries this line; posting it again at app start is noise.
            if !team["channel"].as_array().is_some_and(|c| {
                c.iter()
                    .any(|l| l["from"] == "service" && l["text"] == reason.as_str())
            }) {
                note(team, "service", "team", &reason, at, None);
                team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] =
                    json!("error");
            }
            Ok(("team", session_id))
        }
        RuntimeEvent::Plan {
            generation,
            approval_required,
            session_id,
            entry_id,
            text: body,
            tasks,
        } => {
            if team["planGeneration"].as_u64().unwrap_or(0) != generation {
                return Err(conflict(
                    "Planning inputs changed. Answer the current plan request.",
                ));
            }
            let conversational = team["source"]["kind"] == "conversation"
                && matches!(team["state"].as_str(), Some("active" | "awaiting_approval"));
            if team["manager"]["id"] != session_id
                || !(conversational
                    || matches!(
                        team["state"].as_str(),
                        Some("planning" | "awaiting_approval")
                    ))
            {
                return Err(forbidden(
                    "Plan must come from this team's manager before dispatch",
                ));
            }
            if !text(&body, 32000) || !text(&entry_id, 128) || tasks.len() > 1000 {
                return Err(Error::Invalid("Invalid plan".into()));
            }
            let lanes: HashSet<_> = team["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|v| v["id"].as_str())
                .collect();
            let mut proposed: Vec<Value> = Vec::new();
            let mut sources = HashSet::new();
            for t in tasks {
                if !text(&t.title, 8000)
                    || t.acceptance_criteria.len() > 32
                    || t.definition_of_done.len() > 32
                    || t.acceptance_criteria
                        .iter()
                        .chain(&t.definition_of_done)
                        .any(|item| !text(item, 2000))
                    || t.deadline.as_deref().is_some_and(|deadline| {
                        chrono::DateTime::parse_from_rfc3339(deadline).is_err()
                    })
                    || t.lane_id
                        .as_ref()
                        .is_some_and(|v| !lanes.contains(v.as_str()))
                    || t.source_ref
                        .as_ref()
                        .is_some_and(|v| !text(v, 256) || !sources.insert(v.clone()))
                {
                    return Err(Error::Invalid(
                        "Plan contains an invalid assignment or duplicate source".into(),
                    ));
                }
                if conversational
                    && t.source_ref.as_ref().is_some_and(|source| {
                        team["tasks"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|task| task["sourceRef"] == *source)
                    })
                {
                    return Err(conflict("A plan task is already in the backlog"));
                }
                let mut task = json!({"id":id(),"title":t.title,"laneId":t.lane_id,"sourceRef":t.source_ref,
                    "acceptanceCriteria":t.acceptance_criteria,"definitionOfDone":t.definition_of_done,"deadline":t.deadline,"visualEvidenceRequired":t.visual_evidence_required,
                    "state":"backlog","checkpoint":null});
                if !t.depends_on.is_empty() {
                    let dependencies = t
                        .depends_on
                        .into_iter()
                        .map(|position| {
                            position
                                .checked_sub(1)
                                .and_then(|index| proposed.get(index))
                                .map(|preceding| preceding["id"].clone())
                                .ok_or_else(|| {
                                    Error::Invalid("Task dependencies must refer to earlier tasks in this plan".into())
                                })
                        })
                        .collect::<Result<Vec<_>>>()?;
                    task["dependsOnTaskIds"] = json!(dependencies);
                }
                if conversational {
                    task["planEntryId"] = json!(entry_id);
                }
                proposed.push(task);
            }
            let revision = team["plan"]["revision"].as_u64().unwrap_or(0) + 1;
            let automatic = conversational && !approval_required;
            if automatic {
                team["tasks"]
                    .as_array_mut()
                    .unwrap()
                    .extend(proposed.clone());
            }
            team["planningStopped"] = json!(false);
            team["plan"] = json!({"revision":revision,"text":body,"approved":automatic,"approval":if automatic {"automatic"}else{"pending"},"entryId":entry_id,"proposedTasks":proposed});
            if !automatic && (!conversational || team["tasks"].as_array().is_none_or(Vec::is_empty))
            {
                team["state"] = json!("awaiting_approval");
            } else if automatic {
                team["state"] = json!("active");
            }
            team["manager"]["entryId"] = json!(entry_id);
            note(team, &session_id, "team", &body, at, None);
            Ok(("plan", session_id))
        }
        RuntimeEvent::Claim { lane_id, task_id } => {
            if !ready_for_dispatch(team) {
                return Err(conflict("An active, approved plan is required"));
            }
            let rules: Rules = serde_json::from_value(team["rules"].clone())?;
            let full = consumed(&team["budget"]);
            let provider_full = team["lanes"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|lane| lane["id"] == lane_id)
                .and_then(lane_provider)
                .is_some_and(|provider| provider_budget_exhausted(team, provider));
            let tasks = team["tasks"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let task = tasks
                .iter()
                .find(|task| task["id"] == task_id)
                .ok_or_else(|| Error::Missing("tasks entry not found".into()))?;
            if task["unknownClaim"].is_string() {
                return Err(conflict(
                    "The previous lane outcome is unknown. Inspect its session before starting more work.",
                ));
            }
            if !matches!(task["state"].as_str(), Some("backlog" | "queued"))
                || !task["laneId"].is_null() && task["laneId"] != lane_id
            {
                return Err(conflict("Task is already owned"));
            }
            if !dependencies_ready(tasks, task) {
                return Err(conflict("This task is waiting for earlier work"));
            }
            if task["laneId"].is_null() && rules.authority(Action::Next) != Authority::Manager {
                return Err(forbidden("Automatic assignment requires Manager authority"));
            }
            let grant = id();
            let l = find(team, "lanes", &lane_id)?;
            if l["session"]["id"].is_null()
                || l["mailSlot"].is_object()
                || !l["taskId"].is_null()
                || !matches!(l["state"].as_str(), Some("idle" | "queued"))
                || consumed(&l["budget"])
            {
                return Err(conflict("Lane cannot dispatch"));
            }
            if full {
                return Err(conflict(
                    "Team budget exhausted; raise the budget before starting more work",
                ));
            }
            if provider_full {
                return Err(conflict(
                    "ChatGPT daily limit reached; raise it in Team settings or wait for the next budget day",
                ));
            }
            l["taskId"] = json!(task_id);
            l["state"] = json!("running");
            l["session"]["status"] = json!("starting");
            let t = find(team, "tasks", &task_id)?;
            t["laneId"] = json!(lane_id);
            t["state"] = json!("running");
            t["claim"] = json!(grant);
            t["claimProtocol"] = json!("supervised-v1");
            t["interruptedClaim"] = Value::Null;
            t["report"] = Value::Null;
            t["fallbackRequest"] = Value::Null;
            t["progress"] = json!("Assigned to lane");
            note(
                team,
                "service",
                &lane_id,
                "Task assigned",
                at,
                Some(&task_id),
            );
            Ok(("task", task_id))
        }
        RuntimeEvent::PullProposal {
            id: key,
            session_id,
            entry_id,
            task_id,
            input,
            tried,
            recommendation,
        } => {
            if team["state"] != "active" || team["manager"]["id"] != session_id {
                return Err(forbidden(
                    "Only the active manager can propose a pull operation",
                ));
            }
            let rule = match input["action"].as_str() {
                Some("merge") => "merge",
                Some("push" | "open") => "pr",
                _ => return Err(conflict("Unknown pull operation")),
            };
            let authority = team["rules"][rule].clone();
            if !matches!(authority.as_str(), Some("ask" | "manager")) {
                return Err(forbidden("Team rule forbids this pull operation"));
            }
            let task = find(team, "tasks", &task_id)?;
            if !matches!(
                task["state"].as_str(),
                Some("ready_for_review" | "complete")
            ) || task["checkpoint"]["entryId"] != input["entryId"]
                || !input["branch"]["head"].is_string()
                || task["checkpoint"]["commit"] != input["branch"]["head"]
            {
                return Err(conflict(
                    "The task checkpoint changed. Inspect it before publishing.",
                ));
            }
            if !text(&tried, 4000) || !text(&recommendation, 4000) || !text(&entry_id, 128) {
                return Err(conflict("Include the prior attempt and recommendation"));
            }
            if let Some(existing) = team["pullActions"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|a| a["id"] == key)
            {
                if existing["taskId"] != task_id || existing["input"] != input {
                    return Err(conflict("Pull action ID already used"));
                }
                return Ok(("task", task_id));
            }
            let decision = if authority == "ask" || rule == "merge" {
                let decision = id();
                team["inbox"].as_array_mut().unwrap().push(json!({"id":decision,"kind":rule,"sessionId":session_id,
                    "entryId":entry_id,"taskId":task_id,"laneId":null,"pullActionId":key,"pullInput":input,"at":at,"status":"pending",
                    "title":format!("Review pull request operation: {}",input["action"].as_str().unwrap()),
                    "proposed":input.to_string(),"tried":tried,"recommendation":recommendation,
                    "choices":[{"id":"allow","label":"Allow once"},{"id":"deny","label":"Deny"}]}));
                Some(decision)
            } else {
                None
            };
            team.as_object_mut().unwrap().entry("pullActions").or_insert_with(||json!([])).as_array_mut().unwrap().push(json!({
               "id":key,"taskId":task_id,"input":input,"rule":rule,"authority":authority,"decisionId":decision,"entryId":entry_id,
               "at":at,"status":if decision.is_some(){"awaiting_approval"}else{"ready"}}));
            Ok(("task", task_id))
        }
        RuntimeEvent::PullClaim { id, session_id } => {
            if team["state"] != "active" || team["manager"]["id"] != session_id {
                return Err(forbidden("Manager is no longer active"));
            }
            let action = find(team, "pullActions", &id)?.clone();
            if action["status"] != "ready"
                || team["rules"][action["rule"].as_str().unwrap()] != action["authority"]
            {
                return Err(conflict(
                    "This pull action cannot be sent under the current policy",
                ));
            }
            if action["rule"] == "merge"
                && !team["inbox"].as_array().into_iter().flatten().any(|item| {
                    item["id"] == action["decisionId"]
                        && item["pullActionId"] == id
                        && item["pullInput"] == action["input"]
                        && item["status"] == "answered"
                        && item["answer"] == "allow"
                })
            {
                return Err(conflict(
                    "Merging requires an explicit human approval for this exact operation",
                ));
            }
            let task = find(team, "tasks", action["taskId"].as_str().unwrap())?;
            if task["checkpoint"]["entryId"] != action["input"]["entryId"]
                || !matches!(
                    task["state"].as_str(),
                    Some("ready_for_review" | "complete")
                )
            {
                return Err(conflict("Task checkpoint changed"));
            }
            let action = find(team, "pullActions", &id)?;
            action["status"] = json!("dispatching");
            action["sentAt"] = json!(at);
            Ok(("task", action["taskId"].as_str().unwrap().into()))
        }
        RuntimeEvent::PullResult {
            id,
            confirmed,
            result,
        } => {
            let action = find(team, "pullActions", &id)?;
            if action["status"] != "dispatching" {
                return Err(conflict("Pull action has no active dispatch"));
            }
            action["status"] = json!(if confirmed {
                "confirmed"
            } else {
                "needs_reconciliation"
            });
            action["result"] = result;
            Ok(("task", action["taskId"].as_str().unwrap().into()))
        }
        RuntimeEvent::NeedsReview {
            manager_id,
            task_id,
            checkpoint_entry,
        } => {
            if team["manager"]["id"] != manager_id {
                return Err(conflict("The team manager changed"));
            }
            let task = find(team, "tasks", &task_id)?.clone();
            if task["state"] != "ready_for_review"
                || task["checkpoint"]["entryId"] != checkpoint_entry
            {
                return Err(conflict("The task checkpoint changed"));
            }
            if team["inbox"].as_array().unwrap().iter().any(|item| {
                item["kind"] == "task_review"
                    && item["taskId"] == task_id
                    && item["checkpointEntryId"] == checkpoint_entry
                    && item["status"] == "pending"
            }) {
                return Ok(("task", task_id));
            }
            let decision = id();
            team["inbox"].as_array_mut().unwrap().push(json!({"id":decision,"kind":"task_review","status":"pending","at":at,
                "sessionId":manager_id,"entryId":null,"taskId":task_id,"laneId":task["laneId"],
                "checkpointEntryId":checkpoint_entry,"checkpointSessionId":task["checkpoint"]["sessionId"],
                "title":format!("Review {}",task["title"].as_str().unwrap_or("team task")),
                "proposed":"Accept the verified task or return it for more work.",
                "tried":"The lane finished and recorded its checkpoint.","recommendation":"Inspect the gate and independent review before accepting.",
                "choices":[{"id":"accept","label":"Accept verified work"},{"id":"return","label":"Return for changes"}]}));
            Ok(("inbox", decision))
        }
        RuntimeEvent::ManagerReview {
            session_id,
            entry_id,
            task_id,
            checkpoint_entry,
            note: review_note,
        } => {
            if team["state"] != "active"
                || team["manager"]["id"] != session_id
                || !text(&entry_id, 128)
                || !text(&review_note, 4000)
            {
                return Err(forbidden(
                    "Only the active manager may accept a reviewed task",
                ));
            }
            crate::commands::apply(
                team,
                &json!({"kind":"review_task","taskId":task_id,"entryId":checkpoint_entry,"accepted":true,"note":review_note}),
                ms,
                at,
            )?;
            let task = find(team, "tasks", &task_id)?;
            let review = task["reviews"]
                .as_array_mut()
                .and_then(|rows| rows.last_mut())
                .ok_or_else(|| conflict("Missing review record"))?;
            review["by"] = json!("manager");
            review["acceptedBySessionId"] = json!(session_id);
            review["acceptanceEntryId"] = json!(entry_id);
            task["progress"] =
                json!("Accepted by the manager after independent review and gate verification");
            note(
                team,
                &session_id,
                "team",
                &format!("Accepted verified task {task_id}."),
                at,
                Some(&task_id),
            );
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["entryId"] =
                json!(entry_id);
            Ok(("task", task_id))
        }
        RuntimeEvent::ManagerAction {
            session_id,
            entry_id,
            operation,
            tried,
            recommendation,
            lane_id,
            task_id,
        } => {
            if team["manager"]["id"] != session_id
                || team["state"] != "active"
                || !ready_for_dispatch(team)
                || !text(&entry_id, 128)
            {
                return Err(forbidden("An active approved manager session is required"));
            }
            let (action, command) = match operation {
                ManagerOperation::Pause => (
                    Action::Routine,
                    json!({"kind":"pause_lane","laneId":lane_id}),
                ),
                ManagerOperation::Move | ManagerOperation::Assign => {
                    let key = task_id
                        .as_deref()
                        .ok_or_else(|| conflict("Choose a task"))?;
                    let task = find(team, "tasks", key)?;
                    if matches!(operation, ManagerOperation::Assign) && !task["laneId"].is_null() {
                        return Err(conflict("The task is already assigned"));
                    }
                    (
                        if matches!(operation, ManagerOperation::Assign) {
                            Action::Next
                        } else {
                            Action::Move
                        },
                        json!({"kind":"move_task","taskId":key,"laneId":lane_id}),
                    )
                }
            };
            let rules: Rules = serde_json::from_value(team["rules"].clone())?;
            match rules.authority(action) {
                Authority::Never => {
                    return Err(forbidden("This team rule prohibits the requested action"));
                }
                Authority::Ask => {
                    let tried = tried
                        .filter(|s| text(s, 4000))
                        .ok_or_else(|| conflict("Describe what was tried before asking"))?;
                    let recommendation = recommendation
                        .filter(|s| text(s, 4000))
                        .ok_or_else(|| conflict("Supply a recommendation for the operator"))?;
                    let before = crate::commands::decision_target(team, &command)?;
                    if team["inbox"].as_array().unwrap().iter().any(|i| {
                        i["status"] == "pending" && i["command"] == command && i["before"] == before
                    }) {
                        return Err(conflict("This exact change is already awaiting a decision"));
                    }
                    let key = id();
                    let proposed = format!(
                        "{operation:?} · {}",
                        before["laneName"].as_str().unwrap_or(&lane_id)
                    );
                    team["inbox"].as_array_mut().unwrap().push(json!({"id":key,"kind":action,"status":"pending","at":at,"entryId":entry_id,"sessionId":session_id,"laneId":lane_id,"taskId":task_id,"title":proposed,"proposed":proposed,"tried":tried,"recommendation":recommendation,"command":command,"before":before,"choices":[{"id":"allow","label":"Allow once"},{"id":"deny","label":"Deny"}],"answer":null}));
                    return Ok(("inbox", key));
                }
                Authority::Manager => {}
            }
            let result = crate::commands::apply(team, &command, ms, at)?;
            note(
                team,
                &session_id,
                &lane_id,
                &format!("Manager requested {operation:?}"),
                at,
                task_id.as_deref(),
            );
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["entryId"] =
                json!(entry_id);
            Ok(result)
        }
        RuntimeEvent::TaskEvidence {
            task_id,
            lane_id,
            claim,
            session_id,
            entry_id,
            branch,
            changes,
            visual_required,
        } => {
            if find(team, "lanes", &lane_id)?["session"]["id"] != session_id {
                return Err(forbidden("Wrong lane for this evidence"));
            }
            let task = find(team, "tasks", &task_id)?;
            if task["claim"] != claim || task["laneId"] != lane_id {
                return Err(conflict("Evidence belongs to another claim"));
            }
            task["changes"] = json!(changes);
            if visual_required {
                task["visualEvidenceRequired"] = json!(true);
            }
            task["branch"] = json!(branch);
            task["evidenceEntryId"] = json!(entry_id);
            Ok(("task", task_id))
        }
        RuntimeEvent::LaunchFailure { lane_id, reason } => {
            if let Some(id) = &lane_id {
                let l = find(team, "lanes", id)?;
                l["state"] = json!("interrupted");
                l["status"] = json!(reason);
                l["setupError"] = json!(reason);
                l["session"]["lastError"] = json!(reason);
            } else {
                team["manager"]["lastError"] = json!(reason);
            }
            let key = note(team, "service", "team", &reason, at, None);
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] = json!("error");
            Ok(("channel", key))
        }
        RuntimeEvent::MailStarted {
            lane_id,
            session_id,
            key,
            epoch,
        } => {
            let lane = team["lanes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|l| l["id"] == lane_id)
                .ok_or_else(|| conflict("Lane is unavailable"))?;
            if lane["session"]["id"] != session_id || !mail_slot_available(team, lane) {
                return Err(conflict("Lane mail is waiting for capacity"));
            }
            let lane = find(team, "lanes", &lane_id)?;
            lane["mailSlot"] = json!({"key":key,"epoch":epoch});
            lane["session"]["status"] = json!("working");
            Ok(("lane", lane_id))
        }
        RuntimeEvent::MailEnded {
            lane_id,
            key,
            epoch,
        } => {
            let lane = find(team, "lanes", &lane_id)?;
            if lane["mailSlot"]["key"] != key || lane["mailSlot"]["epoch"] != epoch {
                return Err(conflict("Another delivery owns this slot"));
            }
            lane["mailSlot"] = Value::Null;
            lane["session"]["status"] = json!("idle");
            if lane["stopRequested"].is_string() {
                lane["state"] = json!("stopped");
                lane["stopRequested"] = Value::Null;
            } else if lane["state"] == "pausing" {
                lane["state"] = json!("paused");
            }
            Ok(("lane", lane_id))
        }
        RuntimeEvent::DayBoundary => Ok(("budget", team["id"].as_str().unwrap().into())),
        RuntimeEvent::Usage {
            session_id,
            entry_id,
            tokens,
            estimated,
            provider,
        } => {
            if !text(&entry_id, 128) {
                return Err(Error::Invalid("Missing Pi usage entry".into()));
            }
            let day = budget_day(ms, team["limits"]["timezone"].as_str().unwrap())
                .map_err(Error::Invalid)?;
            if team["budget"]["day"] != day {
                return Ok(("budget", session_id));
            }
            if team["manager"]["id"] != session_id {
                let l = team["lanes"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|l| l["session"]["id"] == session_id)
                    .ok_or_else(|| forbidden("Unknown lane session"))?;
                charge(&mut l["budget"], tokens, estimated);
            }
            charge_provider(&mut team["budget"], tokens, provider.as_deref());
            charge(&mut team["budget"], tokens, estimated);
            enforce_limits(team, at);
            Ok(("budget", session_id))
        }
        RuntimeEvent::Settled {
            lane_id,
            task_id,
            session_id,
            entry_id,
            claim,
            outcome,
            summary,
            commit,
            gate_failure,
            edit_approval_expired,
        } => {
            let fallback_policy =
                team["state"] == "active" && team["limits"]["exhaustion"] == "smaller";
            let fallbacks = team["limits"]["smallerModels"].clone();
            let decisions: Vec<Value> = team["inbox"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|i| {
                    i["laneId"] == lane_id
                        && i["taskId"] == task_id
                        && i["command"].is_null()
                        && (i["claim"] == claim || i["claim"].is_null() && i["status"] == "pending")
                })
                .map(|i| i["id"].clone())
                .collect();
            let waiting = team["inbox"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| decisions.contains(&i["id"]) && i["status"] == "pending");
            let l = find(team, "lanes", &lane_id)?;
            if l["session"]["id"] != session_id || l["taskId"] != task_id || !text(&entry_id, 128) {
                return Err(conflict("Settlement belongs to a different execution"));
            }
            let cwd = l["session"]["cwd"].clone();
            let model = l["session"]["model"].clone();
            let paused = l["state"] == "pausing";
            let stopped = !l["stopRequested"].is_null();
            if stopped || matches!(outcome, Outcome::Handover) {
                l["handover"] = json!(summary)
            }
            l["taskId"] = Value::Null;
            l["stopRequested"] = Value::Null;
            l["state"] = json!(if stopped {
                "stopped"
            } else if waiting {
                "needs_you"
            } else if paused {
                "paused"
            } else {
                "idle"
            });
            l["session"]["status"] = json!("idle");
            l["session"]["entryId"] = json!(entry_id);
            let t = find(team, "tasks", &task_id)?;
            if t["claim"] != claim {
                return Err(conflict("Stale task claim"));
            }
            t["checkpoint"] = json!({"cwd":cwd,"sessionId":session_id,"claim":claim,"entryId":entry_id,"commit":commit,"model":model,"summary":summary});
            t["claim"] = Value::Null;
            t["progress"] = json!(summary);
            t["editApproval"] = Value::Null;
            if gate_failure.is_some() {
                t["state"] = json!("blocked");
            } else if waiting && !stopped {
                t["state"] = json!("blocked");
                t["waitingForDecision"] = json!(true);
                t["decisionIds"] = json!(decisions);
            } else if t["handoverRequested"] == true {
                t["laneId"] = t["pendingLaneId"].take();
                t["handoverRequested"] = json!(false);
                t["state"] = json!(if t["laneId"].is_null() {
                    "backlog"
                } else {
                    "queued"
                });
            } else if !stopped && let Some(path) = edit_approval_expired {
                t["state"] = json!("blocked");
                t["editApproval"] = json!({"reason":"expired","path":path});
            } else if !stopped
                && !paused
                && t["report"].is_null()
                && t["gptBudgetInterruptedClaim"] == claim
                && matches!(outcome, Outcome::Interrupted | Outcome::Blocked)
            {
                t["state"] = json!("queued");
                t["progress"] = json!(
                    "ChatGPT limit reached. The checkpoint is saved and work will continue when the limit allows it."
                );
            } else if !stopped
                && !paused
                && fallback_policy
                && t["report"].is_null()
                && t["fallbackRequest"]["claim"] == claim
                && t["fallbackRequest"]["target"]["provider"]
                    .as_str()
                    .is_some_and(|p| fallbacks[p] == t["fallbackRequest"]["target"])
                && matches!(outcome, Outcome::Interrupted | Outcome::Blocked)
            {
                t["state"] = json!("queued");
                t["progress"] =
                    json!("Context saved. Queued to continue after the budget handoff.");
            } else {
                t["state"] = json!(match outcome {
                    Outcome::Complete | Outcome::ReadyForReview => "ready_for_review",
                    Outcome::Blocked => "blocked",
                    Outcome::Interrupted | Outcome::Handover => "stopped",
                });
            }
            t["gptBudgetInterruptedClaim"] = Value::Null;
            note(team, &session_id, "team", &summary, at, Some(&task_id));
            if let Some(reason) = gate_failure {
                return apply(
                    team,
                    RuntimeEvent::GateFailed {
                        lane_id,
                        task_id,
                        session_id,
                        entry_id,
                        claim,
                        reason,
                    },
                    0,
                    at,
                );
            }
            Ok(("task", task_id))
        }
        RuntimeEvent::GateFailed {
            lane_id,
            task_id,
            session_id,
            entry_id,
            claim,
            reason,
        } => {
            let t = find(team, "tasks", &task_id)?;
            if t["checkpoint"]["sessionId"] != session_id
                || t["checkpoint"]["entryId"] != entry_id
                || t["checkpoint"]["claim"] != claim
                || !matches!(t["state"].as_str(), Some("blocked" | "ready_for_review"))
            {
                return Err(conflict("Gate result belongs to a different checkpoint"));
            }
            t["progress"] = json!(reason);
            t["state"] = json!("blocked");
            for item in team["inbox"].as_array_mut().unwrap() {
                if item["kind"] == "task_review"
                    && item["taskId"] == task_id
                    && item["status"] == "pending"
                {
                    item["status"] = json!("superseded");
                }
            }
            let l = find(team, "lanes", &lane_id)?;
            if l["session"]["id"] != session_id || !l["taskId"].is_null() {
                return Err(conflict("Gate result belongs to a different lane"));
            }
            l["state"] = json!("needs_you");
            note(team, "service", "team", &reason, at, Some(&task_id));
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] = json!("error");
            team["inbox"].as_array_mut().unwrap().push(json!({"id":id(),"kind":"gate_failure","status":"pending","at":at,"sessionId":session_id,"entryId":entry_id,"taskId":task_id,"laneId":lane_id,"title":reason,"proposed":reason,"tried":"Project gate failed.","recommendation":"Fix the gate failure and retry the task.","choices":[{"id":"acknowledge","label":"Acknowledge"}]}));
            Ok(("task", task_id))
        }
        RuntimeEvent::Problem { lane_id, reason } => {
            if let Some(key) = &lane_id {
                let l = find(team, "lanes", key)?;
                l["status"] = json!(reason);
                l["setupError"] = json!(reason);
                l["state"] = json!("interrupted");
            }
            let entry = note(team, "service", "team", &reason, at, None);
            team["channel"].as_array_mut().unwrap().last_mut().unwrap()["kind"] = json!("error");
            Ok(("channel", entry))
        }
    }
}

#[cfg(test)]
mod premium_review_tests {
    use super::*;

    fn board() -> Value {
        json!({"id":"team","state":"active","manager":{"id":"manager"},
            "limits":{"timezone":"UTC"},"budget":{},"lanes":[],"inbox":[],
            "tasks":[{"id":"task","title":"Fix","state":"ready_for_review",
                "checkpoint":{"entryId":"entry","commit":"head"}}]})
    }

    fn request() -> RuntimeEvent {
        RuntimeEvent::PremiumReviewRequested { session_id:"manager".into(), entry_id:"origin".into(),
            task_id:"task".into(), checkpoint_entry:"entry".into(), head:"head".into(),
            checkpoint:json!({"entryId":"entry","commit":"head"}), ticket:"task".into(),
            models:vec![Model { provider:"claude-code-cli".into(), id:"fixture".into() }] }
    }

    #[test]
    fn approval_is_bound_to_the_checkpoint_and_cannot_be_answered_twice() {
        let mut team = board();
        let (_, decision) = apply(&mut team, request(), 0, "now").unwrap();
        assert_eq!(team["inbox"][0]["status"], "pending");
        assert_eq!(team["inbox"][0]["premiumModels"][0]["id"], "fixture");
        let answer = json!({"kind":"answer","itemId":decision,"choiceId":"model-0"});
        let mut changed = team.clone();
        changed["tasks"][0]["checkpoint"]["commit"] = json!("new-head");
        assert!(crate::commands::apply(&mut changed, &answer, 0, "now").is_err());
        assert_eq!(changed["inbox"][0]["status"], "pending");
        crate::commands::apply(&mut team, &answer, 0, "now").unwrap();
        assert!(crate::commands::apply(&mut team, &answer, 0, "now").is_err());
        assert_eq!(team["inbox"][0]["answer"], "model-0");
    }

    #[test]
    fn declining_never_approves_a_model() {
        let mut team = board();
        let (_, decision) = apply(&mut team, request(), 0, "now").unwrap();
        crate::commands::apply(&mut team, &json!({"kind":"answer","itemId":decision,"choiceId":"decline"}), 0, "now").unwrap();
        assert_eq!(team["inbox"][0]["answer"], "decline");
        assert_eq!(team["tasks"][0]["state"], "ready_for_review");
        assert!(apply(&mut team, admit(&decision, "fixture"), 0, "now").is_err());
    }

    fn admit(decision: &str, model: &str) -> RuntimeEvent {
        RuntimeEvent::PremiumReviewAdmitted { session_id:"manager".into(), decision_id:decision.into(),
            task_id:"task".into(), checkpoint_entry:"entry".into(), head:"head".into(),
            checkpoint:json!({"entryId":"entry","commit":"head"}), ticket:"task".into(),
            model:Model { provider:"claude-code-cli".into(), id:model.into() }, reviewer:"00000000-0000-0000-0000-000000000001".into() }
    }

    #[test]
    fn admission_serializes_checkpoint_and_consumes_exact_approval() {
        let mut approved = board();
        let (_, decision) = apply(&mut approved, request(), 0, "now").unwrap();
        crate::commands::apply(&mut approved, &json!({"kind":"answer","itemId":decision,"choiceId":"model-0"}), 0, "now").unwrap();
        let mut mutation_wins = approved.clone();
        mutation_wins["tasks"][0]["checkpoint"]["commit"] = json!("new-head");
        assert!(apply(&mut mutation_wins, admit(&decision, "fixture"), 0, "now").is_err());
        assert!(mutation_wins["inbox"][0]["admission"].is_null());
        assert!(apply(&mut approved, admit(&decision, "wrong"), 0, "now").is_err());
        apply(&mut approved, admit(&decision, "fixture"), 0, "now").unwrap();
        assert_eq!(approved["inbox"][0]["admission"]["head"], "head");
        assert_eq!(approved["inbox"][0]["admission"]["model"]["id"], "fixture");
        assert!(apply(&mut approved, admit(&decision, "fixture"), 0, "now").is_err());
        approved["tasks"][0]["checkpoint"]["commit"] = json!("new-head");
        assert_eq!(approved["inbox"][0]["admission"]["head"], "head");
    }
}

#[cfg(test)]
mod fallback_tests {
    use super::*;

    #[test]
    fn successful_matching_setup_clears_only_its_own_old_error() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},
            "budget":{"day":"1970-01-01","used":0,"limit":0},"channel":[],
            "lanes":[{"id":"lane","state":"idle","taskId":null,"session":null,
                "nextSessionId":"new","budget":{"day":"1970-01-01","used":0,"limit":0}}]});
        apply(
            &mut team,
            RuntimeEvent::Problem {
                lane_id: Some("lane".into()),
                reason: "old setup error".into(),
            },
            0,
            "now",
        )
        .unwrap();
        let ready = |session: &str| RuntimeEvent::SessionReady {
            lane_id: Some("lane".into()),
            session_id: session.into(),
            model: Model {
                provider: "fixture".into(),
                id: "model".into(),
            },
            cwd: "/project".into(),
        };
        let before = team.clone();
        assert!(apply(&mut team, ready("stale"), 0, "now").is_err());
        assert_eq!(team, before);
        let mut newer = team.clone();
        newer["lanes"][0]["status"] = json!("new progress");
        apply(&mut newer, ready("new"), 0, "now").unwrap();
        assert_eq!(newer["lanes"][0]["status"], "new progress");
        apply(&mut team, ready("new"), 0, "now").unwrap();
        assert_eq!(team["lanes"][0]["status"], "");
        assert_eq!(team["channel"][0]["text"], "old setup error");
    }

    #[test]
    fn unknown_claim_event_without_reason_keeps_its_existing_receipt_shape() {
        let legacy = json!({"kind":"claim_outcome_unknown","laneId":"lane","sessionId":"pi",
            "taskId":"task","claim":"claim","receivedEntry":null});
        let event: RuntimeEvent = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(event).unwrap(), legacy);
    }

    #[test]
    fn legacy_origin_binding_requires_the_exact_current_claim() {
        let team = json!({"id":"team","state":"active","plan":null,"limits":{"timezone":"UTC"},"budget":{"day":"1970-01-01"},
            "lanes":[{"id":"lane","state":"running","taskId":"task","session":{"id":"pi"},"budget":{"day":"1970-01-01"}}],
            "tasks":[{"id":"task","state":"running","laneId":"lane","claim":"claim","claimProtocol":"supervised-v1"}]});
        let event = |claim: &str| RuntimeEvent::BindClaimOrigin {
            lane_id: "lane".into(),
            session_id: "pi".into(),
            task_id: "task".into(),
            claim: claim.into(),
        };
        let mut stale = team.clone();
        assert!(apply(&mut stale, event("old"), 0, "now").is_err());
        assert_eq!(stale, team);
        let mut planned = team.clone();
        planned["plan"] = json!({"entryId":"plan"});
        assert!(apply(&mut planned, event("claim"), 0, "now").is_err());
        let mut current = team.clone();
        apply(&mut current, event("claim"), 0, "now").unwrap();
        assert_eq!(current["tasks"][0]["operatorOrigin"], "team-task:task");
        assert!(apply(&mut current, event("claim"), 0, "now").is_err());
    }

    #[test]
    fn unknown_claim_cannot_be_requeued_by_handover_retry_or_claim() {
        let mut team = json!({"id":"team","state":"active","plan":{"approved":true},
            "limits":{"timezone":"UTC"},"rules":Rules::default(),"budget":{"used":0,"limit":1000},"channel":[],"inbox":[],
            "lanes":[{"id":"lane","state":"running","taskId":"task","session":{"id":"pi"},"budget":{"used":0,"limit":1000}}],
            "tasks":[{"id":"task","state":"running","laneId":"lane","claim":"old-claim","handoverRequested":true,
                "pendingLaneId":"lane","editApproval":{"reason":"expired"},"checkpoint":{"entryId":"old"},"changes":{"files":1}}]});
        apply(
            &mut team,
            RuntimeEvent::ClaimOutcomeUnknown {
                lane_id: "lane".into(),
                session_id: "pi".into(),
                task_id: "task".into(),
                claim: "old-claim".into(),
                received_entry: Some("entry".into()),
                reason: None,
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "blocked");
        assert_eq!(team["tasks"][0]["unknownClaim"], "old-claim");
        assert_eq!(team["tasks"][0]["lastReceivedEntryId"], "entry");
        assert!(
            crate::commands::apply(
                &mut team,
                &json!({"kind":"retry_task","taskId":"task","interruptedClaim":"old-claim"}),
                0,
                "now"
            )
            .is_err()
        );
        assert!(
            crate::commands::apply(
                &mut team,
                &json!({"kind":"move_task","taskId":"task","laneId":"lane"}),
                0,
                "now"
            )
            .is_err()
        );
        let mut recovered = team.clone();
        let resolution = |claim: &str, session: &str| RuntimeEvent::ClaimResolvedWithoutReplay {
            lane_id: "lane".into(),
            session_id: session.into(),
            task_id: "task".into(),
            claim: claim.into(),
        };
        assert!(
            apply(
                &mut recovered,
                resolution("different-claim", "pi"),
                0,
                "now"
            )
            .is_err()
        );
        assert!(
            apply(
                &mut recovered,
                resolution("old-claim", "other-pi"),
                0,
                "now"
            )
            .is_err()
        );
        apply(&mut recovered, resolution("old-claim", "pi"), 0, "now").unwrap();
        assert_eq!(recovered["tasks"][0]["state"], "stopped");
        assert_eq!(recovered["tasks"][0]["interruptedClaim"], "old-claim");
        assert!(apply(&mut recovered, resolution("old-claim", "pi"), 0, "now").is_err());
        team["tasks"][0]["state"] = json!("queued");
        team["lanes"][0]["state"] = json!("idle");
        assert!(
            apply(
                &mut team,
                RuntimeEvent::Claim {
                    lane_id: "lane".into(),
                    task_id: "task".into()
                },
                0,
                "now"
            )
            .is_err()
        );
    }

    #[test]
    fn operator_retries_an_interrupted_first_claim_without_a_checkpoint() {
        let mut team = json!({"id":"team","state":"active","plan":{"approved":true},
            "limits":{"timezone":"UTC"},"rules":Rules::default(),
            "budget":{"used":0,"limit":1000},"channel":[],"inbox":[],
            "lanes":[{"id":"review","taskId":"task","state":"running","mode":"ask_edits",
                      "budget":{"used":0,"limit":1000},"session":{"id":"review-pi"}}],
            "tasks":[{"id":"task","state":"running","laneId":"review","checkpoint":null,"claim":"old-claim"}]});
        apply(
            &mut team,
            RuntimeEvent::ClaimInterrupted {
                lane_id: "review".into(),
                task_id: "task".into(),
                claim: "old-claim".into(),
                detail: "Writer exited while waiting for approval.".into(),
                received_entry: Some("delivered-entry".into()),
            },
            0,
            "now",
        )
        .unwrap();
        assert!(team["tasks"][0]["checkpoint"].is_null());
        assert_eq!(team["tasks"][0]["interruptedClaim"], "old-claim");
        let retry = |claim| json!({"kind":"retry_task","taskId":"task","interruptedClaim":claim});
        assert!(crate::commands::apply(&mut team, &retry("different-claim"), 0, "now").is_err());
        crate::commands::apply(&mut team, &retry("old-claim"), 0, "now").unwrap();
        assert_eq!(team["tasks"][0]["state"], "queued");
        assert_eq!(team["tasks"][0]["laneId"], "review");
        assert_eq!(team["lanes"][0]["mode"], "ask_edits");
        assert_eq!(team["lanes"][0]["session"]["id"], "review-pi");
        apply(
            &mut team,
            RuntimeEvent::Claim {
                lane_id: "review".into(),
                task_id: "task".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_ne!(team["tasks"][0]["claim"], "old-claim");
        assert!(team["tasks"][0]["interruptedClaim"].is_null());
    }

    #[test]
    fn approved_plan_waits_for_predecessors_before_dispatching_review() {
        let lane = |key| json!({"id":key,"state":"idle","taskId":null,"session":{"id":key},"budget":{"used":0,"limit":1000}});
        let mut team = json!({
            "id":"team","state":"planning","planGeneration":1,"manager":{"id":"manager"},"source":{"kind":"goal"},
            "rules":Rules::default(),"limits":{"timezone":"UTC"},"budget":{"used":0,"limit":1000},"channel":[],"tasks":[],
            "lanes":[lane("build"),lane("review"),lane("independent")],
        });
        let tasks = serde_json::from_value(json!([
            {"title":"Build portfolio","laneId":"build","sourceRef":null},
            {"title":"Review built files","laneId":"review","sourceRef":null,"dependsOn":[1]},
            {"title":"Gather project details","laneId":"independent","sourceRef":null},
        ]))
        .expect("the planning tool must accept predecessors");
        apply(
            &mut team,
            RuntimeEvent::Plan {
                generation: 1,
                approval_required: true,
                session_id: "manager".into(),
                entry_id: "plan".into(),
                text: "Build before reviewing and gather details independently".into(),
                tasks,
            },
            0,
            "now",
        )
        .unwrap();
        assert!(team["tasks"].as_array().unwrap().is_empty());
        crate::commands::apply(
            &mut team,
            &json!({"kind":"approve_plan","planRevision":1}),
            0,
            "now",
        )
        .unwrap();

        let review = team["tasks"][1]["id"].as_str().unwrap().to_owned();
        let claim_review = || RuntimeEvent::Claim {
            lane_id: "review".into(),
            task_id: review.clone(),
        };
        assert!(next_task(&team, "build").is_some());
        assert!(next_task(&team, "independent").is_some());
        assert!(next_task(&team, "review").is_none());
        assert!(apply(&mut team, claim_review(), 0, "now").is_err());

        team["tasks"][0]["state"] = json!("blocked");
        assert!(next_task(&team, "review").is_none());
        team["tasks"][0]["state"] = json!("ready_for_review");
        assert_eq!(next_task(&team, "review").unwrap()["id"], review);
        apply(&mut team, claim_review(), 0, "now").unwrap();
        assert_eq!(team["tasks"][1]["state"], "running");
    }

    #[test]
    fn resume_requeues_only_the_assignment_interrupted_by_stop_all() {
        let mut team = json!({
            "id":"team","state":"active","plan":{"approved":true},"source":{"kind":"goal"},
            "limits":{"timezone":"UTC"},"budget":{"used":0,"limit":1000},
            "rules":Rules::default(),"inbox":[],"channel":[],
            "lanes":[
              {"id":"build","state":"running","taskId":"build-task","budget":{"used":0,"limit":1000},"session":{"id":"build-pi"}},
              {"id":"review","state":"stopped","budget":{"used":0,"limit":1000},"session":{"id":"review-pi"}}
            ],
            "tasks":[
              {"id":"build-task","state":"running","laneId":"build","claim":"original-claim"},
              {"id":"old-review","state":"stopped","laneId":"review"}
            ]
        });
        crate::commands::apply(&mut team, &json!({"kind":"stop_team"}), 0, "now").unwrap();
        assert_eq!(team["state"], "stopped");
        assert_eq!(team["lanes"][0]["stopRequested"], "immediate");
        let resume = json!({"kind":"resume_team"});
        assert!(crate::commands::apply(&mut team, &resume, 0, "now").is_err());
        apply(
            &mut team,
            RuntimeEvent::Settled {
                lane_id: "build".into(),
                task_id: "build-task".into(),
                session_id: "build-pi".into(),
                entry_id: "checkpoint".into(),
                claim: "original-claim".into(),
                outcome: Outcome::Interrupted,
                summary: "Stopped in the middle of Build".into(),
                commit: None,
                gate_failure: None,
                edit_approval_expired: None,
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "stopped");
        crate::commands::apply(&mut team, &resume, 0, "now").expect("a stopped team can resume");
        assert_eq!(team["state"], "active");
        assert_eq!(team["tasks"][0]["state"], "queued");
        assert_eq!(team["tasks"][0]["checkpoint"]["entryId"], "checkpoint");
        assert_eq!(team["tasks"][1]["state"], "stopped");
        assert_eq!(team["lanes"][1]["state"], "stopped");
        apply(
            &mut team,
            RuntimeEvent::Claim {
                lane_id: "build".into(),
                task_id: "build-task".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "running");
        assert_ne!(team["tasks"][0]["claim"], "original-claim");
        assert_eq!(team["lanes"][0]["session"]["id"], "build-pi");
    }

    #[test]
    fn crash_recovery_preserves_session_and_has_a_bounded_claim() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},"budget":{},"channel":[],"inbox":[],
            "lanes":[{"id":"lane","state":"running","taskId":"task","session":{"id":"pi"},"budget":{}}],
            "tasks":[{"id":"task","state":"running","laneId":"lane","claim":"claim","report":null}]});
        let event = || RuntimeEvent::CrashRecovery {
            lane_id: "lane".into(),
            task_id: "task".into(),
            claim: "claim".into(),
            received_entry: "receipt".into(),
        };
        let mut stopped = team.clone();
        stopped["lanes"][0]["stopRequested"] = json!("immediate");
        assert!(apply(&mut stopped, event(), 0, "now").is_err());
        let mut capped = team.clone();
        capped["tasks"][0]["recoveryCount"] = json!(2);
        assert!(apply(&mut capped, event(), 0, "now").is_err());
        apply(&mut team, event(), 0, "now").unwrap();
        assert_eq!(team["tasks"][0]["state"], "queued");
        assert_eq!(team["tasks"][0]["recoveryCount"], 1);
        assert_eq!(team["tasks"][0]["lastReceivedEntryId"], "receipt");
        assert_eq!(team["lanes"][0]["session"]["id"], "pi");
        assert!(team["tasks"][0]["claim"].is_null());
        assert!(apply(&mut team, event(), 0, "now").is_err());
    }

    #[test]
    fn human_review_decision_is_unique_and_can_return_the_exact_checkpoint() {
        let mut team = json!({"id":"team","state":"active","manager":{"id":"mgr"},"limits":{"timezone":"UTC"},"budget":{},"inbox":[],"channel":[],
            "lanes":[{"id":"lane","budget":{}}],"tasks":[{"id":"task","title":"Page","state":"ready_for_review","laneId":"lane","checkpoint":{"entryId":"leaf","sessionId":"worker","claim":"claim","commit":"head"}}]});
        let event = || RuntimeEvent::NeedsReview {
            manager_id: "mgr".into(),
            task_id: "task".into(),
            checkpoint_entry: "leaf".into(),
        };
        apply(&mut team, event(), 0, "now").unwrap();
        apply(&mut team, event(), 0, "now").unwrap();
        assert_eq!(team["inbox"].as_array().unwrap().len(), 1);
        let decision = team["inbox"][0]["id"].clone();
        crate::commands::apply(&mut team,&json!({"kind":"answer","itemId":decision,"choiceId":"return","note":"Fix the heading"}),0,"now").unwrap();
        assert_eq!(team["tasks"][0]["state"], "queued");
        assert_eq!(team["tasks"][0]["reviews"][0]["entryId"], "leaf");
        assert_eq!(team["inbox"][0]["status"], "answered");
        assert!(apply(&mut team, event(), 0, "now").is_err());
    }

    #[test]
    fn switching_to_a_smaller_model_cannot_bypass_the_team_budget() {
        let small = json!({"provider":"test","id":"small"});
        let mut team = json!({"id":"team","state":"active","source":{"kind":"conversation"},"limits":{"exhaustion":"smaller","smallerModels":{"test":small}},
            "budget":{"used":100,"limit":100},"channel":[],"lanes":[{"id":"lane","state":"idle","taskId":null,"mailSlot":null,
            "budget":{"used":0,"limit":100},"session":{"id":"pi","model":small}}]});
        assert!(!mail_slot_available(&team, &team["lanes"][0]));
        enforce_limits(&mut team, "now");
        assert_eq!(team["state"], "paused");
        assert_eq!(team["lanes"][0]["state"], "paused");
        assert!(
            crate::commands::apply(&mut team, &json!({"kind":"resume_team"}), 0, "now").is_err()
        );
    }

    #[test]
    fn budget_limit_creates_an_exact_one_time_operator_decision() {
        let mut team = json!({"id":"team","state":"active","limits":{"dailyTokens":100},"budget":{"day":"1970-01-01","used":100,"limit":100},
            "channel":[],"inbox":[],"lanes":[{"id":"lane","state":"idle","taskId":null,"mailSlot":null,"budget":{"used":0,"limit":100}}]});
        enforce_limits(&mut team, "now");
        assert_eq!(team["inbox"][0]["kind"], "budget");
        let decision = team["inbox"][0]["id"].clone();
        assert_eq!(team["inbox"][0]["choices"][0]["limit"], 125);
        let mut stale = team.clone();
        stale["budget"]["limit"] = json!(110);
        assert!(
            crate::commands::apply(
                &mut stale,
                &json!({"kind":"answer","itemId":decision,"choiceId":"raise_25"}),
                0,
                "now"
            )
            .is_err()
        );
        assert_eq!(stale["inbox"][0]["status"], "pending");
        let mut denied = team.clone();
        crate::commands::apply(
            &mut denied,
            &json!({"kind":"answer","itemId":decision,"choiceId":"keep_paused"}),
            0,
            "now",
        )
        .unwrap();
        assert_eq!(denied["budget"]["limit"], 100);
        assert_eq!(denied["state"], "paused");
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","itemId":decision,"choiceId":"raise_25"}),
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["budget"]["limit"], 125);
        assert_eq!(team["limits"]["dailyTokens"], 125);
        assert_eq!(team["state"], "active");
        assert!(
            crate::commands::apply(
                &mut team,
                &json!({"kind":"answer","itemId":decision,"choiceId":"raise_25"}),
                0,
                "now"
            )
            .is_err()
        );
    }

    #[test]
    fn lane_budget_decision_raises_only_the_lane_limit() {
        let mut team = json!({"id":"team","state":"active","limits":{"dailyTokens":1000},"budget":{"day":"1970-01-01","used":100,"limit":1000},
            "channel":[],"inbox":[],"lanes":[{"id":"lane","name":"Research","state":"idle","taskId":null,"mailSlot":null,"dailyTokens":100,"budget":{"day":"1970-01-01","used":100,"limit":100}}]});
        enforce_limits(&mut team, "now");
        assert_eq!(team["state"], "active");
        assert_eq!(team["lanes"][0]["state"], "paused");
        let item = &team["inbox"][0];
        assert_eq!(item["kind"], "budget");
        assert_eq!(item["laneId"], "lane");
        let decision = item["id"].clone();
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","itemId":decision,"choiceId":"raise_25"}),
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["lanes"][0]["budget"]["limit"], 125);
        assert_eq!(team["lanes"][0]["dailyTokens"], 125);
        assert_eq!(team["budget"]["limit"], 1000);
        assert_eq!(team["lanes"][0]["state"], "idle");
    }

    #[test]
    fn failed_gate_blocks_work_and_creates_channel_and_needs_you_card() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},"channel":[],"inbox":[],"lanes":[{"id":"lane","state":"idle","taskId":null,"session":{"id":"pi"}}],"tasks":[{"id":"task","state":"blocked","laneId":"lane","checkpoint":{"entryId":"entry","sessionId":"pi","claim":"claim"}}]});
        apply(
            &mut team,
            RuntimeEvent::GateFailed {
                lane_id: "lane".into(),
                task_id: "task".into(),
                session_id: "pi".into(),
                claim: "claim".into(),
                entry_id: "entry".into(),
                reason: "gate failed: fixture failure".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "blocked");
        assert_eq!(team["channel"][0]["text"], "gate failed: fixture failure");
        assert_eq!(team["inbox"][0]["kind"], "gate_failure");
        assert_eq!(team["inbox"][0]["title"], "gate failed: fixture failure");
        assert_eq!(team["inbox"][0]["status"], "pending");
    }

    #[test]
    fn failed_acceptance_gate_supersedes_review_and_blocks_checkpoint() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},"channel":[],"inbox":[{"id":"review","kind":"task_review","taskId":"task","status":"pending"}],"lanes":[{"id":"lane","state":"idle","taskId":null,"session":{"id":"pi"}}],"tasks":[{"id":"task","state":"ready_for_review","laneId":"lane","checkpoint":{"entryId":"entry","sessionId":"pi","claim":"claim"}}]});
        apply(
            &mut team,
            RuntimeEvent::GateFailed {
                lane_id: "lane".into(),
                task_id: "task".into(),
                session_id: "pi".into(),
                claim: "claim".into(),
                entry_id: "entry".into(),
                reason: "gate failed: changed".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "blocked");
        assert_eq!(team["inbox"][0]["status"], "superseded");
        assert_eq!(team["inbox"][1]["kind"], "gate_failure");
    }

    #[test]
    fn lane_cannot_declare_its_own_work_complete_without_review() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC","exhaustion":"pause"},
            "budget":{},"channel":[],"inbox":[],"lanes":[{"id":"lane","state":"running","taskId":"task",
            "session":{"id":"pi","cwd":"/project","model":{"provider":"test","id":"model"}}}],
            "tasks":[{"id":"task","state":"running","claim":"claim","laneId":"lane"}]});
        apply(
            &mut team,
            RuntimeEvent::Settled {
                lane_id: "lane".into(),
                task_id: "task".into(),
                session_id: "pi".into(),
                entry_id: "entry".into(),
                claim: "claim".into(),
                outcome: Outcome::Complete,
                summary: "Implemented".into(),
                commit: Some("abc".into()),
                gate_failure: None,
                edit_approval_expired: None,
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["tasks"][0]["state"], "ready_for_review");
        assert_eq!(team["tasks"][0]["checkpoint"]["entryId"], "entry");
    }

    #[test]
    fn manager_controlled_merge_still_requires_an_explicit_human_decision() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},"budget":{},"lanes":[],
            "manager":{"id":"mgr"},"rules":{"merge":"manager"},"inbox":[],"tasks":[{"id":"t","state":"complete","checkpoint":{"entryId":"leaf","commit":"a"}}]});
        let input = json!({"action":"merge","branch":{"head":"a","target":"dev"},"entryId":"leaf","number":42});
        apply(
            &mut team,
            RuntimeEvent::PullProposal {
                id: "merge-key".into(),
                session_id: "mgr".into(),
                entry_id: "manager-leaf".into(),
                task_id: "t".into(),
                input: input.clone(),
                tried: "Checked the branch.".into(),
                recommendation: "Merge the pull request.".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["pullActions"][0]["status"], "awaiting_approval");
        assert_eq!(team["inbox"][0]["pullInput"], input);
        let claim = || RuntimeEvent::PullClaim {
            id: "merge-key".into(),
            session_id: "mgr".into(),
        };
        assert!(apply(&mut team, claim(), 0, "now").is_err());
        let decision = team["inbox"][0]["id"].clone();
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","choiceId":"deny","itemId":decision}),
            0,
            "now",
        )
        .unwrap();
        crate::commands::apply(
            &mut team,
            &json!({"kind":"reopen_pull","actionId":"merge-key"}),
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["pullActions"][0]["status"], "awaiting_approval");
        let fresh = team["inbox"][1]["id"].clone();
        assert_ne!(decision, fresh);
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","choiceId":"allow","itemId":fresh}),
            0,
            "now",
        )
        .unwrap();
        apply(&mut team, claim(), 0, "now").unwrap();
        assert!(apply(&mut team, claim(), 0, "now").is_err());
        team["pullActions"][0]["status"] = json!("ready");
        team["pullActions"][0]["decisionId"] = Value::Null;
        assert!(
            apply(&mut team, claim(), 0, "now").is_err(),
            "legacy ready actions must not bypass approval"
        );
    }

    #[test]
    fn a_manager_pull_requires_the_exact_inbox_decision_and_one_dispatch() {
        let mut team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},"budget":{},"lanes":[],
            "manager":{"id":"mgr"},"rules":{"pr":"ask"},"inbox":[],"tasks":[{"id":"t","state":"complete","checkpoint":{"entryId":"leaf","commit":"a"}}]});
        let proposed = json!({"action":"open","branch":{"head":"a","target":"dev"},"entryId":"leaf","title":"Exact title"});
        let propose = RuntimeEvent::PullProposal {
            id: "key".into(),
            session_id: "mgr".into(),
            entry_id: "manager-leaf".into(),
            task_id: "t".into(),
            input: proposed.clone(),
            tried: "Checked the branch.".into(),
            recommendation: "Open the draft.".into(),
        };
        apply(&mut team, propose, 0, "now").unwrap();
        assert_eq!(team["inbox"][0]["pullInput"], proposed);
        let claim = || RuntimeEvent::PullClaim {
            id: "key".into(),
            session_id: "mgr".into(),
        };
        assert!(apply(&mut team, claim(), 0, "now").is_err());
        let decision = team["inbox"][0]["id"].clone();
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","choiceId":"deny","itemId":decision}),
            0,
            "now",
        )
        .unwrap();
        assert!(apply(&mut team, claim(), 0, "now").is_err());
        crate::commands::apply(
            &mut team,
            &json!({"kind":"reopen_pull","actionId":"key"}),
            0,
            "later",
        )
        .unwrap();
        assert_eq!(team["inbox"][0]["answer"], "deny");
        let reconsidered = team["inbox"][1]["id"].clone();
        assert_ne!(decision, reconsidered);
        assert_eq!(team["inbox"][1]["pullInput"], proposed);
        crate::commands::apply(
            &mut team,
            &json!({"kind":"answer","choiceId":"allow","itemId":reconsidered}),
            0,
            "later",
        )
        .unwrap();
        apply(&mut team, claim(), 0, "now").unwrap();
        assert!(apply(&mut team, claim(), 0, "now").is_err());
        apply(
            &mut team,
            RuntimeEvent::PullResult {
                id: "key".into(),
                confirmed: true,
                result: json!({"url":"fixture"}),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["pullActions"][0]["status"], "confirmed");
        assert!(
            crate::commands::apply(
                &mut team,
                &json!({"kind":"reopen_pull","actionId":"key"}),
                0,
                "later"
            )
            .is_err()
        );
    }
    #[test]
    fn gpt_limit_interruption_requeues_only_its_claim_and_preserves_manual_stop() {
        let team = json!({"id":"team","state":"active","limits":{"timezone":"UTC"},
            "budget":{"day":"1970-01-01","used":0,"limit":0},"channel":[],"inbox":[],
            "lanes":[{"id":"lane","state":"running","taskId":"task","session":{"id":"pi","cwd":"/project","model":{"provider":"openai-codex","id":"gpt"}}}],
            "tasks":[{"id":"task","state":"running","claim":"claim","laneId":"lane"}]});
        for (marked, stopped) in [(true, false), (false, false), (true, true)] {
            let mut current = team.clone();
            if marked {
                apply(
                    &mut current,
                    RuntimeEvent::GptBudgetInterrupted {
                        lane_id: "lane".into(),
                        session_id: "pi".into(),
                        claim: "claim".into(),
                    },
                    0,
                    "now",
                )
                .unwrap();
            }
            if stopped {
                current["lanes"][0]["stopRequested"] = json!("immediate");
            }
            apply(
                &mut current,
                RuntimeEvent::Settled {
                    lane_id: "lane".into(),
                    task_id: "task".into(),
                    session_id: "pi".into(),
                    entry_id: "entry".into(),
                    claim: "claim".into(),
                    outcome: Outcome::Interrupted,
                    summary: "interrupted".into(),
                    commit: None,
                    gate_failure: None,
                    edit_approval_expired: None,
                },
                0,
                "now",
            )
            .unwrap();
            assert_eq!(
                current["tasks"][0]["state"],
                if marked && !stopped {
                    "queued"
                } else {
                    "stopped"
                }
            );
            assert_eq!(current["tasks"][0]["checkpoint"]["entryId"], "entry");
        }
    }
    #[test]
    fn only_the_interrupted_assignment_with_a_requested_fallback_is_requeued() {
        let model = json!({"provider":"test","id":"small"});
        let team = json!({"id":"team","state":"active","limits":{"timezone":"UTC","exhaustion":"smaller","smallerModels":{"test":model}},
            "budget":{"day":"1970-01-01","used":100,"limit":100},"channel":[],"inbox":[],
            "lanes":[{"id":"lane","state":"running","taskId":"task","budget":{"day":"1970-01-01","used":5,"limit":10},
                      "session":{"id":"pi","cwd":"/project","model":{"provider":"test","id":"large"}}}],
            "tasks":[{"id":"task","state":"running","claim":"claim","laneId":"lane"}]});
        for requested in [true, false] {
            let mut current = team.clone();
            if requested {
                apply(
                    &mut current,
                    RuntimeEvent::FallbackRequested {
                        lane_id: "lane".into(),
                        session_id: "pi".into(),
                        claim: "claim".into(),
                    },
                    0,
                    "now",
                )
                .unwrap();
            }
            apply(
                &mut current,
                RuntimeEvent::Settled {
                    lane_id: "lane".into(),
                    session_id: "pi".into(),
                    claim: "claim".into(),
                    task_id: "task".into(),
                    entry_id: "entry".into(),
                    outcome: Outcome::Interrupted,
                    summary: "Paused mid-task".into(),
                    commit: None,
                    gate_failure: None,
                    edit_approval_expired: None,
                },
                0,
                "now",
            )
            .unwrap();
            let task = &current["tasks"][0];
            assert_eq!(task["state"], if requested { "queued" } else { "stopped" });
            assert_eq!(task["checkpoint"]["entryId"], "entry");
            assert!(task["claim"].is_null());
        }
    }
}

#[cfg(test)]
mod manager_defect_tests {
    use super::*;
    #[test]
    fn failed_planning_parks_once_and_retry_clears_it() {
        let mut team = json!({"id":"team","state":"planning","source":{"kind":"goal"},"planGeneration":7,"limits":{"timezone":"UTC"},"channel":[],"inbox":[],"lanes":[],"tasks":[],"manager":{"id":"team","lastError":null}});
        let event = || RuntimeEvent::PlanningFailed {
            generation: 7,
            session_id: "team".into(),
            key: "team-plan-7".into(),
        };
        apply(&mut team, event(), 0, "now").unwrap();
        assert_eq!(team["planningStopped"], true);
        assert_eq!(team["channel"].as_array().unwrap().len(), 1);
        apply(&mut team, event(), 0, "now").unwrap();
        assert_eq!(team["channel"].as_array().unwrap().len(), 1);
        crate::commands::apply(&mut team, &json!({"kind":"retry_plan"}), 0, "later").unwrap();
        assert_ne!(team["planningStopped"], true);
        assert_eq!(team["planGeneration"], 8);
    }
    // The preview, 8 Dec 09:54: a team parked under an older build (its line posted, planningStopped never set) got the
    // same failure line again at app start. Parking records the state once, posts no repeat, and is not a start failure.
    #[test]
    fn parking_an_already_announced_plan_posts_no_second_line_and_no_start_failure() {
        let reason = "Manager received team-plan-7 and exited without proposing a plan. Open the manager conversation or request a fresh plan.";
        let mut team = json!({"id":"team","state":"planning","source":{"kind":"goal"},"planGeneration":7,"limits":{"timezone":"UTC"},"inbox":[],"lanes":[],"tasks":[],"manager":{"id":"team","lastError":null},
            "channel":[{"id":"old","from":"service","to":"team","at":"then","text":reason,"taskId":null,"entryId":null}]});
        apply(
            &mut team,
            RuntimeEvent::PlanningFailed {
                generation: 7,
                session_id: "team".into(),
                key: "team-plan-7".into(),
            },
            0,
            "now",
        )
        .unwrap();
        assert_eq!(team["planningStopped"], true);
        assert_eq!(team["channel"].as_array().unwrap().len(), 1);
        assert!(team["manager"]["lastError"].is_null());
    }
}

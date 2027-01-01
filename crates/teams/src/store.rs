use crate::{LaneSpec, TeamSpec, budget_day, text};
use chrono::{DateTime, Utc};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

#[derive(Debug)]
pub enum Error {
    Invalid(String),
    Missing(String),
    Conflict(String),
    Forbidden(String),
    Storage(String),
}
pub type Result<T> = std::result::Result<T, Error>;
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::Storage(e.to_string())
    }
}
impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Self::Invalid(e.to_string())
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub request_id: String,
    pub team_id: Option<String>,
    pub revision: Option<u64>,
    pub command: Value,
}
pub struct Store {
    path: PathBuf,
}

// All team mutations pass through the same SQLite transaction. Keep the
// approved snapshot stable until its correlated review settlement releases it.
fn protect_review_admissions(before: &Value, after: &Value) -> Result<()> {
    for item in before["inbox"].as_array().into_iter().flatten()
        .filter(|item| item["kind"] == "premium_review" && item["admission"]["state"] == "active")
    {
        let next = after["inbox"].as_array().into_iter().flatten().find(|candidate| candidate["id"] == item["id"])
            .ok_or_else(|| Error::Conflict("A premium review is still settling".into()))?;
        let mut admission = next["admission"].clone();
        if admission["state"] == "interrupted" {
            admission["state"] = json!("active");
            if let Some(fields) = admission.as_object_mut() { fields.remove("interruptedAttempt"); }
        }
        if admission["state"] == "settled" {
            admission["state"] = json!("active");
            if let Some(fields) = admission.as_object_mut() { fields.remove("terminalEntry"); fields.remove("operationId"); }
        }
        if admission != item["admission"] || after["manager"]["id"] != before["manager"]["id"] {
            return Err(Error::Conflict("A premium review is still settling".into()));
        }
        let original = before["tasks"].as_array().into_iter().flatten().find(|task| task["id"] == item["taskId"]);
        let current = after["tasks"].as_array().into_iter().flatten().find(|task| task["id"] == item["taskId"]);
        if !matches!((original, current), (Some(a), Some(b)) if a["checkpoint"] == b["checkpoint"]
            && a["state"] == b["state"] && a["sourceRef"] == b["sourceRef"]) {
            return Err(Error::Conflict("Wait for the approved review to settle before changing this task".into()));
        }
    }
    Ok(())
}
fn instant(ms: i64) -> Result<String> {
    Ok(DateTime::<Utc>::from_timestamp_millis(ms)
        .ok_or_else(|| Error::Invalid("Invalid clock".into()))?
        .to_rfc3339())
}

// Older usage receipts predate provider attribution. A retry can supply the
// newly available field without creating a second charge or rewriting history.
fn same_receipt(old: &str, new: &str) -> bool {
    if old == new {
        return true;
    }
    let (Ok(old), Ok(mut new)) = (
        serde_json::from_str::<Value>(old),
        serde_json::from_str::<Value>(new),
    ) else {
        return false;
    };
    if old["command"]["kind"] == "usage" && old["command"].get("provider").is_none() {
        if let Some(command) = new["command"].as_object_mut() {
            command.remove("provider");
        }
        return old == new;
    }
    false
}
pub(crate) fn id() -> String {
    Uuid::new_v4().to_string()
}
fn budget(ms: i64, zone: &str, limit: u64) -> Result<Value> {
    Ok(
        json!({"day":budget_day(ms,zone).map_err(Error::Invalid)?,"used":0,"limit":limit,"estimated":false}),
    )
}
pub(crate) fn lane(spec: &LaneSpec, ms: i64, tz: &str) -> Result<Value> {
    let mut value = serde_json::to_value(spec)?;
    value.as_object_mut().unwrap().extend(json!({"id":id(),"session":null,"budget":budget(ms,tz,spec.daily_tokens)?,"taskId":null,"state":"idle","status":"","handover":null}).as_object().unwrap().clone());
    Ok(value)
}
fn create(spec: TeamSpec, project: &str, ms: i64) -> Result<Value> {
    spec.validate().map_err(Error::Invalid)?;
    let lanes = spec
        .lanes
        .iter()
        .map(|s| lane(s, ms, &spec.limits.timezone))
        .collect::<Result<Vec<_>>>()?;
    let total = budget(ms, &spec.limits.timezone, spec.limits.daily_tokens)?;
    let conversational = matches!(&spec.source, crate::Source::Conversation);
    let mut v = serde_json::to_value(spec)?;
    v.as_object_mut().unwrap().extend(json!({"id":id(),"projectId":project,"revision":0,"state":if conversational {"active"}else{"planning"},"manager":null,"budget":total,"lanes":lanes,"plan":null,"tasks":[],"inbox":[],"channel":[]}).as_object().unwrap().clone());
    Ok(v)
}
fn rows(c: &Connection, sql: &str, project: &str) -> Result<Vec<Value>> {
    let mut stmt = c.prepare(sql)?;
    let mut values = vec![];
    for row in stmt.query_map([project], |r| r.get::<_, String>(0))? {
        values.push(serde_json::from_str(&row?)?)
    }
    Ok(values)
}

/// A time-zone change can move recorded turns into or out of today's budget.
/// The original Pi usage receipt and its event timestamp remain authoritative.
fn rebase_budgets(conn: &Connection, project: &str, team: &mut Value, ms: i64) -> Result<()> {
    let zone = team["limits"]["timezone"].as_str().unwrap();
    let today = budget_day(ms, zone).map_err(Error::Invalid)?;
    let mut totals = std::collections::HashMap::<String, (u64, bool)>::new();
    let mut overall = (0u64, false);
    let mut providers = std::collections::BTreeMap::<String, u64>::new();
    let mut unattributed = 0u64;
    let mut stmt=conn.prepare("SELECT r.payload,e.data FROM receipts r JOIN events e ON e.seq=json_extract(r.result,'$.cursor') AND e.project=r.project WHERE r.project=? AND json_extract(r.payload,'$.teamId')=? AND json_extract(r.payload,'$.command.kind')='usage'")?;
    for row in stmt.query_map(params![project, team["id"].as_str().unwrap()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (payload, event) = row?;
        let event: Value = serde_json::from_str(&event)?;
        let at = event["at"]
            .as_str()
            .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
            .ok_or_else(|| Error::Storage("Invalid timestamp on a recorded usage event".into()))?;
        if budget_day(at.timestamp_millis(), zone).map_err(Error::Invalid)? != today {
            continue;
        }
        let request: Request = serde_json::from_str(&payload)?;
        let cmd = request.command;
        let id = cmd["sessionId"]
            .as_str()
            .ok_or_else(|| Error::Storage("Usage receipt missing session".into()))?;
        let tokens = cmd["tokens"]
            .as_u64()
            .ok_or_else(|| Error::Storage("Usage receipt missing token count".into()))?;
        let estimated = cmd["estimated"] == true;
        let total = totals.entry(id.into()).or_default();
        total.0 = total.0.saturating_add(tokens);
        total.1 |= estimated;
        overall.0 = overall.0.saturating_add(tokens);
        overall.1 |= estimated;
        if let Some(provider) = cmd["provider"]
            .as_str()
            .filter(|name| !name.is_empty() && name.len() <= 200)
        {
            let total = providers.entry(provider.to_owned()).or_default();
            *total = total.saturating_add(tokens);
        } else {
            unattributed = unattributed.saturating_add(tokens);
        }
    }
    let set = |budget: &mut Value, (used, estimated): (u64, bool)| {
        budget["used"] = json!(used);
        budget["day"] = json!(today);
        budget["estimated"] = json!(estimated);
    };
    set(&mut team["budget"], overall);
    team["budget"]["providerUsage"] = json!({"providers":providers,"unattributed":unattributed});
    for lane in team["lanes"].as_array_mut().unwrap() {
        let usage = std::iter::once(&lane["session"])
            .chain(lane["previousSessions"].as_array().into_iter().flatten())
            .filter_map(|session| totals.get(session["id"].as_str()?))
            .fold((0u64, false), |acc, value| {
                (acc.0.saturating_add(value.0), acc.1 || value.1)
            });
        set(&mut lane["budget"], usage);
    }
    Ok(())
}

impl Store {
    pub fn open(private_root: &Path) -> Result<Self> {
        fs::create_dir_all(private_root).map_err(|e| Error::Storage(e.to_string()))?;
        let store = Self {
            path: private_root.join("teams-v1.sqlite3"),
        };
        let connection = store.connection()?;
        connection.execute_batch("CREATE TABLE IF NOT EXISTS teams(project TEXT, id TEXT, data TEXT NOT NULL, PRIMARY KEY(project,id));
   CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS events_project ON events(project,seq);
   CREATE TABLE IF NOT EXISTS receipts(project TEXT, request TEXT, payload TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(project,request));
   CREATE INDEX IF NOT EXISTS usage_by_team ON receipts(project,json_extract(payload,'$.teamId')) WHERE json_extract(payload,'$.command.kind')='usage';
   CREATE TABLE IF NOT EXISTS archived_teams(project TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(project,id));
   CREATE TABLE IF NOT EXISTS templates(project TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(project,id));")?;
        // Builds before 085f763 stored a parked plan as the Manager's start error, and a stored start error refuses every
        // wake, so a parked team's Manager never answered (Elroy, 8 Dec 12:44Z). A park is a state: clear that error.
        const OLD_PARKS: &str = "json_extract(data,'$.planningStopped')=1
            AND json_extract(data,'$.manager.lastError') LIKE 'Manager received % and exited without proposing a plan%'";
        // Opening an up-to-date store for a read must not acquire a write lock.
        let needs_migration: bool = connection.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM teams WHERE {OLD_PARKS})"),
            [],
            |row| row.get(0),
        )?;
        if needs_migration {
            connection.execute(
                &format!("UPDATE teams SET data=json_set(data,'$.manager.lastError',json('null')) WHERE {OLD_PARKS}"),
                [],
            )?;
        }
        Ok(store)
    }
    /// Let board snapshots read committed state while another connection commits team events.
    pub fn enable_wal(&self) -> Result<()> {
        let mode: String = self
            .connection()?
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))?;
        if mode != "wal" {
            return Err(Error::Storage(format!("SQLite kept journal mode {mode}")));
        }
        Ok(())
    }

    fn connection(&self) -> Result<Connection> {
        let c = Connection::open(&self.path)?;
        c.busy_timeout(Duration::from_secs(5))?;
        Ok(c)
    }
    /// Read a desktop command receipt without repeating its side effects.
    pub fn replay(&self, project: &str, input: &Request) -> Result<Option<Value>> {
        let key = format!("desktop:{}", input.request_id);
        let result: Option<(String, String)> = self
            .connection()?
            .query_row(
                "SELECT payload,result FROM receipts WHERE project=?1 AND request=?2",
                params![project, key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match result {
            Some((payload, receipt)) if payload == serde_json::to_string(input)? => {
                Ok(Some(serde_json::from_str(&receipt)?))
            }
            Some(_) => Err(Error::Conflict(
                "Request ID was already used for another command".into(),
            )),
            None => Ok(None),
        }
    }
    /// Read an exact committed runtime event without applying it again.
    pub fn runtime_receipt(
        &self,
        project: &str,
        team: &str,
        key: &str,
        event: crate::RuntimeEvent,
    ) -> Result<Option<Value>> {
        if !text(project, 256) || !text(team, 128) || !text(key, 128) {
            return Err(Error::Invalid("Invalid runtime receipt identity".into()));
        }
        let input = Request {
            request_id: key.into(),
            team_id: Some(team.into()),
            revision: None,
            command: serde_json::to_value(event)?,
        };
        let current = format!("team-runtime:{team}:{key}");
        let legacy = format!("runtime:{key}");
        let result: Option<(String, String)> = self
            .connection()?
            .query_row(
                "SELECT payload,result FROM receipts WHERE project=?1 AND
             (request=?2 OR (request=?3 AND json_extract(payload,'$.teamId')=?4))
             ORDER BY (request=?2) DESC LIMIT 1",
                params![project, current, legacy, team],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match result {
            Some((payload, receipt)) if payload == serde_json::to_string(&input)? => {
                Ok(Some(serde_json::from_str(&receipt)?))
            }
            Some(_) => Err(Error::Conflict(
                "Runtime receipt belongs to a different event".into(),
            )),
            None => Ok(None),
        }
    }
    pub fn team_keys(&self) -> Result<Vec<(String, String)>> {
        let c = self.connection()?;
        let mut query = c.prepare("SELECT project,id FROM teams ORDER BY project,id")?;
        Ok(query
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn project_ids(&self) -> Result<std::collections::HashSet<String>> {
        let c = self.connection()?;
        let mut stmt = c.prepare("SELECT DISTINCT project FROM teams")?;
        Ok(stmt
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn team(&self, project: &str, team: &str) -> Result<Value> {
        let c = self.connection()?;
        let data: Option<String> = c
            .query_row(
                "SELECT data FROM teams WHERE project=? AND id=?",
                params![project, team],
                |r| r.get(0),
            )
            .optional()?;
        Ok(serde_json::from_str(&data.ok_or_else(|| {
            Error::Missing("Team unavailable".into())
        })?)?)
    }
    pub fn active_teams(&self, project: &str) -> Result<Vec<Value>> {
        rows(
            &self.connection()?,
            "SELECT data FROM teams WHERE project=? ORDER BY rowid",
            project,
        )
    }
    pub fn archived_teams(&self, project: &str) -> Result<Vec<Value>> {
        rows(
            &self.connection()?,
            "SELECT data FROM archived_teams WHERE project=? ORDER BY rowid",
            project,
        )
    }
    pub fn snapshot(&self, project: &str) -> Result<Value> {
        let mut c = self.connection()?;
        let tx = c.transaction()?;
        let teams = rows(
            &tx,
            "SELECT data FROM teams WHERE project=? ORDER BY rowid",
            project,
        )?;
        let mut templates = crate::templates::builtins();
        templates.extend(rows(
            &tx,
            "SELECT data FROM templates WHERE project=? ORDER BY rowid",
            project,
        )?);
        let cursor: i64 = tx.query_row(
            "SELECT coalesce(max(seq),0) FROM events WHERE project=?",
            [project],
            |r| r.get(0),
        )?;
        let archived = rows(
            &tx,
            "SELECT data FROM archived_teams WHERE project=? ORDER BY rowid",
            project,
        )?;
        let archived_tasks: Vec<_> =
            archived
                .iter()
                .flat_map(|team| {
                    team["tasks"].as_array().into_iter().flatten().map(
                        |task| json!({"teamId":team["id"],"teamName":team["name"],"task":task}),
                    )
                })
                .collect();
        Ok(
            json!({"cursor":cursor,"teams":teams,"templates":templates,"archivedTasks":archived_tasks}),
        )
    }
    pub fn events(&self, project: &str, after: u64) -> Result<Value> {
        let c = self.connection()?;
        let latest: u64 = c.query_row(
            "SELECT coalesce(max(seq),0) FROM events WHERE project=?",
            [project],
            |r| r.get(0),
        )?;
        if after > latest {
            return Ok(json!({"cursor":latest,"events":[],"reset":true}));
        }
        let mut stmt = c.prepare(
            "SELECT seq,data FROM events WHERE project=? AND seq>? ORDER BY seq LIMIT 256",
        )?;
        let mut cursor = after;
        let mut events = vec![];
        for row in stmt.query_map(params![project, after], |r| {
            Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?))
        })? {
            let (seq, s) = row?;
            let mut v: Value = serde_json::from_str(&s)?;
            v["seq"] = json!(seq);
            events.push(v);
            cursor = seq;
        }
        Ok(json!({"cursor":cursor,"events":events,"reset":false}))
    }
    pub fn execute(&self, project: &str, input: &Request, ms: i64) -> Result<Value> {
        self.transaction(project, input, ms, false)
    }
    /// Only the local trusted runtime adapter may use this path. Its namespace
    /// cannot collide with a request ID supplied through the desktop API.
    pub fn record(
        &self,
        project: &str,
        team: &str,
        key: &str,
        event: crate::RuntimeEvent,
        ms: i64,
    ) -> Result<Value> {
        let input = Request {
            request_id: key.into(),
            team_id: Some(team.into()),
            revision: None,
            command: serde_json::to_value(event)?,
        };
        self.transaction(project, &input, ms, true)
    }
    fn transaction(&self, project: &str, input: &Request, ms: i64, runtime: bool) -> Result<Value> {
        let legacy_key = format!("runtime:{}", input.request_id);
        let receipt_key = if runtime {
            let team = input
                .team_id
                .as_deref()
                .ok_or_else(|| Error::Invalid("Choose a team".into()))?;
            format!("team-runtime:{team}:{}", input.request_id)
        } else {
            format!("desktop:{}", input.request_id)
        };
        if !text(project, 256) || !text(&input.request_id, 128) {
            return Err(Error::Invalid("Missing project or request ID".into()));
        }
        let payload = serde_json::to_string(input)?;
        let mut c = self.connection()?;
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some((old, receipt)) = tx
            .query_row(
                "SELECT payload,result FROM receipts WHERE project=?1 AND
                   (request=?2 OR (?3 AND request=?4 AND json_extract(payload,'$.teamId')=?5))
                 ORDER BY (request=?2) DESC LIMIT 1",
                params![project, receipt_key, runtime, legacy_key, input.team_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            if !same_receipt(&old, &payload) {
                return Err(Error::Conflict(
                    "Request ID was already used for another command".into(),
                ));
            }
            if runtime
                && matches!(
                    input.command["kind"].as_str(),
                    Some("use_command" | "pull_claim")
                )
            {
                return Err(Error::Forbidden(
                    "This one-time authorization was already consumed".into(),
                ));
            }
            return Ok(serde_json::from_str(&receipt)?);
        }
        let cmd = &input.command;
        let mut team = if cmd["kind"] == "create" {
            if input.team_id.is_some() || input.revision.is_some() {
                return Err(Error::Invalid("Create requires a new team".into()));
            }
            let mut team = create(serde_json::from_value(cmd["spec"].clone())?, project, ms)?;
            if let Some(session) = cmd.get("managerSession") {
                let session = session
                    .as_str()
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .ok_or_else(|| Error::Invalid("Choose a valid Pi manager session".into()))?;
                team["id"] = json!(session.to_string());
            }
            team
        } else {
            let key = input
                .team_id
                .as_deref()
                .ok_or_else(|| Error::Invalid("Choose a team".into()))?;
            let data = tx
                .query_row(
                    "SELECT data FROM teams WHERE project=? AND id=?",
                    params![project, key],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
                .ok_or_else(|| Error::Missing("Team not found".into()))?;
            let team: Value = serde_json::from_str(&data)?;
            if !runtime && (input.revision.is_none() || input.revision != team["revision"].as_u64())
            {
                return Err(Error::Conflict("Team changed; reload and retry".into()));
            }
            team
        };
        let team_id = team["id"].as_str().unwrap().to_owned();
        let at = instant(ms)?;
        let previous_zone = team["limits"]["timezone"].clone();
        if !runtime {
            crate::runtime::refresh_days(&mut team, ms)?;
        }
        let before = team.clone();
        let (kind, entity) = if runtime {
            crate::runtime::apply(&mut team, serde_json::from_value(cmd.clone())?, ms, &at)?
        } else {
            crate::commands::apply(&mut team, cmd, ms, &at)?
        };
        if previous_zone != team["limits"]["timezone"] {
            rebase_budgets(&tx, project, &mut team, ms)?;
        }
        if !runtime {
            crate::runtime::enforce_limits(&mut team, &at);
        }
        if kind == "deleted" && before["inbox"].as_array().into_iter().flatten().any(|item| item["kind"] == "premium_review" && item["admission"]["state"] == "active") {
            return Err(Error::Conflict("Wait for the approved review to settle before deleting this team".into()));
        }
        protect_review_admissions(&before, &team)?;
        let revision = team["revision"].as_u64().unwrap() + 1;
        team["revision"] = json!(revision);
        if kind == "template" {
            let spec = crate::commands::spec(&team)?;
            let template = json!({"id":entity,"name":cmd["name"],"spec":spec});
            tx.execute(
                "INSERT INTO templates VALUES(?,?,?)",
                params![project, entity, template.to_string()],
            )?;
        }
        if kind == "deleted" {
            tx.execute(
                "INSERT INTO archived_teams VALUES(?,?,?)",
                params![project, team_id, team.to_string()],
            )?;
            tx.execute(
                "DELETE FROM teams WHERE project=? AND id=?",
                params![project, team_id],
            )?;
        } else {
            tx.execute("INSERT INTO teams VALUES(?,?,?) ON CONFLICT(project,id) DO UPDATE SET data=excluded.data",params![project,team_id,team.to_string()])?;
        }
        let event =
            json!({"teamId":team_id,"revision":revision,"kind":kind,"entityId":entity,"at":at});
        tx.execute(
            "INSERT INTO events(project,data) VALUES(?,?)",
            params![project, event.to_string()],
        )?;
        let receipt = json!({"requestId":input.request_id,"teamId":team_id,"revision":revision,"cursor":tx.last_insert_rowid()});
        tx.execute(
            "INSERT INTO receipts VALUES(?,?,?,?)",
            params![project, receipt_key, payload, receipt.to_string()],
        )?;
        tx.commit()?;
        Ok(receipt)
    }
}

#[cfg(test)]
mod premium_admission_tests {
    use super::*;
    use crate::{Model, RuntimeEvent};

    fn setup(root: &Path) -> (Store, String) {
        let store = Store::open(root).unwrap();
        let team = json!({"id":"team","revision":0,"state":"active","manager":{"id":"manager"},
            "limits":{"timezone":"UTC"},"budget":{},"lanes":[],"inbox":[],"channel":[],
            "tasks":[{"id":"task","title":"Fix","state":"ready_for_review",
                "checkpoint":{"entryId":"entry","commit":"head"}}]});
        store.connection().unwrap().execute("INSERT INTO teams VALUES(?,?,?)", params!["project","team",team.to_string()]).unwrap();
        store.record("project", "team", "ask", RuntimeEvent::PremiumReviewRequested {
            session_id:"manager".into(), entry_id:"origin".into(), task_id:"task".into(),
            checkpoint_entry:"entry".into(), head:"head".into(), checkpoint:json!({"entryId":"entry","commit":"head"}),
            ticket:"task".into(), models:vec![Model{provider:"claude-code-cli".into(),id:"model".into()}],
        }, 0).unwrap();
        let state = store.team("project", "team").unwrap();
        let decision = state["inbox"][0]["id"].as_str().unwrap().to_owned();
        store.execute("project", &Request { request_id:"approve".into(), team_id:Some("team".into()),
            revision:state["revision"].as_u64(), command:json!({"kind":"answer","itemId":decision,"choiceId":"model-0"}) }, 0).unwrap();
        (store, decision)
    }

    fn admission(decision: &str) -> RuntimeEvent {
        RuntimeEvent::PremiumReviewAdmitted { session_id:"manager".into(), decision_id:decision.into(), task_id:"task".into(),
            checkpoint_entry:"entry".into(), head:"head".into(), checkpoint:json!({"entryId":"entry","commit":"head"}),
            ticket:"task".into(), model:Model{provider:"claude-code-cli".into(),id:"model".into()}, reviewer:"00000000-0000-0000-0000-000000000001".into() }
    }

    #[test]
    fn concurrent_checkpoint_change_is_serialized_before_admission() {
        let dir = tempfile::tempdir().unwrap();
        let (store, decision) = setup(dir.path());
        let mut connection = store.connection().unwrap();
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate).unwrap();
        let data: String = tx.query_row("SELECT data FROM teams WHERE project='project' AND id='team'", [], |r| r.get(0)).unwrap();
        let mut team: Value = serde_json::from_str(&data).unwrap();
        team["tasks"][0]["checkpoint"]["commit"] = json!("changed");
        tx.execute("UPDATE teams SET data=? WHERE project='project' AND id='team'", [team.to_string()]).unwrap();
        let other = Store { path: store.path.clone() };
        let (sent, received) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            sent.send(()).unwrap();
            other.record("project", "team", "admit", admission(&decision), 0)
        });
        received.recv().unwrap();
        tx.commit().unwrap();
        assert!(worker.join().unwrap().is_err());
        assert!(store.team("project", "team").unwrap()["inbox"][0]["admission"].is_null());
    }

    #[test]
    fn admitted_review_is_immutable_and_retry_does_not_admit_twice() {
        let dir = tempfile::tempdir().unwrap();
        let (store, decision) = setup(dir.path());
        let first = store.record("project", "team", "admit", admission(&decision), 0).unwrap();
        let replay = store.record("project", "team", "admit", admission(&decision), 0).unwrap();
        assert_eq!(first, replay);
        assert!(store.record("project", "team", "other", admission(&decision), 0).is_err());
        let saved = store.team("project", "team").unwrap();
        assert_eq!(saved["inbox"][0]["admission"]["model"]["id"], "model");
        assert_eq!(saved["inbox"][0]["admission"]["head"], "head");
        assert!(store.execute("project", &Request { request_id:"delete".into(), team_id:Some("team".into()),
            revision:saved["revision"].as_u64(), command:json!({"kind":"delete_team"}) }, 0).is_err());
        let mut changed = saved.clone();
        changed["tasks"][0]["checkpoint"]["commit"] = json!("new-head");
        assert!(protect_review_admissions(&saved, &changed).is_err());
        let mut manager_changed = saved.clone();
        manager_changed["manager"]["id"] = json!("another-manager");
        assert!(protect_review_admissions(&saved, &manager_changed).is_err());
        let mut released = saved.clone();
        released["inbox"][0]["admission"]["state"] = json!("settled");
        assert!(protect_review_admissions(&saved, &released).is_ok());
    }
}

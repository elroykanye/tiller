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
#[derive(Debug, Serialize, Deserialize)]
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
fn instant(ms: i64) -> Result<String> {
    Ok(DateTime::<Utc>::from_timestamp_millis(ms)
        .ok_or_else(|| Error::Invalid("Invalid clock".into()))?
        .to_rfc3339())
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
    let mut v = serde_json::to_value(spec)?;
    v.as_object_mut().unwrap().extend(json!({"id":id(),"projectId":project,"revision":0,"state":"planning","manager":null,"budget":total,"lanes":lanes,"plan":null,"tasks":[],"inbox":[],"channel":[]}).as_object().unwrap().clone());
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

impl Store {
    pub fn open(private_root: &Path) -> Result<Self> {
        fs::create_dir_all(private_root).map_err(|e| Error::Storage(e.to_string()))?;
        let store = Self {
            path: private_root.join("teams-v1.sqlite3"),
        };
        store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS teams(project TEXT, id TEXT, data TEXT NOT NULL, PRIMARY KEY(project,id));
   CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS events_project ON events(project,seq);
   CREATE TABLE IF NOT EXISTS receipts(project TEXT, request TEXT, payload TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(project,request));
   CREATE TABLE IF NOT EXISTS archived_teams(project TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(project,id));
   CREATE TABLE IF NOT EXISTS templates(project TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(project,id));")?;
        Ok(store)
    }
    fn connection(&self) -> Result<Connection> {
        let c = Connection::open(&self.path)?;
        c.busy_timeout(Duration::from_secs(5))?;
        Ok(c)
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
        let receipt_key = format!(
            "{}:{}",
            if runtime { "runtime" } else { "desktop" },
            input.request_id
        );
        if !text(project, 256) || !text(&input.request_id, 128) {
            return Err(Error::Invalid("Missing project or request ID".into()));
        }
        let payload = serde_json::to_string(input)?;
        let mut c = self.connection()?;
        let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some((old, receipt)) = tx
            .query_row(
                "SELECT payload,result FROM receipts WHERE project=? AND request=?",
                params![project, receipt_key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            if old != payload {
                return Err(Error::Conflict(
                    "Request ID was already used for another command".into(),
                ));
            }
            if runtime && input.command["kind"] == "use_command" {
                return Err(Error::Forbidden(
                    "This one-time command authorization was already consumed".into(),
                ));
            }
            return Ok(serde_json::from_str(&receipt)?);
        }
        let cmd = &input.command;
        let mut team = if cmd["kind"] == "create" {
            if input.team_id.is_some() || input.revision.is_some() {
                return Err(Error::Invalid("Create requires a new team".into()));
            }
            create(serde_json::from_value(cmd["spec"].clone())?, project, ms)?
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
        let (kind, entity) = if runtime {
            crate::runtime::apply(&mut team, serde_json::from_value(cmd.clone())?, ms, &at)?
        } else {
            crate::commands::apply(&mut team, cmd, ms, &at)?
        };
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

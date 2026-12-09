use crate::Rules;
use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub type Id = String;
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub provider: String,
    pub id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum ModelChoice {
    Exact(Model),
    Relative { strategy: Strategy },
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Strategy {
    OppositeVendor,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Source {
    Conversation,
    Jira { query: String },
    Goal { text: String },
    Picked { task_ids: Vec<Id> },
}
#[derive(Debug, Clone, Copy, Ord, PartialOrd, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Job {
    Hourly,
    Idle,
    Morning,
    Handover,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Exhaustion {
    Pause,
    Smaller,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    #[serde(default)]
    pub slots: u8,
    #[serde(default = "default_manager_check_seconds")]
    pub manager_check_seconds: u32,
    pub daily_tokens: u64,
    pub exhaustion: Exhaustion,
    pub smaller_models: BTreeMap<String, Model>,
    pub timezone: String,
}
fn default_manager_check_seconds() -> u32 {
    300
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Environment {
    Worktree,
    Docker,
    Project,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    AskEdits,
    AllowEdits,
    PlanFirst,
    AllowAll,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaneSpec {
    pub name: String,
    pub model: ModelChoice,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub environment: Environment,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub docker_image: Option<String>,
    pub mode: Mode,
    #[serde(default)]
    pub daily_tokens: u64,
    pub deadline: Option<String>,
    pub show_status: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamSpec {
    pub name: String,
    pub manager_model: Model,
    pub source: Source,
    pub jobs: BTreeSet<Job>,
    pub rules: Rules,
    pub limits: Limits,
    pub lanes: Vec<LaneSpec>,
}
pub fn text(value: &str, limit: usize) -> bool {
    !value.trim().is_empty() && value.len() <= limit && !value.contains('\0')
}
impl Model {
    pub fn validate(&self) -> Result<(), String> {
        if text(&self.provider, 128) && text(&self.id, 256) {
            Ok(())
        } else {
            Err("Choose an exact model and provider".into())
        }
    }
}
impl LaneSpec {
    pub fn validate(&self) -> Result<(), String> {
        if !text(&self.name, 96)
            || self.scope.len() > 4000
            || self.daily_tokens == 0
            || self.project_id.as_deref().is_some_and(|id| !text(id, 256))
        {
            return Err("Invalid lane name, scope or token limit".into());
        }
        if self.environment == Environment::Docker
            && !self
                .docker_image
                .as_deref()
                .and_then(|s| s.strip_prefix("sha256:"))
                .is_some_and(|id| {
                    id.len() == 64
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                })
        {
            return Err("Choose a local Docker image by its sha256 image ID".into());
        }
        if self
            .deadline
            .as_ref()
            .is_some_and(|s| DateTime::parse_from_rfc3339(s).is_err())
        {
            return Err("Lane deadline must include a time zone offset".into());
        }
        if let ModelChoice::Exact(model) = &self.model {
            model.validate()?
        }
        Ok(())
    }
}
impl TeamSpec {
    /// Unset lane limits inherit the explicit team budget, rather than a fabricated preset.
    pub fn inherit_lane_budgets(&mut self) {
        for lane in &mut self.lanes {
            if lane.daily_tokens == 0 {
                lane.daily_tokens = self.limits.daily_tokens;
            }
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        self.manager_model.validate()?;
        if !text(&self.name, 128)
            || self.limits.daily_tokens == 0
            || !(30..=86_400).contains(&self.limits.manager_check_seconds)
            || self.limits.timezone.parse::<Tz>().is_err()
            || self.lanes.len() > 100
        {
            return Err(
                "Invalid name, manager check interval, token budget, time zone or lane count"
                    .into(),
            );
        }
        for (provider, model) in &self.limits.smaller_models {
            model.validate()?;
            if &model.provider != provider {
                return Err("Fallback model provider must match the lane provider".into());
            }
        }
        match &self.source {
            Source::Jira { query } if !text(query, 4000) => return Err("Enter a Jira query".into()),
            Source::Goal { text: goal } if !text(goal, 8000) => {
                return Err("Enter a team goal".into());
            }
            Source::Picked { task_ids }
                if task_ids.len() > 1000 || task_ids.iter().any(|id| !text(id, 256)) =>
            {
                return Err("Invalid picked tasks".into());
            }
            _ => {}
        }
        let mut names = BTreeSet::new();
        for l in &self.lanes {
            l.validate()?;
            if !names.insert(l.name.trim().to_lowercase()) {
                return Err("Lane names must be unique".into());
            }
        }
        Ok(())
    }
}
pub fn budget_day(ms: i64, zone: &str) -> Result<String, String> {
    let tz = zone.parse::<Tz>().map_err(|_| "Invalid team time zone")?;
    Ok(DateTime::<Utc>::from_timestamp_millis(ms)
        .ok_or("Invalid clock")?
        .with_timezone(&tz)
        .date_naive()
        .to_string())
}

/// Local-time slot keys survive restarts and DST. A repeated local hour shares
/// a key; missed periods never create a backlog of obsolete status requests.
pub fn standing_jobs(
    ms: i64,
    zone: &str,
    jobs: &BTreeSet<Job>,
) -> Result<Vec<(String, &'static str)>, String> {
    use chrono::Timelike;
    let now = DateTime::<Utc>::from_timestamp_millis(ms)
        .ok_or("Invalid clock")?
        .with_timezone(&zone.parse::<Tz>().map_err(|_| "Invalid timezone")?);
    let mut due = vec![];
    if jobs.contains(&Job::Hourly) {
        due.push((
            format!("hourly-{}", now.format("%Y%m%d%H")),
            "Review team progress and post a brief status to the team channel.",
        ));
    }
    if jobs.contains(&Job::Morning) && now.hour() >= 8 {
        due.push((
            format!("morning-{}", now.format("%Y%m%d")),
            "Prepare the team's morning briefing from current tasks, blockers and deadlines.",
        ));
    }
    Ok(due)
}

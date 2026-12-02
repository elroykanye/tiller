mod run_evidence;
pub mod workspace_backup;
pub use run_evidence::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::Path as FsPath,
};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ProjectReference {
    File(String),
    Reviewed(ReviewedReference),
    Integration(IntegrationReference),
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IntegrationReference {
    pub integration: String,
    pub record_id: String,
    pub preview: String,
    pub version: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReviewedReference {
    pub path: String,
    pub start_line: Option<usize>,
    pub end_line: Option<usize>,
    pub version: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub image: bool,
}

impl ProjectReference {
    pub fn reviewed_image(&self) -> Option<&ReviewedReference> {
        match self {
            Self::Reviewed(reference) if reference.image => Some(reference),
            _ => None,
        }
    }

    pub fn path(&self) -> &str {
        match self {
            Self::File(path) => path,
            Self::Reviewed(reference) => &reference.path,
            Self::Integration(reference) => &reference.record_id,
        }
    }

    pub fn integration(&self) -> Option<&IntegrationReference> {
        match self {
            Self::Integration(reference) => Some(reference),
            _ => None,
        }
    }
}

impl From<&str> for ProjectReference {
    fn from(path: &str) -> Self {
        Self::File(path.into())
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Message {
    pub speaker: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub references: Vec<ProjectReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_context: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub saved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_usage: Option<serde_json::Value>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub root: String,
    #[serde(default)]
    pub check: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub verification_setup: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub verification_runtimes: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup_folder: Option<String>,
    #[serde(default, skip_serializing_if = "ProjectRouting::is_default")]
    pub routing: ProjectRouting,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub archived: bool,
    #[serde(default = "default_project_run_limit")]
    pub run_limit: usize,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerificationPlan {
    pub setup: String,
    pub test: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub runtimes: BTreeMap<String, String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProjectRouting {
    #[serde(default)]
    pub switch_on_limit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_budget: Option<u64>,
}

impl ProjectRouting {
    fn is_default(&self) -> bool {
        !self.switch_on_limit && self.token_budget.is_none()
    }
}

pub fn default_project_run_limit() -> usize {
    2
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub model: String,
    pub busy: bool,
    pub messages: Vec<Message>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub custom_title: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<ChatBranch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_message: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_start: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub context_seed: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatBranch {
    pub chat_id: String,
    pub message_count: usize,
    pub needs_seed: bool,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub chat_id: String,
    pub goal: String,
    pub model: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routing_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_order: Option<u64>,
    #[serde(default, skip_serializing_if = "RunEvidence::is_empty")]
    pub evidence: RunEvidence,
    pub events: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub tool_activity: BTreeMap<usize, RunToolActivity>,
    pub checks: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub test_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verification_plan: Option<VerificationPlan>,
    pub before: String,
    pub after: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default = "build_mode")]
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_revision: Option<String>,
    #[serde(default)]
    pub review_model: Option<String>,
    #[serde(default)]
    pub review_pending: bool,
    #[serde(default)]
    pub patch: String,
    #[serde(default)]
    pub instructions: Vec<String>,
    #[serde(default)]
    pub accepting_input: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub references: Vec<ProjectReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_context: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub plan: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_plan: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_review: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context_usage: Vec<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_input: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delivery: Option<DeliveryMode>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub delivery_files: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub verified_files: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryMode {
    #[default]
    Review,
    Automatic,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct RunToolActivity {
    pub tool: String,
    pub model: String,
    pub path: Option<String>,
    pub offset: Option<u64>,
    pub limit: Option<u64>,
    pub started_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub failed: Option<bool>,
}

fn build_mode() -> String {
    "Build".into()
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Workbench {
    pub chats: Vec<Chat>,
    pub runs: Vec<Run>,
    #[serde(default)]
    pub projects: Vec<Project>,
}

pub fn load(file: &FsPath) -> io::Result<Workbench> {
    let primary = read_state(file);
    match primary {
        Ok((_, data)) => Ok(data),
        Err(problem)
            if matches!(
                problem.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
            ) =>
        {
            match read_state(&file.with_extension("previous.json")) {
                Ok((backup, data)) => {
                    if problem.kind() == io::ErrorKind::InvalidData {
                        replace_state(&file.with_extension("corrupt.json"), &fs::read(file)?)?;
                    }
                    replace_state(file, &backup)?;
                    Ok(data)
                }
                Err(backup)
                    if problem.kind() == io::ErrorKind::NotFound
                        && backup.kind() == io::ErrorKind::NotFound =>
                {
                    Ok(Workbench::default())
                }
                Err(backup) if problem.kind() == io::ErrorKind::NotFound => Err(backup),
                Err(_) => Err(problem),
            }
        }
        Err(problem) => Err(problem),
    }
}

fn read_state(file: &FsPath) -> io::Result<(Vec<u8>, Workbench)> {
    let bytes = fs::read(file)?;
    let data = serde_json::from_slice(&bytes)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok((bytes, data))
}

pub fn store(file: &FsPath, data: &Workbench) -> io::Result<()> {
    let bytes = serde_json::to_vec(data)?;
    match read_state(file) {
        Ok((previous, _)) if previous == bytes => return Ok(()),
        Ok((previous, _)) => {
            replace_state(&file.with_extension("previous.json"), &previous)?;
        }
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
            ) => {}
        Err(error) => return Err(error),
    }
    replace_state(file, &bytes)
}

fn replace_state(file: &FsPath, bytes: &[u8]) -> io::Result<()> {
    let directory = file
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| FsPath::new("."));
    let mut pending = tempfile::NamedTempFile::new_in(directory)?;
    pending.write_all(bytes)?;
    pending.as_file().sync_all()?;
    pending.persist(file).map_err(|error| error.error)?;
    // A visible rename cannot be rolled back. Treat a directory sync failure as a durability issue
    // rather than a failed mutation that would leave the caller's in-memory state behind the file.
    let _ = fs::File::open(directory).and_then(|directory| directory.sync_all());
    Ok(())
}

pub fn add_message(
    chat: &mut Chat,
    speaker: &str,
    text: impl Into<String>,
    run_id: Option<String>,
) {
    chat.messages.push(Message {
        speaker: speaker.into(),
        text: text.into(),
        run_id,
        references: Vec::new(),
        reference_context: None,
        saved: false,
        request_id: None,
        context_usage: None,
    });
}

pub fn active(status: &str) -> bool {
    matches!(status, "Queued" | "Running" | "Checking")
}

pub fn confirmed_goal(text: &str) -> Option<&str> {
    let text = text.trim();
    if let Some(goal) = text.strip_prefix("/task ") {
        return (!goal.trim().is_empty()).then_some(goal.trim());
    }
    let lower = text.to_ascii_lowercase();
    let verb = ["please ", "can you ", "could you ", "would you "]
        .iter()
        .find_map(|prefix| lower.strip_prefix(prefix))
        .unwrap_or(&lower);
    let starts_with_request = ["can you ", "could you ", "would you "]
        .iter()
        .any(|prefix| lower.starts_with(prefix));
    let mut parts = verb.split_whitespace();
    let action = parts.next()?;
    if !matches!(
        action,
        "fix" | "update" | "change" | "implement" | "add" | "refactor" | "remove"
    ) || (text.ends_with('?') && !starts_with_request)
    {
        return None;
    }
    (parts.count() >= 3
        && !lower.contains(" later")
        && !lower.contains("without starting")
        && !lower.contains("discuss first")
        && !lower.contains("do not start")
        && !lower.contains("don't start"))
    .then_some(text)
}

#[cfg(test)]
mod tests {
    use super::{Workbench, confirmed_goal, fs, load, store};
    #[test]
    fn restores_the_previous_workspace_when_the_primary_is_corrupt() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("state.json");
        let mut original = Workbench::default();
        original.projects.push(
            serde_json::from_value(serde_json::json!({
                "id":"original", "name":"Original", "root":"/tmp/example", "check":""
            }))
            .unwrap(),
        );
        store(&file, &original).unwrap();
        store(&file, &Workbench::default()).unwrap();
        fs::write(&file, b"{interrupted").unwrap();

        let restored = load(&file).unwrap();
        assert_eq!(restored.projects[0].id, "original");
        assert_eq!(
            fs::read(directory.path().join("state.corrupt.json")).unwrap(),
            b"{interrupted"
        );
        assert_eq!(load(&file).unwrap().projects[0].id, "original");
    }

    #[test]
    fn saving_over_corrupt_state_keeps_the_last_valid_backup() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("state.json");
        let original = Workbench::default();
        store(&file, &original).unwrap();
        let mut next = original.clone();
        next.projects.push(
            serde_json::from_value(serde_json::json!({
                "id":"replacement", "name":"Replacement", "root":"/tmp/example", "check":""
            }))
            .unwrap(),
        );
        store(&file, &next).unwrap();
        fs::write(&file, b"{interrupted").unwrap();
        store(&file, &next).unwrap();

        assert!(
            load(&directory.path().join("state.previous.json"))
                .unwrap()
                .projects
                .is_empty()
        );
        assert_eq!(load(&file).unwrap().projects[0].id, "replacement");
    }

    #[test]
    fn only_direct_actions_are_automatically_queued() {
        assert_eq!(
            confirmed_goal("Fix the calendar overlap boundary"),
            Some("Fix the calendar overlap boundary")
        );
        assert_eq!(
            confirmed_goal("Fix the boundary so adjacent bookings do not overlap."),
            Some("Fix the boundary so adjacent bookings do not overlap.")
        );
        assert_eq!(
            confirmed_goal("/task Investigate why bookings overlap"),
            Some("Investigate why bookings overlap")
        );
        for message in [
            "Fix it",
            "How should I fix the overlap?",
            "Fix the calendar overlap later",
            "Please do not fix the overlap",
        ] {
            assert!(confirmed_goal(message).is_none());
        }
    }
}

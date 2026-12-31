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
pub struct TaskOffer {
    pub goal: String,
    pub model: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExchangeStatus {
    Held,
    Queued,
    Pending,
    Replied,
    Failed,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct SessionExchange {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub notify_when_idle: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_notice_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_event: Option<usize>,
    pub id: String,
    pub incoming: bool,
    pub status: ExchangeStatus,
    pub reply: Option<String>,
    pub question: String,
    pub peer_title: String,
    pub peer_model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_at_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered_at_ms: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct TurnPermissions {
    pub provider: String,
    pub mode: String,
    pub reviewer: Option<String>,
    pub delivery: Option<DeliveryMode>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Message {
    /// A completed run reply displayed under Tiller's name, rather than a status notice.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub context_reply: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_text_bytes: Option<usize>,
    /// The blocked run this later human instruction was sent after, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_of_run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_run_event_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_permissions: Option<TurnPermissions>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idle_for_exchange: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignment_status: Option<String>,
    pub speaker: String,
    #[serde(default)]
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub related_chat: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exchange: Option<SessionExchange>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task_offer: Option<TaskOffer>,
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
pub struct VersionReservation {
    pub id: String,
    pub version: String,
    pub ticket: String,
    pub reserved_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub released_at_ms: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Project {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub version_reservations: Vec<VersionReservation>,
    pub id: String,
    pub name: String,
    pub root: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_roots: Vec<ProjectRoot>,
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

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProjectRoot {
    pub id: String,
    pub path: String,
    pub device: String,
    pub inode: String,
    pub read: bool,
    pub edit: bool,
    pub command: bool,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SessionRole {
    #[default]
    Independent,
    Manager,
    Lane,
}

impl SessionRole {
    pub fn label(self) -> &'static str {
        match self {
            Self::Independent => "Independent",
            Self::Manager => "Manager",
            Self::Lane => "Lane",
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum ChatMode {
    #[default]
    #[serde(rename = "allow_all", alias = "full_auto")]
    FullAuto,
    #[serde(rename = "allow_edits", alias = "edit_auto")]
    EditAuto,
    #[serde(rename = "plan_first", alias = "plan")]
    Plan,
    #[serde(rename = "ask_edits")]
    AskEdits,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Chat {
    #[serde(default)]
    pub mode: ChatMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_kind: Option<String>,
    #[serde(default)]
    pub role: SessionRole,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at_ms: Option<u64>,
    pub id: String,
    pub title: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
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
    /// Saved before dispatch; retained when the provider outcome is uncertain.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_attempt: Option<ChatPendingAttempt>,
    /// A portable backup captured work whose outcome was not known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imported_interruption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imported_interruption_ack: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attempt_settlements: Vec<ChatAttemptSettlement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub completed_attempts: Vec<ChatCompletedAttempt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_start: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub context_seed: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatPendingAttempt {
    pub dispatch_id: String,
    pub request_id: String,
    /// Client identity permitted to request Stop for this particular attempt.
    /// Retries retain the original message request ID but must not reuse this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_request_id: Option<String>,
    pub message_index: usize,
    pub transcript_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_operation_id: Option<String>,
    /// Local process cleanup is confirmed, while the provider outcome remains unknown.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub local_cleanup_verified: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatCompletedAttempt {
    pub dispatch_id: String,
    pub request_id: String,
}

/// A terminal receipt or a confirmed pre-dispatch failure for an exact attempt.
#[derive(Clone, Serialize, Deserialize)]
pub struct ChatAttemptSettlement {
    pub operation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatch_id: Option<String>,
    pub transcript_id: String,
    pub entry_id: String,
    pub request_id: String,
    pub input_entry_id: String,
    pub kind: ChatAttemptSettlementKind,
    pub provider_group_exited: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub local_cleanup_verified: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatAttemptSettlementKind {
    Aborted,
    Completed,
    NotStarted,
    /// The user continued after verified local cleanup without replaying an unknown outcome.
    ContinuedUnknown,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ChatBranch {
    pub chat_id: String,
    pub message_count: usize,
    pub needs_seed: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ReviewReceipt {
    #[serde(default)]
    pub criteria: String,
    pub session_id: String,
    pub provider: String,
    pub head: Option<String>,
    pub patch_sha256: String,
    pub finished_at_ms: u64,
    pub verdict: String,
    pub findings: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RunStopIntent {
    pub generation: String,
    pub operation_id: String,
    pub transcript_id: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RunStopReceipt {
    pub generation: String,
    pub operation_id: String,
    pub transcript_id: String,
    pub entry_id: String,
    pub provider_group_exited: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub local_cleanup_verified: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_goal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_digest: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Run {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cleanup_unknown: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supervised_inflight: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_generation: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub initial_dispatched: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_prompt_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_terminal: Option<InitialRunTerminal>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_retry_claim: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_retry_stop: Option<RunStopIntent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<ChatMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_receipt: Option<ReviewReceipt>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub earlier_reviews: Vec<ReviewReceipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assigned_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignment_report: Option<String>,
    pub id: String,
    pub chat_id: String,
    pub goal: String,
    pub model: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_intent: Option<RunStopIntent>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stop_receipts: Vec<RunStopReceipt>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
    #[serde(default = "build_mode")]
    pub mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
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

#[derive(Clone, Serialize, Deserialize)]
pub struct InitialRunTerminal {
    pub generation: String,
    pub transcript_id: String,
    pub original_goal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
    pub kind: InitialRunTerminalKind,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub local_cleanup_verified: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_state: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InitialRunTerminalKind {
    NotStarted,
    ProviderFailure,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryMode {
    #[default]
    Review,
    Automatic,
    Direct,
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
    load_with_directory_sync(file, |directory| fs::File::open(directory)?.sync_all())
}

/// Recover workspace state using the host's directory-sync implementation.
pub fn load_with_directory_sync(
    file: &FsPath,
    sync_directory: impl Fn(&FsPath) -> io::Result<()>,
) -> io::Result<Workbench> {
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
                        replace_state_with_sync(
                            &file.with_extension("corrupt.json"),
                            &fs::read(file)?,
                            &sync_directory,
                        )?;
                    }
                    replace_state_with_sync(file, &backup, &sync_directory)?;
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
    store_with_directory_sync(file, data, |directory| {
        fs::File::open(directory)?.sync_all()
    })
}

/// Persist workspace state, using the host's directory-sync implementation.
/// The sync remains best-effort after a visible rename, matching `store`.
pub fn store_with_directory_sync(
    file: &FsPath,
    data: &Workbench,
    sync_directory: impl Fn(&FsPath) -> io::Result<()>,
) -> io::Result<()> {
    let bytes = if data
        .chats
        .iter()
        .any(|c| c.messages.iter().any(|m| m.native_entry.is_some()))
    {
        let mut projection = data.clone();
        for chat in &mut projection.chats {
            for message in &mut chat.messages {
                if message.native_entry.is_some() {
                    message.text.clear();
                }
            }
        }
        serde_json::to_vec(&projection)?
    } else {
        serde_json::to_vec(data)?
    };
    match read_state(file) {
        Ok((previous, _)) if previous == bytes => return Ok(()),
        Ok((previous, _)) => {
            replace_state_with_sync(
                &file.with_extension("previous.json"),
                &previous,
                &sync_directory,
            )?;
        }
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
            ) => {}
        Err(error) => return Err(error),
    }
    replace_state_with_sync(file, &bytes, &sync_directory)
}

fn replace_state_with_sync(
    file: &FsPath,
    bytes: &[u8],
    sync_directory: &impl Fn(&FsPath) -> io::Result<()>,
) -> io::Result<()> {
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
    let _ = sync_directory(directory);
    Ok(())
}

pub fn add_message(
    chat: &mut Chat,
    speaker: &str,
    text: impl Into<String>,
    run_id: Option<String>,
) {
    chat.messages.push(Message {
        context_reply: false,
        attempt_id: None,
        native_entry: None,
        native_text_bytes: None,
        recovery_of_run: None,
        recovery_run_event_count: None,
        turn_permissions: None,
        idle_for_exchange: None,
        assignment_status: None,
        speaker: speaker.into(),
        text: text.into(),
        run_id,
        related_chat: None,
        exchange: None,
        task_offer: None,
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

pub fn fixture_build_goal(goal: &str) -> bool {
    let goal = goal.to_ascii_lowercase();
    goal.contains("calendar.mjs")
        || (goal.contains("overlap") && (goal.contains("calendar") || goal.contains("booking")))
}

#[cfg(test)]
mod tests {
    use super::{Workbench, fs, load, store};
    #[test]
    fn host_sync_runs_after_each_published_state_without_rolling_it_back() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("state.json");
        let count = std::cell::Cell::new(0);
        let sync = |parent: &std::path::Path| {
            assert_eq!(parent, directory.path());
            assert!(file.exists());
            count.set(count.get() + 1);
            Err(std::io::Error::other("simulated sync failure"))
        };
        let original = Workbench::default();
        super::store_with_directory_sync(&file, &original, &sync).unwrap();
        assert_eq!(count.get(), 1);
        super::store_with_directory_sync(&file, &original, &sync).unwrap();
        assert_eq!(count.get(), 1);
        let mut next = original;
        next.projects.push(
            serde_json::from_value(serde_json::json!({
                "id":"changed", "name":"Changed", "root":"/tmp/example", "check":""
            }))
            .unwrap(),
        );
        super::store_with_directory_sync(&file, &next, &sync).unwrap();
        assert_eq!(count.get(), 3);
        assert_eq!(load(&file).unwrap().projects[0].id, "changed");
        assert!(
            load(&directory.path().join("state.previous.json"))
                .unwrap()
                .projects
                .is_empty()
        );
        fs::write(&file, b"{interrupted").unwrap();
        count.set(0);
        let restored = super::load_with_directory_sync(&file, &sync).unwrap();
        assert!(restored.projects.is_empty());
        assert_eq!(count.get(), 2);
        assert_eq!(
            fs::read(directory.path().join("state.corrupt.json")).unwrap(),
            b"{interrupted"
        );
    }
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
}

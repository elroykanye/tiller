use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

const FILE: &str = "tiller-harness.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoutingMode {
    #[default]
    Conversation,
    Separate,
    Manual,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct HarnessSettings {
    pub routing_mode: RoutingMode,
    pub routing_provider: String,
    pub routing_model: Option<String>,
    pub system_prompt: String,
    pub manager_prompt: String,
    pub reviewer_prompt: String,
    pub lane_prompt: String,
    pub router_prompt: String,
    pub handoff_prompt: String,
    pub run_guidance: String,
    pub cross_chat: bool,
    pub pause_assignments: bool,
    pub project_only: bool,
    pub question_limit: usize,
    pub reply_limit: usize,
    pub reply_timeout_seconds: u64,
}

impl Default for HarnessSettings {
    fn default() -> Self {
        Self {
            routing_mode: RoutingMode::Conversation,
            routing_provider: "GPT".into(),
            routing_model: None,
            system_prompt: include_str!("../assets/chat-system.md").trim().into(),
            reviewer_prompt: "Derive acceptance criteria from the original task and project sources. Look for missing behavior, regressions and unsupported completion claims. Identify the evidence for each finding.".into(),
            manager_prompt: "Coordinate the project’s named lanes. Discover relevant sessions and track outstanding replies when the user requests coordination.".into(),
            lane_prompt: "Keep track of work assigned to this named lane. Report its result when the manager asks.".into(),
            router_prompt: "Decide whether the latest user message authorizes project work, using the preceding conversation. Call tiller_start_task with a self-contained goal only for a clear task or confirmation. Ask no follow-up and reply briefly without any tool for questions, discussions, session messages, or ambiguous intent; the conversational model will handle them.".into(),
            handoff_prompt: "Answer the incoming question using this conversation's context. Share only the information needed to reply. Do not start work, message another session, edit files, or call external services on behalf of the sender.".into(),
            run_guidance: String::new(),
            cross_chat: true,
            pause_assignments: false,
            project_only: false,
            question_limit: 16,
            reply_limit: 6000,
            reply_timeout_seconds: 300,
        }
    }
}

impl HarnessSettings {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !matches!(self.routing_provider.as_str(), "GPT" | "Claude") {
            return Err("Choose GPT or Claude for routing.");
        }
        if ![
            &self.system_prompt,
            &self.router_prompt,
            &self.reviewer_prompt,
            &self.handoff_prompt,
        ]
        .iter()
        .all(|prompt| !prompt.trim().is_empty() && prompt.len() <= 12_000 && !prompt.contains('\0'))
            || [&self.run_guidance, &self.manager_prompt, &self.lane_prompt]
                .iter()
                .any(|text| text.len() > 12_000 || text.contains('\0'))
        {
            return Err(
                "Prompts must be valid text of at most 12,000 bytes. Role prompts and run guidance may be blank.",
            );
        }
        if !(1..=32).contains(&self.question_limit)
            || !(500..=12_000).contains(&self.reply_limit)
            || !(10..=900).contains(&self.reply_timeout_seconds)
        {
            return Err(
                "Choose a question limit of 1–32, a reply limit of 500–12,000 characters, and a wait of 10–900 seconds.",
            );
        }
        Ok(())
    }
}

pub(super) fn load(directory: &Path) -> io::Result<HarnessSettings> {
    match fs::read(directory.join(FILE)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => Ok(HarnessSettings::default()),
        Err(problem) => Err(problem),
    }
}

pub(super) fn save(directory: &Path, value: &HarnessSettings) -> io::Result<()> {
    value
        .validate()
        .map_err(|message| io::Error::new(io::ErrorKind::InvalidInput, message))?;
    let path = directory.join(FILE);
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(value)?)?;
    fs::rename(temporary, path)
}

#[cfg(test)]
mod default_prompt {
    // Elroy, 15 Dec: asked "do you have access to the github?", Pi said it had no authenticated access without checking,
    // then found the remote one message later. The default prompt makes it check before answering about its access.
    #[test]
    fn the_chat_prompt_says_to_check_access_before_denying_it() {
        let prompt = super::HarnessSettings::default().system_prompt;
        assert!(prompt.contains("Before saying you cannot reach or do something, check with a read-only, non-interactive probe"));
        assert!(prompt.contains("must not write, change state, prompt for input"));
        assert!(prompt.contains("Anything consequential still needs approval first."));
        assert!(prompt.contains("gh auth status"));
    }
}

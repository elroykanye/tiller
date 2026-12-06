use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path, sync::Mutex};

const FILE_NAME: &str = "tiller-pi-launch.json";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thinking {
    #[default]
    Inherit,
    Off,
    Minimal,
    Low,
    Medium,
    High,
    XHigh,
    Max,
}

impl Thinking {
    pub(super) fn flag(self) -> Option<&'static str> {
        match self {
            Self::Inherit => None,
            Self::Off => Some("off"),
            Self::Minimal => Some("minimal"),
            Self::Low => Some("low"),
            Self::Medium => Some("medium"),
            Self::High => Some("high"),
            Self::XHigh => Some("xhigh"),
            Self::Max => Some("max"),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PiModelProfile {
    pub gpt_model: Option<String>,
    pub claude_model: Option<String>,
    pub thinking: Thinking,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PiModelProfiles {
    pub chat: PiModelProfile,
    pub build: PiModelProfile,
    pub review: PiModelProfile,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PiSettings {
    pub profiles: PiModelProfiles,
    pub thinking: Thinking,
    pub gpt_model: Option<String>,
    pub claude_model: Option<String>,
    pub context_files: bool,
    pub project_resources: bool,
    pub extensions: bool,
    pub native_mcp: bool,
    pub skills: bool,
    pub prompt_templates: bool,
    pub themes: bool,
    pub offline_catalog: bool,
    pub long_cache: bool,
    pub capture_requests: bool,
    pub directory_listing: bool,
    pub file_search: bool,
    pub native_tool_search: bool,
}

impl Default for PiSettings {
    fn default() -> Self {
        Self {
            profiles: PiModelProfiles::default(),
            thinking: Thinking::Inherit,
            gpt_model: None,
            claude_model: None,
            context_files: true,
            project_resources: true,
            extensions: true,
            native_mcp: true,
            skills: true,
            prompt_templates: true,
            themes: true,
            offline_catalog: false,
            long_cache: false,
            capture_requests: true,
            directory_listing: true,
            file_search: true,
            native_tool_search: true,
        }
    }
}

pub(super) fn load(directory: &Path) -> io::Result<Mutex<PiSettings>> {
    let settings = match fs::read(directory.join(FILE_NAME)) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => PiSettings::default(),
        Err(problem) => return Err(problem),
    };
    Ok(Mutex::new(settings))
}

pub(super) fn save(directory: &Path, settings: &PiSettings) -> io::Result<()> {
    let path = directory.join(FILE_NAME);
    let temp = path.with_extension("tmp");
    fs::write(&temp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(temp, path)
}

use crate::Tool;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use secret_service::{EncryptionType, SecretService};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    time::Duration,
};

const DEADLINE: Duration = Duration::from_secs(3);

pub(crate) struct Keyring {
    profile: String,
    forget_requests: PathBuf,
}

impl Keyring {
    pub(crate) fn new(runtime: &Path) -> Self {
        let path = runtime
            .canonicalize()
            .unwrap_or_else(|_| runtime.to_owned());
        Self {
            profile: URL_SAFE_NO_PAD.encode(Sha256::digest(path.as_os_str().as_encoded_bytes())),
            forget_requests: path.join("integration-sign-outs"),
        }
    }

    fn provider(tool: Tool) -> &'static str {
        match tool {
            Tool::Slack => "slack",
            Tool::Jira => "jira",
            Tool::Gmail => "gmail",
            Tool::GitHub => "github",
            Tool::Calendar => "calendar",
            Tool::Bitbucket => "bitbucket",
            Tool::Confluence => "confluence",
            Tool::Figma => "figma",
            Tool::Linear => "linear",
        }
    }

    fn attributes<'a>(&'a self, tool: Tool, registration: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([
            ("application", "io.github.elroykanye.tiller"),
            ("kind", "integration-oauth-v1"),
            ("profile", &self.profile),
            ("provider", Self::provider(tool)),
            ("registration", registration),
        ])
    }

    fn request_path(&self, tool: Tool, registration: &str) -> PathBuf {
        let provider = Self::provider(tool);
        self.forget_requests
            .join(format!("{provider}-{registration}"))
    }

    pub(crate) fn queue_forget(&self, tool: Tool, registration: &str) -> io::Result<()> {
        fs::create_dir_all(&self.forget_requests)?;
        let path = self.request_path(tool, registration);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            Ok(_) => Ok(()),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn forget_queued(&self, tool: Tool, registration: &str) -> io::Result<bool> {
        self.request_path(tool, registration).try_exists()
    }

    pub(crate) fn clear_forget(&self, tool: Tool, registration: &str) -> io::Result<()> {
        match fs::remove_file(self.request_path(tool, registration)) {
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }

    pub(crate) async fn load(&self, tool: Tool, registration: &str) -> Result<Option<Vec<u8>>, ()> {
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let result = service
                .search_items(self.attributes(tool, registration))
                .await
                .map_err(|_| ())?;
            if !result.locked.is_empty() {
                return Err(());
            }
            match result.unlocked.as_slice() {
                [] => Ok(None),
                [item] => item.get_secret().await.map(Some).map_err(|_| ()),
                _ => Err(()),
            }
        })
        .await
        .map_err(|_| ())?
    }

    pub(crate) async fn save(
        &self,
        tool: Tool,
        registration: &str,
        bytes: &[u8],
    ) -> Result<(), ()> {
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let attributes = self.attributes(tool, registration);
            let result = service
                .search_items(attributes.clone())
                .await
                .map_err(|_| ())?;
            if !result.locked.is_empty() {
                return Err(());
            }
            match result.unlocked.as_slice() {
                [item] => item
                    .set_secret(bytes, "application/json")
                    .await
                    .map_err(|_| ())?,
                [] => {
                    let collection = service.get_default_collection().await.map_err(|_| ())?;
                    collection.ensure_unlocked().await.map_err(|_| ())?;
                    let label = format!("Tiller integration ({})", attributes["provider"]);
                    collection
                        .create_item(&label, attributes, bytes, true, "application/json")
                        .await
                        .map_err(|_| ())?;
                }
                _ => return Err(()),
            }
            Ok(())
        })
        .await
        .map_err(|_| ())?
    }

    pub(crate) async fn forget(&self, tool: Tool, registration: &str) -> Result<(), ()> {
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let result = service
                .search_items(self.attributes(tool, registration))
                .await
                .map_err(|_| ())?;
            if !result.locked.is_empty() {
                return Err(());
            }
            for item in result.unlocked {
                item.delete().await.map_err(|_| ())?;
            }
            Ok(())
        })
        .await
        .map_err(|_| ())?
    }
}

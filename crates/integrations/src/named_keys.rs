//! Named credentials stored only in the system Secret Service: script keys, and Pi provider keys under their own kind.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use secret_service::{EncryptionType, SecretService};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::Path, time::Duration};

const DEADLINE: Duration = Duration::from_secs(3);
/// What to do when the keyring is locked or does not answer.
pub const UNLOCK: &str = "Unlock the system keyring and try again.";

pub fn valid_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && (bytes[0].is_ascii_uppercase() || bytes[0] == b'_')
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
        && !matches!(
            name,
            "PATH"
                | "HOME"
                | "SHELL"
                | "ENV"
                | "BASH_ENV"
                | "SHELLOPTS"
                | "NODE_OPTIONS"
                | "PYTHONPATH"
                | "PYTHONHOME"
                | "RUSTUP_HOME"
                | "CARGO_HOME"
        )
        && !name.starts_with("LD_")
        && !name.starts_with("DYLD_")
        && !name.starts_with("GIT_")
}

fn valid_provider(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// Which keys a store holds. Every lookup carries the kind, so script connectors never see a provider key.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Script,
    Provider,
    /// A variable of one MCP server, named "server/NAME".
    Server,
}

fn valid_server_variable(name: &str) -> bool {
    name.split_once('/').is_some_and(|(server, variable)| {
        !server.is_empty()
            && server.len() <= 48
            && server
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            && valid_name(variable)
    })
}

pub struct NamedKeys {
    profile: String,
    kind: Kind,
}
impl NamedKeys {
    /// Keys for script connectors, named like environment variables.
    pub fn new(runtime: &Path) -> Self {
        Self::of(runtime, Kind::Script)
    }
    /// API keys for Pi's model providers, named by provider id.
    pub fn providers(runtime: &Path) -> Self {
        Self::of(runtime, Kind::Provider)
    }
    /// Variables typed for one MCP server, named "server/NAME". Scripts and providers never see them.
    pub fn servers(runtime: &Path) -> Self {
        Self::of(runtime, Kind::Server)
    }
    fn valid(&self, name: &str) -> bool {
        match self.kind {
            Kind::Server => valid_server_variable(name),
            Kind::Script => valid_name(name),
            Kind::Provider => valid_provider(name),
        }
    }
    fn accepts(&self, name: &str, value: &str) -> bool {
        self.valid(name)
            && !value.is_empty()
            && match self.kind {
                Kind::Script => value.len() <= 16384 && !value.contains('\0'),
                // The same limits the engine applies before handing a key to Pi.
                Kind::Provider | Kind::Server => {
                    value.len() <= 8192 && !value.chars().any(char::is_control)
                }
            }
    }
    fn of(runtime: &Path, kind: Kind) -> Self {
        let path = runtime
            .canonicalize()
            .unwrap_or_else(|_| runtime.to_owned());
        Self {
            profile: URL_SAFE_NO_PAD.encode(Sha256::digest(path.as_os_str().as_encoded_bytes())),
            kind,
        }
    }
    fn attrs<'a>(&'a self, name: Option<&'a str>) -> HashMap<&'a str, &'a str> {
        let mut attrs = HashMap::from([
            ("application", "io.github.elroykanye.tiller"),
            (
                "kind",
                match self.kind {
                    Kind::Script => "script-key-v1",
                    Kind::Provider => "provider-key-v1",
                    Kind::Server => "mcp-variable-v1",
                },
            ),
            ("profile", self.profile.as_str()),
        ]);
        if let Some(name) = name {
            attrs.insert("name", name);
        }
        attrs
    }
    /// Every saved name and whether the keyring keeps it locked. A name is an attribute, readable while its key is not.
    pub async fn saved(&self) -> Result<Vec<(String, bool)>, String> {
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let items = service
                .search_items(self.attrs(None))
                .await
                .map_err(|_| ())?;
            let mut names = Vec::new();
            for (items, locked) in [(items.unlocked, false), (items.locked, true)] {
                for item in items {
                    let attrs = item.get_attributes().await.map_err(|_| ())?;
                    let name = attrs
                        .get("name")
                        .filter(|name| self.valid(name))
                        .ok_or(())?;
                    names.push((name.clone(), locked));
                }
            }
            names.sort();
            if names.windows(2).any(|rows| rows[0].0 == rows[1].0) {
                return Err(());
            }
            Ok(names)
        })
        .await
        .map_err(|_| UNLOCK.to_owned())?
        .map_err(|()| UNLOCK.into())
    }
    /// The saved names, or an error while any of them is locked.
    pub async fn list(&self) -> Result<Vec<String>, String> {
        let saved = self.saved().await?;
        if saved.iter().any(|(_, locked)| *locked) {
            return Err(UNLOCK.into());
        }
        Ok(saved.into_iter().map(|(name, _)| name).collect())
    }
    pub async fn save(&self, name: &str, value: &str) -> Result<(), String> {
        if !self.accepts(name, value) {
            return Err(match self.kind {
                Kind::Script => "Choose a valid key name and a non-empty value under 16 KiB.",
                Kind::Provider => "Enter the provider key on one line, under 8 KiB.",
                Kind::Server => "Enter the value on one line, under 8 KiB.",
            }
            .into());
        }
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let attrs = self.attrs(Some(name));
            let items = service.search_items(attrs.clone()).await.map_err(|_| ())?;
            if !items.locked.is_empty() {
                return Err(());
            }
            match items.unlocked.as_slice() {
                [] => {
                    let collection = service.get_default_collection().await.map_err(|_| ())?;
                    collection.ensure_unlocked().await.map_err(|_| ())?;
                    collection
                        .create_item(
                            &match self.kind {
                                Kind::Script => format!("Tiller script key ({name})"),
                                Kind::Provider => format!("Tiller provider key ({name})"),
                                Kind::Server => format!("Tiller MCP server variable ({name})"),
                            },
                            attrs,
                            value.as_bytes(),
                            true,
                            "text/plain",
                        )
                        .await
                        .map_err(|_| ())?;
                }
                [item] => item
                    .set_secret(value.as_bytes(), "text/plain")
                    .await
                    .map_err(|_| ())?,
                _ => return Err(()),
            }
            Ok(())
        })
        .await
        .map_err(|_| UNLOCK.to_owned())?
        .map_err(|()| UNLOCK.into())
    }
    pub async fn load(&self, name: &str) -> Result<String, String> {
        if !self.valid(name) {
            return Err("Invalid key name.".into());
        }
        let bytes = tokio::time::timeout(DEADLINE, async {
            let silent = |_| "The system keyring did not answer. Unlock it and try again.".to_owned();
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(silent)?;
            let items = service
                .search_items(self.attrs(Some(name)))
                .await
                .map_err(silent)?;
            if !items.locked.is_empty() {
                return Err("The system keyring is locked. Unlock it and try again.".to_owned());
            }
            match items.unlocked.as_slice() {
                [item] => item.get_secret().await.map_err(silent),
                [] => Err(format!("The key {name} is missing. Save it in Settings, then try again.")),
                _ => Err(format!("The key {name} is saved more than once. Remove it in Settings, then save it again.")),
            }
        })
        .await
        .map_err(|_| "The system keyring did not answer. Unlock it and try again.".to_owned())??;
        let value = String::from_utf8(bytes).map_err(|_| "The stored key is invalid.")?;
        if !self.accepts(name, &value) {
            return Err("The stored key is invalid.".into());
        }
        Ok(value)
    }
    pub async fn delete(&self, name: &str) -> Result<(), String> {
        if !self.valid(name) {
            return Err("Invalid key name.".into());
        }
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let items = service
                .search_items(self.attrs(Some(name)))
                .await
                .map_err(|_| ())?;
            if !items.locked.is_empty() {
                return Err(());
            }
            for item in items.unlocked {
                item.delete().await.map_err(|_| ())?;
            }
            Ok(())
        })
        .await
        .map_err(|_| UNLOCK.to_owned())?
        .map_err(|()| UNLOCK.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn key_names_cannot_override_process_configuration() {
        assert!(valid_name("JIRA_TOKEN"));
        assert!(!valid_name("PATH"));
        assert!(!valid_name("LD_PRELOAD"));
        assert!(!valid_name("NODE_OPTIONS"));
        assert!(!valid_name("not-valid"));
    }
    #[test]
    fn provider_keys_take_pi_provider_ids_and_one_line_values() {
        let providers = NamedKeys::providers(Path::new("/nonexistent"));
        for id in ["openai", "google", "openrouter", "amazon-bedrock", "x.ai_1"] {
            assert!(providers.accepts(id, "value"), "{id}");
        }
        for id in ["", "open ai", "../x", &"p".repeat(129)] {
            assert!(!providers.accepts(id, "value"), "{id}");
        }
        assert!(!providers.accepts("openai", "two\nlines") && !providers.accepts("openai", ""));
        assert!(!providers.accepts("openai", &"k".repeat(8193)));
        // Script keys keep their own names and limits.
        let scripts = NamedKeys::new(Path::new("/nonexistent"));
        assert!(scripts.accepts("JIRA_TOKEN", "two\nlines") && !scripts.accepts("openai", "value"));
        assert_ne!(providers.attrs(None)["kind"], scripts.attrs(None)["kind"]);
    }
    #[test]
    fn a_server_variable_is_named_by_its_server_and_fits_no_other_kind() {
        let servers = NamedKeys::servers(Path::new("/nonexistent"));
        assert!(servers.accepts("my-server/API_TOKEN", "value") && servers.accepts("a/_X", "v"));
        for name in [
            "API_TOKEN",
            "/API_TOKEN",
            "a/",
            "a/b/C",
            "a b/C",
            "a/LD_PRELOAD",
            "a/token",
        ] {
            assert!(!servers.accepts(name, "value"), "{name}");
        }
        assert!(!servers.accepts("a/TOKEN", "two\nlines"));
        assert!(
            !NamedKeys::new(Path::new("/nonexistent")).valid("a/TOKEN")
                && !NamedKeys::providers(Path::new("/nonexistent")).valid("a/TOKEN")
        );
        assert_eq!(servers.attrs(None)["kind"], "mcp-variable-v1");
    }
    // A script connector must never see a provider key, and the other way round.
    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn provider_keys_and_script_keys_never_see_each_other() {
        let root = std::env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let home = std::path::PathBuf::from(&root).join("profile-kinds");
        std::fs::create_dir_all(&home).unwrap();
        let (scripts, providers) = (NamedKeys::new(&home), NamedKeys::providers(&home));
        providers.save("openai", "fixture-provider").await.unwrap();
        scripts.save("JIRA_TOKEN", "fixture-script").await.unwrap();
        assert_eq!(providers.list().await.unwrap(), ["openai"]);
        assert_eq!(scripts.list().await.unwrap(), ["JIRA_TOKEN"]);
        assert_eq!(providers.load("openai").await.unwrap(), "fixture-provider");
        assert!(
            scripts.load("openai").await.is_err() && providers.load("JIRA_TOKEN").await.is_err()
        );
        providers.delete("openai").await.unwrap();
        assert!(providers.list().await.unwrap().is_empty());
        assert_eq!(scripts.list().await.unwrap(), ["JIRA_TOKEN"]);
        scripts.delete("JIRA_TOKEN").await.unwrap();
    }
    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn named_keys_are_isolated_and_never_list_values() {
        let root = std::env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let a = std::path::PathBuf::from(&root).join("profile-a");
        let b = std::path::PathBuf::from(&root).join("profile-b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let one = NamedKeys::new(&a);
        let two = NamedKeys::new(&b);
        one.save("JIRA_TOKEN", "fixture-value").await.unwrap();
        assert_eq!(one.list().await.unwrap(), ["JIRA_TOKEN"]);
        assert!(two.list().await.unwrap().is_empty());
        assert_eq!(one.load("JIRA_TOKEN").await.unwrap(), "fixture-value");
        one.delete("JIRA_TOKEN").await.unwrap();
        assert!(one.list().await.unwrap().is_empty());
    }
    // Walk of 17 Dec: one sentence covered both, and did not say which key.
    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_missing_key_and_a_locked_keyring_read_differently() {
        let root = std::env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let home = std::path::PathBuf::from(&root).join("profile-words");
        std::fs::create_dir_all(&home).unwrap();
        let keys = NamedKeys::new(&home);
        keys.save("JIRA_TOKEN", "fixture-value").await.unwrap();
        let missing = keys.load("OTHER_TOKEN").await.unwrap_err();
        assert!(
            missing.contains("OTHER_TOKEN")
                && missing.contains("missing")
                && !missing.contains("locked"),
            "{missing}"
        );
        let locked = std::process::Command::new("gdbus")
            .args([
                "call",
                "--session",
                "-d",
                "org.freedesktop.secrets",
                "-o",
                "/org/freedesktop/secrets",
                "-m",
                "org.freedesktop.Secret.Service.Lock",
                "['/org/freedesktop/secrets/collection/login']",
            ])
            .output()
            .unwrap();
        assert!(
            locked.status.success(),
            "the fixture keyring was not locked"
        );
        let locked = keys.load("JIRA_TOKEN").await.unwrap_err();
        assert!(
            locked.contains("locked") && !locked.contains("missing"),
            "{locked}"
        );
    }
}

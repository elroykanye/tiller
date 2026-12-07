//! Named script credentials stored only in the system Secret Service.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use secret_service::{EncryptionType, SecretService};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, path::Path, time::Duration};

const DEADLINE: Duration = Duration::from_secs(3);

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

pub struct NamedKeys {
    profile: String,
}
impl NamedKeys {
    pub fn new(runtime: &Path) -> Self {
        let path = runtime
            .canonicalize()
            .unwrap_or_else(|_| runtime.to_owned());
        Self {
            profile: URL_SAFE_NO_PAD.encode(Sha256::digest(path.as_os_str().as_encoded_bytes())),
        }
    }
    fn attrs<'a>(&'a self, name: Option<&'a str>) -> HashMap<&'a str, &'a str> {
        let mut attrs = HashMap::from([
            ("application", "io.github.elroykanye.tiller"),
            ("kind", "script-key-v1"),
            ("profile", self.profile.as_str()),
        ]);
        if let Some(name) = name {
            attrs.insert("name", name);
        }
        attrs
    }
    pub async fn list(&self) -> Result<Vec<String>, String> {
        tokio::time::timeout(DEADLINE, async {
            let service = SecretService::connect(EncryptionType::Dh)
                .await
                .map_err(|_| ())?;
            let items = service
                .search_items(self.attrs(None))
                .await
                .map_err(|_| ())?;
            if !items.locked.is_empty() {
                return Err(());
            }
            let mut names = Vec::new();
            for item in items.unlocked {
                let attrs = item.get_attributes().await.map_err(|_| ())?;
                let name = attrs
                    .get("name")
                    .filter(|name| valid_name(name))
                    .ok_or(())?;
                names.push(name.clone());
            }
            names.sort();
            if names.windows(2).any(|rows| rows[0] == rows[1]) {
                return Err(());
            }
            Ok(names)
        })
        .await
        .map_err(|_| "Unlock the system keyring and try again.".to_owned())?
        .map_err(|_| "Unlock the system keyring and try again.".into())
    }
    pub async fn save(&self, name: &str, value: &str) -> Result<(), String> {
        if !valid_name(name) || value.is_empty() || value.len() > 16384 || value.contains('\0') {
            return Err("Choose a valid key name and a non-empty value under 16 KiB.".into());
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
                            &format!("Tiller script key ({name})"),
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
        .map_err(|_| "Unlock the system keyring and try again.".to_owned())?
        .map_err(|_| "Unlock the system keyring and try again.".into())
    }
    pub async fn load(&self, name: &str) -> Result<String, String> {
        if !valid_name(name) {
            return Err("Invalid key name.".into());
        }
        let bytes = tokio::time::timeout(DEADLINE, async {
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
            match items.unlocked.as_slice() {
                [item] => item.get_secret().await.map_err(|_| ()),
                _ => Err(()),
            }
        })
        .await
        .map_err(|_| "The key is missing or the system keyring is locked.".to_owned())?
        .map_err(|_| "The key is missing or the system keyring is locked.".to_owned())?;
        let value = String::from_utf8(bytes).map_err(|_| "The stored key is invalid.")?;
        if value.is_empty() || value.len() > 16384 || value.contains('\0') {
            return Err("The stored key is invalid.".into());
        }
        Ok(value)
    }
    pub async fn delete(&self, name: &str) -> Result<(), String> {
        if !valid_name(name) {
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
        .map_err(|_| "Unlock the system keyring and try again.".to_owned())?
        .map_err(|_| "Unlock the system keyring and try again.".into())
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
}

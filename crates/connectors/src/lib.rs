pub mod scripts;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs, io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::{NamedTempFile, TempDir};
use url::Url;

#[derive(Clone, Deserialize, Serialize)]
pub struct Server {
    pub name: String,
    #[serde(flatten)]
    pub transport: Transport,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Transport {
    Http {
        #[serde(
            default,
            rename = "piAccount",
            skip_serializing_if = "std::ops::Not::not"
        )]
        pi_account: bool,
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        oauth: Option<OAuth>,
        #[serde(default, rename = "headerKeyRefs", skip_serializing_if = "BTreeMap::is_empty")]
        header_key_refs: BTreeMap<String, HeaderKeyRef>,
    },
    Stdio {
        command: String,
        args: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mounts: Vec<String>,
        #[serde(default, rename = "envKeyRefs", skip_serializing_if = "BTreeMap::is_empty")]
        env_key_refs: BTreeMap<String, String>,
    },
    Pi {
        project: String,
        #[serde(rename = "piName")]
        pi_name: String,
        scope: String,
        kind: String,
    },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct HeaderKeyRef {
    pub key: String,
    #[serde(default)]
    pub prefix: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub callback_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

pub fn browser_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https"
                || url.scheme() == "http"
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    })
}

impl Server {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.name.is_empty()
            || self.name.len() > 48
            || !self
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
        {
            return Err("Use 1–48 letters, numbers, hyphens or underscores for the name.");
        }
        match &self.transport {
            Transport::Pi { project, pi_name, scope, kind } => {
                let valid = |value: &str| !value.is_empty() && value.len() <= 64 && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b));
                if !valid(project) || !valid(pi_name) || !matches!(scope.as_str(), "global" | "project") || !matches!(kind.as_str(), "http" | "stdio") { return Err("Invalid Pi connector reference."); }
                Ok(())
            }
            Transport::Http { url, oauth, header_key_refs, .. } => {
                if header_key_refs.len() > 32 || header_key_refs.iter().any(|(header, reference)| {
                    header.is_empty() || header.len() > 128 || !header.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        || !safe_key(&reference.key) || !matches!(reference.prefix.as_str(), "" | "Bearer ")
                }) { return Err("Use valid header names and named keys."); }
                if !browser_url(url) || url.len() > 2048 {
                    return Err("Use an HTTPS MCP server URL or an HTTP loopback URL.");
                }
                if let Some(oauth) = oauth {
                    if oauth.client_id.as_deref().is_some_and(|id| {
                        id.trim().is_empty() || id.len() > 256 || id.contains(char::is_control)
                    }) {
                        return Err("Enter a valid OAuth client ID.");
                    }
                    if oauth.callback_url.as_deref().is_some_and(|url| {
                        !browser_url(url) || !url.starts_with("http://") || url.len() > 2048
                    }) {
                        return Err("The OAuth callback must use a local HTTP URL.");
                    }
                    if oauth.scope.as_deref().is_some_and(|scope| {
                        scope.len() > 2048
                            || scope.split(' ').any(|token| {
                                token.is_empty()
                                    || !token.bytes().all(
                                        |byte| matches!(byte, b'!' | b'#'..=b'[' | b']'..=b'~'),
                                    )
                            })
                    }) {
                        return Err("Enter valid OAuth scopes separated by spaces.");
                    }
                }
                Ok(())
            }
            Transport::Stdio {
                command,
                args,
                mounts,
                env_key_refs,
            } if command.trim().is_empty()
                || command.contains(char::is_control)
                || command.len() > 512
                || mounts.len() > 20
                || mounts.iter().any(|path| {
                    path.len() > 2048
                        || !(path.starts_with('/') || path.starts_with("~/"))
                        || path.contains(char::is_control)
                })
                || args.len() > 32
                || args
                    .iter()
                    .any(|arg| arg.contains('\0') || arg.len() > 2048)
                || env_key_refs.len() > 32
                || env_key_refs.iter().any(|(name, key)| !safe_key(name) || !safe_key(key)) =>
            {
                Err("Enter one executable and its arguments separately.")
            }
            _ => Ok(()),
        }
    }

    fn config(&self) -> Value {
        serde_json::to_value(&self.transport).expect("serializable transport")
    }
}

fn safe_key(name: &str) -> bool {
    let b = name.as_bytes();
    !b.is_empty() && b.len() <= 64 && (b[0].is_ascii_uppercase() || b[0] == b'_')
        && b.iter().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == b'_')
        && !matches!(name, "PATH" | "HOME" | "SHELL" | "ENV" | "BASH_ENV" | "SHELLOPTS" | "NODE_OPTIONS" | "PYTHONPATH" | "PYTHONHOME" | "RUSTUP_HOME" | "CARGO_HOME")
        && !name.starts_with("LD_") && !name.starts_with("DYLD_") && !name.starts_with("GIT_")
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Catalog {
    pub servers: BTreeMap<String, Server>,
    pub projects: BTreeMap<String, BTreeMap<String, Vec<String>>>,
}

impl Catalog {
    pub fn add(&mut self, server: Server) -> Result<(), &'static str> {
        server.validate()?;
        let namespace = server.name.replace('-', "_");
        if self
            .servers
            .keys()
            .any(|key| key.replace('-', "_") == namespace)
        {
            return Err("A server already uses this name.");
        }
        if self.servers.len() >= 64 {
            return Err("Remove a server before adding another.");
        }
        self.servers.insert(server.name.clone(), server);
        Ok(())
    }

    pub fn remove(&mut self, name: &str) {
        self.servers.remove(name);
        for project in self.projects.values_mut() {
            project.remove(name);
        }
    }

    pub fn session_config(&self, project: &str) -> Vec<Value> {
        self.projects.get(project).into_iter().flatten().filter_map(|(name, tools)| {
            let server = self.servers.get(name)?;
            if matches!(&server.transport, Transport::Pi { project: source, .. } if source != project) { return None; }
            if tools.is_empty() { return None; }
            let mut config = server.config();
            config["exposure"] = json!("hidden");
            config["toolExposure"] = Value::Object(
                tools.iter().map(|name| (name.clone(), json!("direct"))).collect()
            );
            Some(json!({"name": name, "config": config, "source": "Tiller", "scope": "extension"}))
        }).collect()
    }
}

pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn open(root: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(root.join("operations"))?;
        fs::create_dir_all(root.join("stdio"))?;
        fs::create_dir_all(root.join("history"))?;
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        fs::set_permissions(root.join("operations"), fs::Permissions::from_mode(0o700))?;
        fs::set_permissions(root.join("stdio"), fs::Permissions::from_mode(0o700))?;
        fs::set_permissions(root.join("history"), fs::Permissions::from_mode(0o700))?;
        // The desktop process holds the workspace lock before opening this store.
        for entry in fs::read_dir(root.join("operations"))? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(Self { root })
    }

    /// Attach a managed terminal to the connector directory prepared by its daemon.
    pub fn attach(root: PathBuf) -> io::Result<Self> {
        if !root.join("operations").is_dir() {
            return Err(io::Error::other("Connector service is unavailable"));
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn load(&self) -> io::Result<Catalog> {
        match fs::read(self.root.join("catalog.json")) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Catalog::default()),
            Err(error) => Err(error),
        }
    }

    pub fn save(&self, catalog: &Catalog) -> io::Result<()> {
        atomic_json(&self.root.join("catalog.json"), catalog)
    }

    pub fn probe(&self, server: &Server) -> io::Result<TempDir> {
        let dir = tempfile::tempdir_in(self.root.join("operations"))?;
        atomic_json(
            &dir.path().join("mcp.json"),
            &json!({
                "mcpServers": { (server.name.clone()): server.config() },
                "autoEnableCodemode": false
            }),
        )?;
        Ok(dir)
    }

    pub fn session(
        &self,
        config: &[Value],
        project: &str,
        owner: &str,
        kind: &str,
    ) -> io::Result<TempDir> {
        let dir = tempfile::tempdir_in(self.root.join("operations"))?;
        atomic_json(
            &dir.path().join("session.json"),
            &json!({
                "servers": config, "project": project, "owner": owner, "kind": kind
            }),
        )?;
        Ok(dir)
    }

    pub fn approvals(&self) -> io::Result<Vec<Approval>> {
        let mut result = Vec::new();
        for entry in fs::read_dir(self.root.join("operations"))? {
            let dir = entry?.path();
            let Some(id) = dir.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if let Some(approval) = self.approval(id) {
                result.push(approval);
            }
        }
        Ok(result)
    }

    fn approval(&self, id: &str) -> Option<Approval> {
        if !id.starts_with(".tmp") || !id[4..].bytes().all(|c| c.is_ascii_alphanumeric()) {
            return None;
        }
        let dir = self.root.join("operations").join(id);
        let session: Value =
            serde_json::from_slice(&fs::read(dir.join("session.json")).ok()?).ok()?;
        let request: Value =
            serde_json::from_slice(&fs::read(dir.join("request.json")).ok()?).ok()?;
        if dir.join("decision.json").exists() {
            return None;
        }
        Some(Approval {
            id: id.to_owned(),
            project: session["project"].as_str()?.to_owned(),
            owner: session["owner"].as_str()?.to_owned(),
            kind: session["kind"].as_str()?.to_owned(),
            request,
        })
    }

    pub fn decide(&self, id: &str, nonce: &str, allow: bool) -> io::Result<bool> {
        let Some(approval) = self.approval(id) else {
            return Ok(false);
        };
        if approval.request["nonce"].as_str() != Some(nonce)
            || !valid_key(nonce)
            || !valid_key(&approval.project)
        {
            return Ok(false);
        }
        let dir = self.root.join("operations").join(id);
        if allow {
            let session: Value = serde_json::from_slice(&fs::read(dir.join("session.json"))?)?;
            if session["servers"] != json!(self.load()?.session_config(&approval.project)) {
                return Ok(false);
            }
        }
        let Some(tool) = approval.request["tool"]
            .as_str()
            .filter(|tool| tool.starts_with("mcp__"))
        else {
            return Ok(false);
        };
        let history = self.root.join("history").join(&approval.project);
        fs::create_dir_all(&history)?;
        fs::set_permissions(&history, fs::Permissions::from_mode(0o700))?;
        let receipt = history.join(format!("{nonce}.json"));
        let entry = DecisionRecord {
            nonce: nonce.to_owned(),
            tool: tool.to_owned(),
            owner: approval.owner,
            kind: approval.kind,
            allow,
            timestamp_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            outcome: None,
        };
        let mut file = NamedTempFile::new_in(&history)?;
        serde_json::to_writer(&mut file, &entry)?;
        file.as_file().sync_all()?;
        match file.persist_noclobber(&receipt) {
            Ok(_) => {}
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => return Ok(false),
            Err(error) => return Err(error.error),
        }
        // The permission file is a hard link to the durable record. A tool cannot receive
        // permission before its decision has been written.
        fs::File::open(&history)?.sync_all()?;
        fs::File::open(self.root.join("history"))?.sync_all()?;
        fs::File::open(&self.root)?.sync_all()?;
        match fs::hard_link(receipt, dir.join("decision.json")) {
            Ok(()) => Ok(true),
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound
                ) =>
            {
                Ok(false)
            }
            Err(error) => Err(error),
        }
    }

    pub fn history(&self, project: &str) -> io::Result<Vec<DecisionRecord>> {
        if !valid_key(project) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid project ID.",
            ));
        }
        let directory = self.root.join("history").join(project);
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut records = Vec::new();
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name();
            let Some(nonce) = name
                .to_str()
                .and_then(|name| name.strip_suffix(".json"))
                .filter(|name| valid_key(name))
            else {
                continue;
            };
            let mut record: DecisionRecord = serde_json::from_slice(&fs::read(entry.path())?)?;
            if record.allow {
                record.outcome = match fs::read(directory.join(format!("{nonce}.result.json"))) {
                    Ok(bytes) => serde_json::from_slice(&bytes).ok(),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                    Err(error) => return Err(error),
                };
            }
            records.push(record);
        }
        records.sort_unstable_by(|left, right| {
            (right.timestamp_ms, &right.nonce).cmp(&(left.timestamp_ms, &left.nonce))
        });
        Ok(records)
    }
}

#[derive(Serialize)]
pub struct Approval {
    pub id: String,
    pub project: String,
    pub owner: String,
    pub kind: String,
    pub request: Value,
}

#[derive(Deserialize, Serialize)]
pub struct DecisionRecord {
    pub nonce: String,
    pub tool: String,
    pub owner: String,
    pub kind: String,
    pub allow: bool,
    pub timestamp_ms: u64,
    pub outcome: Option<Outcome>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    ReportedSuccess,
    ReportedError,
}

fn valid_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
}

fn atomic_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let mut file = NamedTempFile::new_in(path.parent().expect("path inside connector store"))?;
    serde_json::to_writer(&mut file, value)?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_failure_leaves_the_tool_without_permission() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open(temp.path().join("connectors")).unwrap();
        let lease = store.session(&[], "project", "chat", "chat").unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({
                "nonce":"request", "tool":"mcp__fixture__send", "input":{}
            }),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        fs::write(store.root().join("history/project"), "unavailable").unwrap();
        assert!(store.decide(&approval.id, "request", true).is_err());
        assert!(!lease.path().join("decision.json").exists());
    }

    #[test]
    fn approval_history_survives_session_cleanup_and_omits_arguments() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("connectors");
        let store = Store::open(root.clone()).unwrap();
        let lease = store.session(&[], "project", "chat-id", "chat").unwrap();
        atomic_json(&lease.path().join("request.json"), &json!({
            "nonce":"unique-request", "tool":"mcp__fixture__send", "input":{"content":"private-payload"}
        })).unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        assert!(store.decide(&approval.id, "unique-request", true).unwrap());
        assert!(!store.decide(&approval.id, "unique-request", false).unwrap());
        drop(lease);
        let store = Store::open(root).unwrap();
        let history = serde_json::to_value(store.history("project").unwrap()).unwrap();
        assert_eq!(history[0]["tool"], "mcp__fixture__send");
        assert_eq!(history[0]["allow"], true);
        assert!(history[0]["outcome"].is_null());
        assert!(!history.to_string().contains("private-payload"));
        let disk =
            fs::read_to_string(store.root().join("history/project/unique-request.json")).unwrap();
        assert!(!disk.contains("private-payload"));
        assert!(store.history("different-project").unwrap().is_empty());
        atomic_json(
            &store
                .root()
                .join("history/project/unique-request.result.json"),
            &Outcome::ReportedError,
        )
        .unwrap();
        let outcomes = serde_json::to_value(store.history("project").unwrap()).unwrap();
        assert_eq!(outcomes[0]["outcome"], "reported_error");
        assert_eq!(outcomes[0]["allow"], true);
        fs::write(
            store
                .root()
                .join("history/project/unique-request.result.json"),
            "{bad",
        )
        .unwrap();
        assert!(store.history("project").unwrap()[0].outcome.is_none());
    }

    #[test]
    fn scope_only_oauth_reaches_pi_without_granting_any_tools() {
        let document = |scope: Value| json!({"name":"scoped", "type":"http", "url":"https://example.test/mcp", "oauth":{"scope":scope}});
        let server: Server =
            serde_json::from_value(document(json!("read:issues https://example.test/send")))
                .unwrap();
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let mut catalog = Catalog::default();
        catalog.add(server.clone()).unwrap();
        assert!(catalog.session_config("first").is_empty());
        let lease = store.probe(&server).unwrap();
        let pi: Value =
            serde_json::from_slice(&fs::read(lease.path().join("mcp.json")).unwrap()).unwrap();
        assert_eq!(
            pi["mcpServers"]["scoped"]["oauth"],
            json!({"scope":"read:issues https://example.test/send"})
        );
        for invalid in ["", "read  send", "read\nsend", "\"read\"", "réad"] {
            let server: Server = serde_json::from_value(document(json!(invalid))).unwrap();
            assert!(
                server.validate().is_err(),
                "accepted an invalid scope: {invalid:?}"
            );
        }
    }

    #[test]
    fn only_selected_project_tools_are_exposed() {
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "shared-tools".into(),
                transport: Transport::Http {
                    pi_account: false,
                    url: "https://example.test/mcp".into(),
                    oauth: None,
                    header_key_refs: BTreeMap::new(),
                },
            })
            .unwrap();
        assert!(catalog.session_config("first").is_empty());
        catalog
            .projects
            .entry("first".into())
            .or_default()
            .insert("shared-tools".into(), vec!["send".into()]);
        assert!(catalog.session_config("other").is_empty());
        let config = catalog.session_config("first");
        assert_eq!(config[0]["config"]["exposure"], "hidden");
        assert_eq!(
            config[0]["config"]["toolExposure"],
            json!({"send":"direct"})
        );
        catalog.remove("shared-tools");
        assert!(catalog.session_config("first").is_empty());
        assert!(catalog.projects["first"].is_empty());
    }

    #[test]
    fn revoking_a_tool_prevents_approval_of_an_existing_request() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let mut catalog = Catalog::default();
        catalog
            .add(Server {
                name: "fixture".into(),
                transport: Transport::Stdio {
                    command: "fixture".into(),
                    args: vec![],
                    mounts: vec![],
                    env_key_refs: BTreeMap::new(),
                },
            })
            .unwrap();
        catalog
            .projects
            .entry("project".into())
            .or_default()
            .insert("fixture".into(), vec!["send".into()]);
        store.save(&catalog).unwrap();
        let lease = store
            .session(
                &catalog.session_config("project"),
                "project",
                "chat",
                "chat",
            )
            .unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({"nonce":"pending","tool":"mcp__fixture__send","input":{}}),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        catalog.remove("fixture");
        store.save(&catalog).unwrap();
        assert!(!store.decide(&approval.id, "pending", true).unwrap());
        assert!(store.decide(&approval.id, "pending", false).unwrap());
    }

    #[test]
    fn decisions_are_bound_to_one_request_and_cannot_be_replaced() {
        let folder = tempfile::tempdir().unwrap();
        let store = Store::open(folder.path().join("connectors")).unwrap();
        let lease = store.session(&[], "project", "test-chat", "chat").unwrap();
        atomic_json(
            &lease.path().join("request.json"),
            &json!({
                "nonce":"current", "tool":"mcp__test__send", "input":{"message":"hello"}
            }),
        )
        .unwrap();
        let approval = store.approvals().unwrap().pop().unwrap();
        assert_eq!(approval.owner, "test-chat");
        assert!(!store.decide("../operations", "current", true).unwrap());
        assert!(!store.decide(&approval.id, "stale", true).unwrap());
        assert!(store.decide(&approval.id, "current", false).unwrap());
        assert!(!store.decide(&approval.id, "current", true).unwrap());
        assert!(store.approvals().unwrap().is_empty());
        drop(lease);
        assert!(!store.decide(&approval.id, "current", true).unwrap());
    }
}

use super::{App, ResultJson, SyncMutex, error, origin};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path as FsPath,
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tiller_connectors::{DecisionRecord, Server, Transport, VARIABLE_VALUE, variable_value};
use tiller_integrations::named_keys::NamedKeys;
use tiller_providers::McpSession;
use tokio::sync::oneshot;

// The socket carries values only in memory. A random one-use nonce is passed to
// the Pi child separately; catalog and Pi configuration contain only key names.
struct KeyBroker {
    path: std::path::PathBuf,
    nonce: String,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for KeyBroker {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn key_broker(directory: &FsPath, data: String) -> std::io::Result<KeyBroker> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let path = directory.join("keys.sock");
    let listener = tokio::net::UnixListener::bind(&path)?;
    let nonce = uuid::Uuid::new_v4().to_string();
    let expected = nonce.clone();
    let task = tokio::spawn(async move {
        let _ = tokio::time::timeout(Duration::from_secs(180), async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut bytes = [0u8; 64];
                let ok = tokio::time::timeout(Duration::from_secs(2), async {
                    let mut used = 0;
                    while used < bytes.len() {
                        if stream.read(&mut bytes[used..used + 1]).await? == 0 {
                            break;
                        }
                        used += 1;
                        if bytes[used - 1] == b'\n' {
                            break;
                        }
                    }
                    Ok::<usize, std::io::Error>(used)
                })
                .await;
                if matches!(ok, Ok(Ok(n)) if n == expected.len() + 1)
                    && bytes.get(expected.len()) == Some(&b'\n')
                    && bytes.get(..expected.len()) == Some(expected.as_bytes())
                {
                    let _ = stream.write_all(data.as_bytes()).await;
                    let _ = stream.shutdown().await;
                    break;
                }
            }
        })
        .await;
    });
    Ok(KeyBroker { path, nonce, task })
}

const CANCELLED_LOGIN_EXIT: i32 = 75;

pub(super) struct SignIn {
    status: Value,
    cancel: Option<oneshot::Sender<()>>,
}

fn unavailable() -> (StatusCode, Json<Value>) {
    error(
        StatusCode::SERVICE_UNAVAILABLE,
        "Could not access the local connector store.",
    )
}

fn slack_registration() -> Option<Value> {
    let slack_id = std::env::var("TILLER_SLACK_MCP_CLIENT_ID")
        .ok()
        .or_else(|| option_env!("TILLER_SLACK_MCP_CLIENT_ID").map(str::to_owned));
    slack_id
        .filter(|id| !id.trim().is_empty())
        .map(|id| json!({"clientId":id,"callbackUrl":"http://localhost:48178/callback"}))
        .or_else(||std::env::var("TILLER_SLACK_CLIENT_ID").ok().filter(|id| !id.trim().is_empty()).map(|id| json!({"clientId":id,"callbackUrl":"http://localhost:48171/oauth/callback"})))
}

fn sign_in_failure(code: Option<i32>, slack: bool) -> Value {
    let message = match code {
        Some(81) if slack => {
            "Slack requires a registered app before it can open consent. Configure Tiller’s Slack MCP app registration, then retry this connection."
        }
        Some(81) => {
            "The authorization server requires a preregistered OAuth client. Check this connector’s client registration."
        }
        Some(82) => {
            "The provider rejected the OAuth client. Check the registered app and its authorization settings."
        }
        Some(83) => {
            "The provider rejected the callback URL. Check the redirect URL registered for this app."
        }
        Some(84) => "Browser authorization expired or was cancelled. Start sign-in again.",
        Some(85) => "Pi could not reach the MCP server. Check the connection and server URL.",
        Some(86) => {
            "Authorization finished, but Pi could not reconnect to the MCP server. Check the connection."
        }
        _ => {
            "Pi could not complete connector authorization. Check the server connection and retry."
        }
    };
    json!({"error":message})
}

pub async fn list(State(app): State<Arc<App>>) -> ResultJson {
    let catalog = app.connectors.load().map_err(|_| unavailable())?;
    let auth = app.connector_sign_in.lock().await;
    let sign_in: HashMap<_, _> = auth
        .iter()
        .map(|(name, entry)| (name, &entry.status))
        .collect();
    let slack = slack_registration();
    let mut servers: BTreeMap<_, _> = catalog
        .servers
        .iter()
        .map(|(name, server)| (name, shown(server)))
        .collect();
    if catalog
        .servers
        .values()
        .any(|server| !server.secret_variables().is_empty())
    {
        let saved = NamedKeys::servers(&app.runtime).saved().await;
        for (name, server) in &catalog.servers {
            if let (Some(problem), Some(row)) =
                (unread_variable(server, &saved), servers.get_mut(name))
            {
                row["variableProblem"] = json!(problem);
            }
        }
    }
    Ok(Json(
        json!({"servers":servers, "defaults":catalog.defaults, "projects":catalog.projects, "scriptDefaults":catalog.script_defaults, "projectScripts":catalog.project_scripts, "sign_in":sign_in,"slack_registration":slack}),
    ))
}

/// A saved server as the app may see it. An address can carry a token in its user part, query or fragment, and a local
/// command can carry one in its arguments, so neither leaves the engine.
fn shown(server: &Server) -> Value {
    let mut value = json!(server);
    match &server.transport {
        Transport::Http { url, .. } => {
            value["url"] = match url::Url::parse(url) {
                Ok(mut url) => {
                    let hidden = url.query().is_some() || url.fragment().is_some();
                    let _ = url.set_username("");
                    let _ = url.set_password(None);
                    url.set_query(None);
                    url.set_fragment(None);
                    json!(format!("{url}{}", if hidden { "?[redacted]" } else { "" }))
                }
                Err(_) => json!("[redacted]"),
            };
        }
        Transport::Stdio { args, .. } => {
            value["args"] = json!([]);
            value["argumentCount"] = json!(args.len());
        }
        Transport::Pi { .. } => {
            if let Some(object) = value.as_object_mut() {
                object.remove("binding");
            }
        }
    }
    value
}

fn variable_key(server: &str, variable: &str) -> String {
    format!("{server}/{variable}")
}

/// Why a server cannot start: names the secret variable the keyring does not give. Such a server is left out of chats.
fn unread_variable(server: &Server, saved: &Result<Vec<(String, bool)>, String>) -> Option<String> {
    server.secret_variables().into_iter().find_map(|name| {
        let key = variable_key(&server.name, name);
        match saved.as_ref().map(|rows| rows.iter().find(|(saved, _)| *saved == key)) {
            Ok(Some((_, false))) => None,
            Ok(None) => Some(format!("The value of {name} is missing, so this server does not start. Replace it below.")),
            _ => Some(format!("{name} cannot be read while the system keyring is locked, so this server does not start. Unlock it and try again.")),
        }
    })
}

/// Deletes a server's secrets, all or none when the keyring is locked.
async fn forget_variables(app: &App, server: &Server) -> Result<(), (StatusCode, Json<Value>)> {
    let names = server.secret_variables();
    if names.is_empty() {
        return Ok(());
    }
    let keys = NamedKeys::servers(&app.runtime);
    let refused = |message| error(StatusCode::SERVICE_UNAVAILABLE, message);
    let saved = keys.saved().await.map_err(refused)?;
    let wanted: Vec<String> = names
        .into_iter()
        .map(|name| variable_key(&server.name, name))
        .collect();
    if saved
        .iter()
        .any(|(name, locked)| *locked && wanted.contains(name))
    {
        return Err(refused(tiller_integrations::named_keys::UNLOCK.into()));
    }
    for name in wanted {
        keys.delete(&name).await.map_err(refused)?;
    }
    Ok(())
}

fn adoption_candidate(
    discovery: &Value,
    project: &str,
    name: &str,
) -> Result<Server, &'static str> {
    let entries = discovery["servers"]
        .as_array()
        .ok_or("Pi connector discovery failed.")?;
    let entry = entries
        .iter()
        .find(|entry| entry["name"].as_str() == Some(name))
        .ok_or("Pi connector was not found.")?;
    if entry["enabled"].as_bool() != Some(true) {
        return Err("Enable this connector in Pi first.");
    }
    let text = |key: &str| {
        entry[key]
            .as_str()
            .map(str::to_owned)
            .ok_or("Pi connector details are unavailable.")
    };
    if let Some(command) = entry["run"]["command"].as_str() {
        let args: Vec<String> = serde_json::from_value(entry["run"]["args"].clone())
            .map_err(|_| "Pi connector details are unavailable.")?;
        if let Some(problem) = tiller_connectors::runner_problem(command, &args) {
            return Err(problem);
        }
    }
    let server = Server {
        name: name.to_owned(),
        transport: Transport::Pi {
            project: project.to_owned(),
            pi_name: name.to_owned(),
            scope: text("scope")?,
            kind: text("transport")?,
            binding: text("binding")?,
        },
    };
    server.validate()?;
    Ok(server)
}

/// One of Pi's servers as the app may see it, built from named fields so nothing else can pass.
fn pi_row(entry: &Value, project: &str, catalog: &tiller_connectors::Catalog) -> Value {
    let name = entry["name"].as_str().unwrap_or_default();
    let saved = catalog
        .servers
        .get(name)
        .and_then(|server| match &server.transport {
            Transport::Pi {
                project: source,
                scope,
                binding,
                ..
            } if scope == "global" || source == project => Some(binding),
            _ => None,
        });
    let same = saved.is_some_and(|binding| entry["binding"].as_str() == Some(binding));
    json!({"name":name, "transport":entry["transport"], "host":entry["host"], "executable":entry["executable"],
        "enabled":entry["enabled"], "adopted":same, "changed":saved.is_some() && !same})
}

#[derive(Deserialize)]
pub struct PiQuery {
    project: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PiAdoption {
    project: String,
    name: String,
}

async fn selected_pi_project(
    app: &App,
    requested: &str,
) -> Result<(String, std::path::PathBuf, bool), (StatusCode, Json<Value>)> {
    let id = {
        let data = app.data.lock().await;
        data.projects
            .iter()
            .find(|p| p.root == requested && !p.archived && p.backup_folder.is_none())
            .map(|p| p.id.clone())
    }
    .ok_or_else(|| error(StatusCode::NOT_FOUND, "Open a local project first."))?;
    let root = super::pi_runtime::project_root(app, &id).await?;
    let trusted = app.engine.project_trust(&root) == tiller_providers::ProjectTrust::Allow;
    Ok((id, root, trusted))
}

pub async fn pi_list(State(app): State<Arc<App>>, Query(query): Query<PiQuery>) -> ResultJson {
    let (project, root, trusted) = selected_pi_project(&app, &query.project).await?;
    let found = app
        .engine
        .pi_mcp_discovery(app.connectors.root(), &root, trusted)
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Could not read Pi connectors.",
            )
        })?;
    let catalog = app.connectors.load().map_err(|_| unavailable())?;
    let servers: Vec<_> = found["servers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| pi_row(entry, &project, &catalog))
        .collect();
    Ok(Json(
        json!({"servers":servers, "invalid":found["invalid"] == true, "projectTrusted":trusted}),
    ))
}

pub async fn pi_adopt(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<PiAdoption>,
) -> ResultJson {
    origin(&app, &headers)?;
    let (project, root, trusted) = selected_pi_project(&app, &input.project).await?;
    let _guard = app.connector_update.lock().await;
    app.connectors
        .ensure_adoption_key()
        .map_err(|_| unavailable())?;
    let result = app
        .engine
        .pi_mcp_discovery(app.connectors.root(), &root, trusted)
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Could not read Pi connectors.",
            )
        })?;
    let server = adoption_candidate(&result, &project, &input.name)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    let mut catalog = app.connectors.load().map_err(|_| unavailable())?;
    // Adopting again accepts a changed setup. Its tools are chosen again too: they may not be the same tools.
    if catalog.servers.get(&input.name).is_some_and(|saved| {
        matches!(&saved.transport,
        Transport::Pi { project: source, scope, .. } if scope == "global" || source == &project)
    }) {
        catalog.remove(&input.name);
    }
    catalog
        .add(server)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    app.connectors.save(&catalog).map_err(|_| unavailable())?;
    Ok(Json(json!({"adopted":true})))
}

#[derive(Deserialize)]
pub struct AddServer {
    #[serde(default)]
    trusted: bool,
    /// Variables for this server, with their values. `server.variables` is what is saved: never sent by the app.
    #[serde(default)]
    values: Vec<VariableInput>,
    #[serde(flatten)]
    server: Server,
}

fn secret_by_default() -> bool {
    true
}

#[derive(Deserialize)]
pub struct VariableInput {
    name: String,
    value: String,
    #[serde(default = "secret_by_default")]
    secret: bool,
}

pub async fn add(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<AddServer>,
) -> ResultJson {
    origin(&app, &headers)?;
    if matches!(input.server.transport, Transport::Stdio { .. }) && !input.trusted {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Confirm that you trust this local executable.",
        ));
    }
    if matches!(input.server.transport, Transport::Pi { .. }) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Add a Pi server from the list of Pi servers.",
        ));
    }
    let bad = |message: &str| error(StatusCode::BAD_REQUEST, message);
    let mut server = input.server;
    let mut secrets = Vec::new();
    match &mut server.transport {
        Transport::Stdio { variables, .. } => {
            if !variables.is_empty() {
                return Err(bad("Send each variable with its value."));
            }
            for VariableInput {
                name,
                value,
                secret,
            } in input.values
            {
                if !variable_value(&value) {
                    return Err(bad(VARIABLE_VALUE));
                }
                if secret {
                    secrets.push((variable_key(&server.name, &name), value.clone()));
                }
                if variables
                    .insert(name.clone(), (!secret).then_some(value))
                    .is_some()
                {
                    return Err(bad(&format!("{name} is there twice.")));
                }
            }
        }
        _ if !input.values.is_empty() => return Err(bad("Only a local server takes variables.")),
        _ => {}
    }
    let _lock = app.connector_update.lock().await;
    let mut catalog = app.connectors.load().map_err(|_| unavailable())?;
    catalog.add(server).map_err(bad)?;
    // The keyring first: a server is never saved without the values it names.
    let keys = NamedKeys::servers(&app.runtime);
    let mut failed = None;
    for (name, value) in &secrets {
        if let Err(message) = keys.save(name, value).await {
            failed = Some(error(StatusCode::SERVICE_UNAVAILABLE, message));
            break;
        }
    }
    if failed.is_none() && app.connectors.save(&catalog).is_err() {
        failed = Some(unavailable());
    }
    if let Some(failed) = failed {
        for (name, _) in &secrets {
            let _ = keys.delete(name).await;
        }
        return Err(failed);
    }
    Ok(Json(json!({})))
}

/// Says in fixed words why a check failed and what to do. The server's own words may hold a key, so they never appear.
fn inspect_problem(report: &Value) -> Option<&'static str> {
    if report["state"] == "unavailable" {
        return Some(
            "Tiller could not prepare this server. Check that its key is saved, or check its setup in Pi.",
        );
    }
    let message = report["error"].as_str()?;
    if message.contains("bwrap:")
        && (message.contains("namespace")
            || message.contains("Permission denied")
            || message.contains("Operation not permitted"))
    {
        return Some(
            "Linux refused to start the Bubblewrap sandbox. Check the system’s Bubblewrap configuration.",
        );
    }
    match (report["state"].as_str(), message) {
        // Signing in is the answer here, and the state already says so.
        (Some("needs-auth"), _) => None,
        (_, "Did not start.") => {
            Some("The server did not start. Run its command in a terminal to see why.")
        }
        _ => Some("Tiller could not connect to the server. Check its address and your connection."),
    }
}

/// One check per server at a time: each may start a download and a server of its own.
struct Checking<'a> {
    active: &'a SyncMutex<HashSet<String>>,
    name: &'a str,
}

impl Drop for Checking<'_> {
    fn drop(&mut self) {
        self.active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(self.name);
    }
}

fn begin_check<'a>(
    active: &'a SyncMutex<HashSet<String>>,
    name: &'a str,
) -> Result<Checking<'a>, (StatusCode, Json<Value>)> {
    if !active
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(name.to_owned())
    {
        return Err(error(
            StatusCode::CONFLICT,
            "This server is already being checked. Wait for that to finish.",
        ));
    }
    Ok(Checking { active, name })
}

/// Ends a check's process group when dropped: at its end, at the time limit, and when nobody waits for it any more.
struct CheckGroup(i32);

impl Drop for CheckGroup {
    fn drop(&mut self) {
        // Only the group this check was started in. Pi gives a local server a group of its own; that one is always in
        // the sandbox, which ends with the process that started it (--die-with-parent).
        unsafe {
            libc::kill(-self.0, libc::SIGKILL);
        }
    }
}

/// What a check printed, or None when it took longer than `limit`.
async fn check_output(
    mut command: tokio::process::Command,
    limit: Duration,
) -> Option<std::io::Result<std::process::Output>> {
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .process_group(0);
    let child = match command.spawn() {
        Ok(child) => child,
        Err(failed) => return Some(Err(failed)),
    };
    let _group = child.id().map(|id| CheckGroup(id as i32));
    tokio::time::timeout(limit, child.wait_with_output())
        .await
        .ok()
}

async fn inspect(app: &App, server: &Server) -> Result<Value, (StatusCode, Json<Value>)> {
    let operation = app.connectors.probe(server).map_err(|_| unavailable())?;
    let pi_root = if let Transport::Pi { project, .. } = &server.transport {
        Some(super::pi_runtime::project_root(app, project).await?)
    } else {
        None
    };
    let pi_trusted = pi_root.as_ref().is_some_and(|root| {
        app.engine.project_trust(root) == tiller_providers::ProjectTrust::Allow
    });
    if !server.secret_variables().is_empty()
        && let Some(problem) =
            unread_variable(server, &NamedKeys::servers(&app.runtime).saved().await)
    {
        return Err(error(StatusCode::BAD_REQUEST, problem));
    }
    let transport = serde_json::to_value(&server.transport).map_err(|_| unavailable())?;
    let (broker, unread) = broker_for_config(
        app,
        operation.path(),
        &[json!({"name":server.name, "config":transport})],
    )
    .await
    .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    if let Some(Unread { name, .. }) = unread.get(&server.name) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            format!("The saved key {name} is missing, or the system keyring is locked."),
        ));
    }
    let mut command = app.engine.mcp_manage(McpSession {
        home: app.connectors.root(),
        operation: operation.path(),
        key_socket: broker.as_ref().map(|value| value.path.as_path()),
        key_nonce: broker.as_ref().map(|value| value.nonce.as_str()),
        pi_root: pi_root.as_deref(),
        pi_trusted,
    });
    command.args(["list", "--json"]);
    // A local server may download itself first; mcp-manage.mjs gives it 150 seconds and then says it did not start.
    let limit = Duration::from_secs(if matches!(server.transport, Transport::Http { .. }) {
        20
    } else {
        170
    });
    let output = check_output(command, limit)
        .await
        .ok_or_else(|| {
            error(
                StatusCode::GATEWAY_TIMEOUT,
                "Pi could not reach this MCP server in time.",
            )
        })?
        .map_err(|_| unavailable())?;
    let report: Value = serde_json::from_slice(&output.stdout).map_err(|_| {
        error(
            StatusCode::BAD_GATEWAY,
            "Pi could not inspect this MCP server.",
        )
    })?;
    if let Some(message) = report["setup_error"]
        .as_str()
        .filter(|message| message.len() < 256)
    {
        return Err(error(StatusCode::BAD_REQUEST, message));
    }
    let server = &report["servers"][0];
    if server.is_null() {
        return Err(error(
            StatusCode::BAD_GATEWAY,
            "Pi rejected this MCP server configuration.",
        ));
    }
    let problem = inspect_problem(server);
    Ok(json!({"state":server["state"], "tools":server["tools"], "error":problem}))
}

#[derive(Deserialize)]
pub struct ToolExpectation {
    current: Option<Vec<String>>,
    #[serde(rename = "default")]
    default_tools: Option<Vec<String>>,
}

fn check_tool_expectation(
    catalog: &tiller_connectors::Catalog,
    name: &str,
    project: Option<&str>,
    expected: Option<ToolExpectation>,
) -> Result<(), (StatusCode, Json<Value>)> {
    if let Some(expected) = expected {
        let current = match project {
            Some(project) => catalog
                .projects
                .get(project)
                .and_then(|tools| tools.get(name)),
            None => catalog.defaults.get(name),
        };
        let inherited = project.and_then(|_| catalog.defaults.get(name));
        if current != expected.current.as_ref() || inherited != expected.default_tools.as_ref() {
            return Err(error(
                StatusCode::CONFLICT,
                "MCP tool access changed elsewhere. Refresh and review your selection before saving.",
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Inspect,
    Login,
    CancelLogin,
    Logout,
    Remove,
    Tools {
        project: String,
        tools: Vec<String>,
        #[serde(default)]
        expected: Option<ToolExpectation>,
    },
    DefaultTools {
        tools: Vec<String>,
        #[serde(default)]
        expected: Option<ToolExpectation>,
    },
    AllDefaultTools {
        #[serde(default)]
        expected: Option<ToolExpectation>,
    },
    InheritTools {
        project: String,
        #[serde(default)]
        expected: Option<ToolExpectation>,
    },
    SetVariable {
        variable: String,
        value: String,
        #[serde(default = "secret_by_default")]
        secret: bool,
    },
    AddVariable {
        variable: String,
        value: String,
        #[serde(default = "secret_by_default")]
        secret: bool,
    },
    RemoveVariable {
        variable: String,
    },
}

pub async fn action(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    let update = app.connector_update.lock().await;
    let mut catalog = app.connectors.load().map_err(|_| unavailable())?;
    let mut server = catalog
        .servers
        .get(&name)
        .cloned()
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "MCP server not found."))?;
    if matches!(action, Action::Login | Action::Logout | Action::Remove)
        && app
            .connector_sign_in
            .lock()
            .await
            .get(&name)
            .is_some_and(|entry| entry.status["pending"] == true)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Sign-in is already in progress.",
        ));
    }
    if matches!(action, Action::Login | Action::Logout)
        && matches!(server.transport, Transport::Pi { .. })
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Sign in to this server in Pi.",
        ));
    }
    let slack = matches!(&server.transport, Transport::Http { url, .. } if url=="https://mcp.slack.com/mcp");
    if matches!(action, Action::Login)
        && slack
        && let Transport::Http {
            pi_account: true,
            oauth,
            ..
        } = &mut server.transport
        && oauth.as_ref().and_then(|v| v.client_id.as_ref()).is_none()
        && let Some(registration) = slack_registration()
    {
        let mut registered: tiller_connectors::OAuth =
            serde_json::from_value(registration).map_err(|_| unavailable())?;
        registered.scope = oauth.as_ref().and_then(|v| v.scope.clone());
        *oauth = Some(registered);
        server
            .validate()
            .map_err(|m| error(StatusCode::BAD_REQUEST, m))?;
        catalog.servers.insert(name.clone(), server.clone());
        app.connectors.save(&catalog).map_err(|_| unavailable())?;
    }
    match action {
        Action::CancelLogin => {
            let mut sign_in = app.connector_sign_in.lock().await;
            let current = sign_in
                .get_mut(&name)
                .filter(|entry| entry.cancel.is_some());
            let Some(current) = current else {
                return Err(error(
                    StatusCode::CONFLICT,
                    "No browser sign-in is waiting to be cancelled.",
                ));
            };
            if let Some(cancel) = current.cancel.take()
                && cancel.send(()).is_ok()
            {
                current.status = json!({"pending":true,"cancelling":true});
            }
            Ok(Json(current.status.clone()))
        }
        Action::Inspect => {
            drop(update);
            let _checking = begin_check(&app.connector_checks, &name)?;
            Ok(Json(inspect(&app, &server).await?))
        }
        Action::Remove => {
            if matches!(
                server.transport,
                Transport::Http {
                    pi_account: false,
                    ..
                }
            ) {
                let operation = app.connectors.probe(&server).map_err(|_| unavailable())?;
                let mut command = app.engine.mcp_manage(McpSession {
                    home: app.connectors.root(),
                    operation: operation.path(),
                    key_socket: None,
                    key_nonce: None,
                    pi_root: None,
                    pi_trusted: false,
                });
                let cleared = tokio::time::timeout(
                    Duration::from_secs(8),
                    command
                        .args(["logout", &name])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status(),
                )
                .await;
                if !matches!(cleared, Ok(Ok(status)) if status.success()) {
                    return Err(error(
                        StatusCode::BAD_GATEWAY,
                        "Pi could not remove the stored connector credentials.",
                    ));
                }
            }
            forget_variables(&app, &server).await?;
            catalog.remove(&name);
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            app.connector_sign_in.lock().await.remove(&name);
            Ok(Json(json!({})))
        }
        Action::AddVariable {
            variable,
            value,
            secret,
        } => {
            // Judged like a new server's variables, and all of it before the keyring is touched.
            let bad = |message: &str| error(StatusCode::BAD_REQUEST, message);
            if !variable_value(&value) {
                return Err(bad(VARIABLE_VALUE));
            }
            let Transport::Stdio { variables, .. } = &mut server.transport else {
                return Err(bad("Only a local server takes variables."));
            };
            if variables.contains_key(&variable) {
                return Err(error(
                    StatusCode::CONFLICT,
                    "This server already has a variable with that name.",
                ));
            }
            variables.insert(variable.clone(), (!secret).then(|| value.clone()));
            server.validate().map_err(bad)?;
            catalog.servers.insert(name.clone(), server);
            let (keys, key) = (
                NamedKeys::servers(&app.runtime),
                variable_key(&name, &variable),
            );
            if secret {
                keys.save(&key, &value)
                    .await
                    .map_err(|message| error(StatusCode::SERVICE_UNAVAILABLE, message))?;
            }
            if app.connectors.save(&catalog).is_err() {
                if secret {
                    let _ = keys.delete(&key).await;
                }
                return Err(unavailable());
            }
            Ok(Json(json!({})))
        }
        Action::SetVariable { .. } | Action::RemoveVariable { .. } => {
            let (variable, next) = match action {
                Action::SetVariable {
                    variable,
                    value,
                    secret,
                } => (variable, Some((value, secret))),
                Action::RemoveVariable { variable } => (variable, None),
                _ => unreachable!("matched above"),
            };
            let Some(Server {
                transport: Transport::Stdio { variables, .. },
                ..
            }) = catalog.servers.get_mut(&name)
            else {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Only a local server takes variables.",
                ));
            };
            let Some(current) = variables.get(&variable) else {
                return Err(error(
                    StatusCode::NOT_FOUND,
                    "This server has no variable with that name.",
                ));
            };
            let was_secret = current.is_none();
            let keys = NamedKeys::servers(&app.runtime);
            let key = variable_key(&name, &variable);
            let refused = |message| error(StatusCode::SERVICE_UNAVAILABLE, message);
            match next {
                Some((value, _)) if !variable_value(&value) => {
                    return Err(error(StatusCode::BAD_REQUEST, VARIABLE_VALUE));
                }
                Some((value, true)) => {
                    keys.save(&key, &value).await.map_err(refused)?;
                    variables.insert(variable, None);
                }
                Some((value, false)) => {
                    if was_secret {
                        keys.delete(&key).await.map_err(refused)?;
                    }
                    variables.insert(variable, Some(value));
                }
                None => {
                    if was_secret {
                        keys.delete(&key).await.map_err(refused)?;
                    }
                    variables.remove(&variable);
                }
            }
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            Ok(Json(json!({})))
        }
        Action::AllDefaultTools { expected } => {
            check_tool_expectation(&catalog, &name, None, expected)?;
            if matches!(&server.transport, Transport::Pi { scope, .. } if scope == "project") {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "This server belongs to one Pi project.",
                ));
            }
            catalog.defaults.remove(&name);
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            Ok(Json(json!({})))
        }
        Action::DefaultTools {
            mut tools,
            expected,
        } => {
            check_tool_expectation(&catalog, &name, None, expected)?;
            if matches!(&server.transport, Transport::Pi { scope, .. } if scope == "project") {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "This server belongs to one Pi project; choose tools for that project instead.",
                ));
            }
            if tools.len() > 200
                || tools.iter().any(|tool| {
                    tool.is_empty()
                        || tool.len() > 256
                        || tool.contains('*')
                        || tool.contains(char::is_control)
                })
            {
                return Err(error(StatusCode::BAD_REQUEST, "Invalid MCP tool names."));
            }
            tools.sort();
            tools.dedup();
            catalog.defaults.insert(name, tools);
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            Ok(Json(json!({})))
        }
        Action::InheritTools { project, expected } => {
            check_tool_expectation(&catalog, &name, Some(&project), expected)?;
            if !app
                .data
                .lock()
                .await
                .projects
                .iter()
                .any(|entry| entry.id == project && !entry.archived)
            {
                return Err(error(
                    StatusCode::NOT_FOUND,
                    "Open a project to choose its tools.",
                ));
            }
            if let Some(overrides) = catalog.projects.get_mut(&project) {
                overrides.remove(&name);
            }
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            Ok(Json(json!({})))
        }
        Action::Tools {
            project,
            mut tools,
            expected,
        } => {
            check_tool_expectation(&catalog, &name, Some(&project), expected)?;
            if matches!(&server.transport, Transport::Pi { project: source, scope, .. } if scope == "project" && source != &project)
            {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "This Pi server belongs to a different project.",
                ));
            }
            if !app
                .data
                .lock()
                .await
                .projects
                .iter()
                .any(|entry| entry.id == project && !entry.archived)
            {
                return Err(error(
                    StatusCode::NOT_FOUND,
                    "Open a project to choose its tools.",
                ));
            }
            if tools.len() > 200
                || tools.iter().any(|name| {
                    name.is_empty()
                        || name.len() > 256
                        || name.contains('*')
                        || name.contains(char::is_control)
                })
            {
                return Err(error(StatusCode::BAD_REQUEST, "Invalid MCP tool names."));
            }
            tools.sort();
            tools.dedup();
            catalog
                .projects
                .entry(project)
                .or_default()
                .insert(name, tools);
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            Ok(Json(json!({})))
        }
        Action::Login | Action::Logout => {
            if !matches!(server.transport, Transport::Http { .. }) {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Browser sign-in is for remote MCP servers.",
                ));
            }
            let operation = app.connectors.probe(&server).map_err(|_| unavailable())?;
            let mut command = app.engine.mcp_manage(McpSession {
                home: app.connectors.root(),
                operation: operation.path(),
                key_socket: None,
                key_nonce: None,
                pi_root: None,
                pi_trusted: false,
            });
            let login = matches!(action, Action::Login);
            command
                .args([if login { "login" } else { "logout" }, &name])
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if login {
                command
                    .args(["--timeout", "180"])
                    .env("TILLER_MCP_CANCELLABLE", "1")
                    .stdin(Stdio::piped())
                    // Dropping the task closes the pipe, including when Tiller quits.
                    .kill_on_drop(false);
            }
            let mut child = command.spawn().map_err(|_| unavailable())?;
            // Child::wait closes its own stdin handle. The task holds this one until a stop is requested.
            let mut input = child.stdin.take();
            let (cancel, mut stop_requested) = oneshot::channel();
            let pending = if login {
                json!({"pending":true,"cancellable":true})
            } else {
                json!({"pending":true})
            };
            app.connector_sign_in.lock().await.insert(
                name.clone(),
                SignIn {
                    status: pending.clone(),
                    cancel: login.then_some(cancel),
                },
            );
            drop(update);
            tokio::spawn(async move {
                let status = tokio::select! {
                    biased;
                    result = tokio::time::timeout(Duration::from_secs(190), child.wait()) => {
                        if result.is_err() {
                            if login {
                                drop(input.take());
                                let _ = child.wait().await;
                            } else {
                                let _ = child.kill().await;
                            }
                        }
                        if matches!(result, Ok(Ok(status)) if status.success()) {
                            json!({"finished":true})
                        } else {
                            sign_in_failure(result.ok().and_then(Result::ok).and_then(|s|s.code()),slack)
                        }
                    }
                    Ok(()) = &mut stop_requested, if login => {
                        drop(input.take());
                        match child.wait().await {
                            Ok(exit) if exit.success() => json!({"finished":true}),
                            Ok(exit) if exit.code() == Some(CANCELLED_LOGIN_EXIT) => json!({"cancelled":true}),
                            Ok(exit) => sign_in_failure(exit.code(),slack),
                            Err(_) => sign_in_failure(None,slack),
                        }
                    }
                };
                drop(operation);
                let mut sign_in = app.connector_sign_in.lock().await;
                sign_in.insert(
                    name,
                    SignIn {
                        status,
                        cancel: None,
                    },
                );
            });
            Ok(Json(pending))
        }
    }
}

pub async fn approvals(State(app): State<Arc<App>>) -> ResultJson {
    Ok(Json(
        json!({ "approvals": app.connectors.approvals().map_err(|_| unavailable())? }),
    ))
}

#[derive(Deserialize)]
pub struct Decision {
    nonce: String,
    allow: bool,
}

pub async fn decide(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Decision>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _lock = app.connector_update.lock().await;
    if input.allow {
        super::operations::gate(&app)?;
    }
    if !app
        .connectors
        .decide(&id, &input.nonce, input.allow)
        .map_err(|_| unavailable())?
    {
        return Err(error(
            StatusCode::CONFLICT,
            "This request is no longer waiting for approval.",
        ));
    }
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    project: String,
    chat: Option<String>,
    before: Option<String>,
}

pub async fn history(State(app): State<Arc<App>>, Query(query): Query<HistoryQuery>) -> ResultJson {
    let before = query.before.as_deref().map(|cursor| {
        let (timestamp, nonce) = cursor.split_once(':')?;
        if nonce.is_empty()
            || nonce.len() > 64
            || !nonce
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
        {
            return None;
        }
        Some((timestamp.parse::<u64>().ok()?, nonce))
    });
    let before = match before {
        Some(None) => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Invalid approval history cursor.",
            ));
        }
        cursor => cursor.flatten(),
    };
    let owners = {
        let data = app.data.lock().await;
        if !data
            .projects
            .iter()
            .any(|project| project.id == query.project)
        {
            return Err(error(StatusCode::NOT_FOUND, "Project not found."));
        }
        if let Some(chat) = &query.chat {
            if !data.chats.iter().any(|entry| {
                entry.id == *chat && entry.project_id.as_deref() == Some(&query.project)
            }) {
                return Err(error(
                    StatusCode::NOT_FOUND,
                    "Chat not found in this project.",
                ));
            }
            Some(
                data.runs
                    .iter()
                    .filter(|run| {
                        run.chat_id == *chat && run.project_id.as_deref() == Some(&query.project)
                    })
                    .map(|run| run.id.clone())
                    .collect::<std::collections::HashSet<_>>(),
            )
        } else {
            None
        }
    };
    let entries = tokio::task::spawn_blocking(move || app.connectors.history(&query.project))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    let matched = entries.into_iter().filter(|entry| {
        owners.as_ref().is_none_or(|runs| {
            (entry.kind == "chat" && Some(&entry.owner) == query.chat.as_ref())
                || (entry.kind == "run" && runs.contains(&entry.owner))
        })
    });
    let (history, older) = history_page(matched, before);
    Ok(Json(json!({"history":history,"older":older})))
}

fn history_page(
    entries: impl Iterator<Item = DecisionRecord>,
    before: Option<(u64, &str)>,
) -> (Vec<DecisionRecord>, Option<String>) {
    let mut matching = entries
        .filter(|entry| before.is_none_or(|key| (entry.timestamp_ms, entry.nonce.as_str()) < key));
    let history: Vec<_> = matching.by_ref().take(50).collect();
    let older = if matching.next().is_some() {
        history
            .last()
            .map(|entry| format!("{}:{}", entry.timestamp_ms, entry.nonce))
    } else {
        None
    };
    (history, older)
}

pub struct McpOperation {
    broker: Option<KeyBroker>,
    directory: tempfile::TempDir,
    pi_root: Option<std::path::PathBuf>,
    /// False when no server of the project can take part: the turn then runs without connectors.
    offers: bool,
    left_out: LeftOut,
}

/// Servers that take no part in a turn, and why, as the chat says it.
type LeftOut = std::collections::BTreeMap<String, String>;

/// A saved value the keyring did not give to a server.
struct Unread {
    name: String,
    missing: bool,
    variable: bool,
}

impl Unread {
    fn chat_text(&self, server: &str) -> String {
        let Self {
            name,
            missing,
            variable,
        } = self;
        let why = match (missing, variable) {
            (true, true) => format!(
                "the value of {name} is missing. Enter it in Settings, MCP servers, then send a message again."
            ),
            (true, false) => format!(
                "the saved key {name} is missing. Save it in Settings, Connectors, then send a message again."
            ),
            _ => format!(
                "{name} cannot be read while the system keyring is locked. Unlock the keyring, then send a message again."
            ),
        };
        not_available(server, &why)
    }
}

fn not_available(server: &str, why: &str) -> String {
    format!("The tools of the MCP server {server} are not available: {why}")
}

/// The words for a reason that mcp-left-out.mjs wrote down. A server's own words never get here: they can hold a key.
fn left_out_text(server: &str, reason: &str) -> String {
    not_available(
        server,
        match reason {
            "slow" => {
                return format!(
                    "The MCP server {server} is still starting, so its tools may be missing from this reply."
                );
            }
            "program" => {
                "its program was not found on this computer. Install it, or add the server again with the right program."
            }
            "folder" => {
                "a folder it may read was not found. Put the folder back, or add the server again."
            }
            "key" => {
                "a saved key or value of it could not be read. Check it in Settings, MCP servers."
            }
            "trust" => "it comes from this project's Pi setup, and this project is not trusted.",
            "pi" => {
                "its setup in Pi was changed, turned off or removed. Check it in Pi, then remove it in Settings, MCP servers, and add it again."
            }
            "sandbox" => {
                "Linux refused to start the Bubblewrap sandbox. Check the system's Bubblewrap configuration."
            }
            "not-started" => {
                "it did not start. Press Inspect in Settings, MCP servers, to check it."
            }
            "not-reached" => {
                "Tiller could not connect to it. Check its address and your connection."
            }
            "sign-in" => "it needs you to sign in. Press Sign in in Settings, MCP servers.",
            "refused" => "it refused the saved key. Check that key in Settings, Connectors.",
            _ => {
                "its setup could not be used. Press Inspect in Settings, MCP servers, to check it."
            }
        },
    )
}

/// What the session wrote down about its servers, once it has. Only servers of this session count.
fn session_left_out(directory: &FsPath) -> Option<LeftOut> {
    let read = |name: &str| {
        std::fs::read(directory.join(name))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    };
    let written = read("left-out.json")?;
    let session = read("session.json")?;
    Some(
        session["servers"]
            .as_array()?
            .iter()
            .filter_map(|server| {
                let name = server["name"].as_str()?;
                Some((
                    name.to_owned(),
                    left_out_text(name, written[name].as_str()?),
                ))
            })
            .collect(),
    )
}

/// Says in the chat which servers are left out and why: once for each server and reason, for as long as it lasts.
async fn say_left_out(app: &App, chat_id: &str, known: &LeftOut, session: Option<LeftOut>) {
    let complete = session.is_some();
    // The engine knows which value is missing; the session only knows that one is.
    let mut now = session.unwrap_or_default();
    now.extend(known.clone());
    let fresh = {
        let mut told = app.left_out_told.lock().unwrap_or_else(|e| e.into_inner());
        let before = told.entry(chat_id.to_owned()).or_default();
        let fresh: Vec<String> = now
            .iter()
            .filter(|(server, text)| before.get(*server) != Some(*text))
            .map(|(_, text)| text.clone())
            .collect();
        // A server that is not mentioned works again only when the session has reported.
        if complete {
            *before = now;
        } else {
            before.extend(now);
        }
        fresh
    };
    if fresh.is_empty() {
        return;
    }
    let mut data = app.data.lock().await;
    if let Some(chat) = data.chats.iter_mut().find(|chat| chat.id == chat_id) {
        super::add_message(chat, "Tiller", fresh.join("\n\n"), None);
        let _ = super::save(app, &mut data);
    }
}

/// Runs one turn and tells the chat about servers that are left out: as soon as the session reports them, or at the
/// turn's end when it never did.
pub async fn telling<T>(
    app: &App,
    chat_id: &str,
    operation: Option<&McpOperation>,
    turn: impl Future<Output = T>,
) -> T {
    let Some(operation) = operation else {
        return turn.await;
    };
    let directory = operation.directory.path();
    let report = async {
        if operation.offers {
            while !directory.join("left-out.json").exists() {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
        say_left_out(
            app,
            chat_id,
            &operation.left_out,
            session_left_out(directory),
        )
        .await;
    };
    tokio::pin!(turn, report);
    tokio::select! {
        biased;
        () = &mut report => turn.await,
        outcome = &mut turn => {
            say_left_out(app, chat_id, &operation.left_out, session_left_out(directory)).await;
            outcome
        }
    }
}

/// The handoff of saved keys. A key that cannot be read is not handed over, so mcp-discovery.mjs leaves out the servers
/// that need it and starts the others.
async fn broker_for_config(
    app: &App,
    directory: &FsPath,
    config: &[Value],
) -> Result<
    (
        Option<KeyBroker>,
        std::collections::BTreeMap<String, Unread>,
    ),
    String,
> {
    let mut wanted = Vec::new();
    for entry in config {
        let Some(server) = entry["name"].as_str() else {
            continue;
        };
        let of = |field: &str| entry["config"][field].as_object().into_iter().flatten();
        wanted.extend(
            of("variables")
                .filter(|(_, value)| value.is_null())
                .map(|(name, _)| (server, name.as_str(), true)),
        );
        for reference in of("headerKeyRefs")
            .map(|(_, value)| &value["key"])
            .chain(of("envKeyRefs").map(|(_, value)| value))
        {
            wanted.push((
                server,
                reference
                    .as_str()
                    .ok_or("Invalid connector key reference.")?,
                false,
            ));
        }
    }
    let mut unread = std::collections::BTreeMap::new();
    if wanted.is_empty() {
        return Ok((None, unread));
    }
    let (named, own) = (
        NamedKeys::new(&app.runtime),
        NamedKeys::servers(&app.runtime),
    );
    let mut values = std::collections::BTreeMap::new();
    for (server, name, variable) in wanted {
        let (keys, key) = if variable {
            (&own, variable_key(server, name))
        } else {
            (&named, name.to_owned())
        };
        if values.contains_key(&key) {
            continue;
        }
        match keys.load(&key).await {
            Ok(value) => {
                values.insert(key, value);
            }
            Err(_) if unread.contains_key(server) => {}
            Err(_) => {
                // Judged as in Settings: missing only when the keyring answers and does not have it.
                let missing = keys
                    .saved()
                    .await
                    .is_ok_and(|rows| rows.iter().all(|(saved, _)| *saved != key));
                unread.insert(
                    server.to_owned(),
                    Unread {
                        name: name.to_owned(),
                        missing,
                        variable,
                    },
                );
            }
        }
    }
    let data = serde_json::to_string(&values).map_err(|_| "Could not prepare connector keys.")?;
    Ok((
        Some(key_broker(directory, data).map_err(|_| "Could not prepare connector keys.")?),
        unread,
    ))
}

pub async fn operation(
    app: &App,
    project: Option<&str>,
    owner: &str,
    kind: &str,
) -> Result<Option<McpOperation>, String> {
    if !app.private_connector_host {
        return Ok(None);
    }
    let Some(project) = project else {
        return Ok(None);
    };
    prepare(app, project, owner, kind).await
}

async fn prepare(
    app: &App,
    project: &str,
    owner: &str,
    kind: &str,
) -> Result<Option<McpOperation>, String> {
    let catalog = app
        .connectors
        .load()
        .map_err(|_| "Could not read project connector permissions.")?;
    let config = catalog.session_config(project);
    let mut left_out: LeftOut = catalog
        .refused(project)
        .into_iter()
        .map(|(server, why)| {
            (
                server.to_owned(),
                not_available(
                    server,
                    &format!("its saved setup is no longer allowed. {why}"),
                ),
            )
        })
        .collect();
    if config.is_empty() && left_out.is_empty() {
        return Ok(None);
    }
    let has_pi = config.iter().any(|entry| entry["config"]["type"] == "pi");
    let pi_root = if has_pi {
        // Without it only the servers set up in Pi are left out.
        super::pi_runtime::project_root(app, project).await.ok()
    } else {
        None
    };
    let directory = app
        .connectors
        .session(&config, project, owner, kind)
        .map_err(|_| "Could not start project connector session.")?;
    let (broker, unread) = broker_for_config(app, directory.path(), &config).await?;
    left_out.extend(unread.into_iter().map(|(server, why)| {
        let text = why.chat_text(&server);
        (server, text)
    }));
    Ok(Some(McpOperation {
        broker,
        directory,
        pi_root,
        offers: !config.is_empty(),
        left_out,
    }))
}

pub fn session<'a>(app: &'a App, operation: Option<&'a McpOperation>) -> Option<McpSession<'a>> {
    operation
        .filter(|operation| operation.offers)
        .map(|operation| McpSession {
            home: app.connectors.root(),
            operation: operation.directory.path(),
            key_socket: operation
                .broker
                .as_ref()
                .map(|broker| broker.path.as_path()),
            key_nonce: operation
                .broker
                .as_ref()
                .map(|broker| broker.nonce.as_str()),
            pi_root: operation.pi_root.as_deref(),
            pi_trusted: operation.pi_root.as_ref().is_some_and(|root| {
                app.engine.project_trust(root) == tiller_providers::ProjectTrust::Allow
            }),
        })
}

#[cfg(test)]
mod history_tests {
    use super::*;

    #[test]
    fn an_inserted_decision_does_not_shift_the_next_page() {
        let records = |max| {
            (1..=max).rev().map(|timestamp_ms| DecisionRecord {
                nonce: "test".into(),
                tool: "mcp__fixture__send".into(),
                owner: "chat".into(),
                kind: "chat".into(),
                allow: true,
                timestamp_ms,
                outcome: None,
            })
        };
        let (first, before) = history_page(records(52), None);
        assert_eq!(first.len(), 50);
        assert_eq!(before.as_deref(), Some("3:test"));
        let (second, before) = history_page(records(53), Some((3, "test")));
        assert_eq!(
            second
                .iter()
                .map(|entry| entry.timestamp_ms)
                .collect::<Vec<_>>(),
            vec![2, 1]
        );
        assert!(before.is_none());
    }
}

#[cfg(test)]
mod key_broker_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn key_broker_delivers_once_without_a_secret_file() {
        let dir = tempfile::tempdir().unwrap();
        let broker =
            super::key_broker(dir.path(), r#"{"TOKEN":"synthetic-value"}"#.into()).unwrap();
        let mut wrong = tokio::net::UnixStream::connect(&broker.path).await.unwrap();
        wrong.write_all(b"wrong-nonce\n").await.unwrap();
        let mut rejected = String::new();
        wrong.read_to_string(&mut rejected).await.unwrap();
        assert!(rejected.is_empty());
        let mut stream = tokio::net::UnixStream::connect(&broker.path).await.unwrap();
        stream
            .write_all(format!("{}\n", broker.nonce).as_bytes())
            .await
            .unwrap();
        let mut data = String::new();
        stream.read_to_string(&mut data).await.unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&data).unwrap()["TOKEN"],
            "synthetic-value"
        );
        for entry in std::fs::read_dir(dir.path()).unwrap() {
            let path = entry.unwrap().path();
            if path.is_file() {
                assert!(
                    !std::fs::read(path)
                        .unwrap()
                        .windows(15)
                        .any(|x| x == b"synthetic-value")
                );
            }
        }
    }
}

#[cfg(test)]
mod pi_adoption_tests {
    use super::*;

    fn found(binding: &str) -> Value {
        json!({"name":"fixture","transport":"stdio","scope":"project","enabled":true,"executable":"node","binding":binding,
            "run":{"command":"/opt/private/node","args":["--token","tok_FAKE123"]},"env":{"TOKEN":"tok_FAKE123"}})
    }

    #[test]
    fn only_labels_reach_the_app_and_a_changed_setup_is_not_adopted() {
        let (old, new) = ("ab".repeat(32), "cd".repeat(32));
        let discovery = json!({"servers":[found(&old)]});
        let server = adoption_candidate(&discovery, "project-1", "fixture").unwrap();
        assert!(
            !serde_json::to_string(&server)
                .unwrap()
                .contains("tok_FAKE123")
        );
        let mut catalog = tiller_connectors::Catalog::default();
        catalog.add(server).unwrap();
        let row = pi_row(&found(&old), "project-1", &catalog);
        assert_eq!(
            (&row["adopted"], &row["changed"]),
            (&json!(true), &json!(false))
        );
        let text = row.to_string();
        for hidden in ["tok_FAKE123", "/opt/private", old.as_str()] {
            assert!(!text.contains(hidden), "{hidden}");
        }
        let row = pi_row(&found(&new), "project-1", &catalog);
        assert_eq!(
            (&row["adopted"], &row["changed"]),
            (&json!(false), &json!(true))
        );
        assert_eq!(
            pi_row(&found(&old), "project-2", &catalog)["adopted"],
            false
        );
    }

    #[test]
    fn a_disabled_or_unpinned_pi_server_is_refused() {
        let mut entry = found(&"ab".repeat(32));
        entry["enabled"] = json!(false);
        assert!(adoption_candidate(&json!({"servers":[entry]}), "p", "fixture").is_err());
        let mut entry = found(&"ab".repeat(32));
        entry["run"] = json!({"command":"npx","args":["-y","some-server"]});
        assert!(
            adoption_candidate(&json!({"servers":[entry]}), "p", "fixture")
                .is_err_and(|e| e.contains("npx"))
        );
    }

    #[test]
    fn a_saved_server_is_listed_without_its_query_or_arguments() {
        let server =
            |value: Value| shown(&serde_json::from_value::<Server>(value).unwrap()).to_string();
        let http = server(
            json!({"name":"a","type":"http","url":"https://example.invalid/mcp?token=tok_FAKE123#tok_FAKE123"}),
        );
        assert!(
            http.contains("https://example.invalid/mcp?[redacted]")
                && !http.contains("tok_FAKE123"),
            "{http}"
        );
        assert!(
            server(json!({"name":"a","type":"http","url":"https://example.invalid/mcp"}))
                .contains(r#""https://example.invalid/mcp""#)
        );
        let stdio = server(
            json!({"name":"a","type":"stdio","command":"node","args":["--token","tok_FAKE123"]}),
        );
        assert!(
            stdio.contains(r#""argumentCount":2"#) && !stdio.contains("tok_FAKE123"),
            "{stdio}"
        );
    }

    #[test]
    fn a_failed_check_says_what_to_do_and_never_the_servers_own_words() {
        let said = |value: Value| inspect_problem(&value);
        assert!(
            said(json!({"state":"failed","error":"Did not start."}))
                .unwrap()
                .contains("Run its command in a terminal")
        );
        assert!(
            said(json!({"state":"failed","error":"Could not connect."}))
                .unwrap()
                .contains("Check its address")
        );
        assert!(
            said(json!({"state":"failed","error":"bwrap: namespace"}))
                .unwrap()
                .contains("Bubblewrap")
        );
        assert!(
            said(json!({"state":"unavailable"}))
                .unwrap()
                .contains("key is saved")
        );
        assert_eq!(
            said(json!({"state":"needs-auth","error":"Could not connect."})),
            None
        );
        assert_eq!(said(json!({"state":"connected","tools":[]})), None);
        assert!(
            !said(json!({"state":"failed","error":"denied tok_FAKE123"}))
                .unwrap()
                .contains("tok_FAKE123")
        );
    }
}

#[cfg(test)]
mod check_cleanup_tests {
    use super::*;

    fn alive(pid: i32) -> bool {
        // A zombie has ended; only its parent has not asked yet.
        std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|stat| {
            !stat
                .rsplit(')')
                .next()
                .unwrap_or("")
                .trim_start()
                .starts_with('Z')
        })
    }

    /// The check, a helper it started, and a server as Pi starts one: in its own process group, inside the sandbox, with
    /// a process of its own. Each writes its pid, seen from outside, to a file.
    fn check(dir: &FsPath) -> tokio::process::Command {
        let mut command = tokio::process::Command::new("/bin/sh");
        command.current_dir(dir).stdin(Stdio::null()).arg("-c").arg(
            "echo $$ > check; sleep 300 & echo $! > helper
             setsid /usr/bin/bwrap --die-with-parent --new-session --unshare-user --unshare-all --ro-bind /usr /usr \
               --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --proc /proc --dev /dev \
               --info-fd 3 sh -c 'sleep 300 & wait' 3> sandbox &
             echo $! > server; wait",
        );
        command
    }

    async fn started(dir: &FsPath) -> Vec<(&'static str, i32)> {
        for _ in 0..100 {
            let read = |name: &str| std::fs::read_to_string(dir.join(name)).ok();
            let sandbox = read("sandbox")
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .and_then(|v| v["child-pid"].as_i64());
            let pids: Vec<_> = ["check", "helper", "server"]
                .into_iter()
                .filter_map(|name| Some((name, read(name)?.trim().parse().ok()?)))
                .collect();
            if let (Some(inner), 3) = (sandbox, pids.len()) {
                return pids
                    .into_iter()
                    .chain([("inside the sandbox", inner as i32)])
                    .collect();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("the fixture check did not start");
    }

    async fn ended(pids: &[(&'static str, i32)]) -> Vec<&'static str> {
        let mut left = Vec::new();
        for _ in 0..40 {
            left = pids
                .iter()
                .filter(|(_, pid)| alive(*pid))
                .map(|(name, _)| *name)
                .collect();
            if left.is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        for (_, pid) in pids {
            if alive(*pid) {
                unsafe {
                    libc::kill(*pid, libc::SIGKILL);
                }
            }
        }
        left
    }

    #[tokio::test]
    async fn a_check_that_takes_too_long_ends_with_everything_it_started() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_owned();
        let running = tokio::spawn(check_output(check(&path), Duration::from_secs(2)));
        let pids = started(&path).await;
        assert!(
            pids.iter().all(|(_, pid)| alive(*pid)),
            "control: all run before the limit"
        );
        assert!(running.await.unwrap().is_none());
        assert_eq!(ended(&pids).await, Vec::<&str>::new(), "still running");
    }

    #[tokio::test]
    async fn a_check_nobody_waits_for_any_more_ends_too() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_owned();
        let running = tokio::spawn(check_output(check(&path), Duration::from_secs(60)));
        let pids = started(&path).await;
        running.abort(); // the page was closed
        assert_eq!(ended(&pids).await, Vec::<&str>::new(), "still running");
    }

    #[tokio::test]
    async fn a_check_in_time_returns_what_it_printed() {
        let mut command = tokio::process::Command::new("/bin/sh");
        command.args(["-c", "printf report; exit 1"]);
        let output = check_output(command, Duration::from_secs(10))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (output.stdout.as_slice(), output.status.code()),
            (&b"report"[..], Some(1))
        );
    }

    #[test]
    fn one_server_is_checked_once_at_a_time() {
        let active = SyncMutex::new(HashSet::new());
        let first = begin_check(&active, "jira").unwrap();
        let (status, Json(body)) = begin_check(&active, "jira").err().unwrap();
        assert_eq!(
            (status, body["error"].as_str()),
            (
                StatusCode::CONFLICT,
                Some("This server is already being checked. Wait for that to finish.")
            )
        );
        assert!(
            begin_check(&active, "bitbucket").is_ok(),
            "another server is not held up"
        );
        drop(first);
        assert!(
            begin_check(&active, "jira").is_ok(),
            "free again once the first ended"
        );
    }
}

#[cfg(test)]
mod variable_tests {
    use super::*;
    use axum::http::header;

    fn origin_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        headers
    }
    fn body(name: &str, values: Value) -> AddServer {
        serde_json::from_value(json!({"name":name,"type":"stdio","command":"/usr/bin/true","args":[],"trusted":true,"values":values})).unwrap()
    }
    async fn try_add(app: &Arc<App>, name: &str, values: Value) -> ResultJson {
        add(
            State(app.clone()),
            origin_headers(),
            Json(body(name, values)),
        )
        .await
    }
    async fn act(app: &Arc<App>, name: &str, action: Value) -> ResultJson {
        super::action(
            State(app.clone()),
            Path(name.into()),
            origin_headers(),
            Json(serde_json::from_value(action).unwrap()),
        )
        .await
    }
    fn said(result: ResultJson) -> String {
        let (_, Json(body)) = result.err().expect("the request must be refused");
        body["error"].as_str().unwrap().to_owned()
    }
    async fn servers(app: &Arc<App>) -> Value {
        let Json(list) = list(State(app.clone())).await.unwrap();
        list["servers"].clone()
    }
    /// Every file below the runtime folder that holds this text.
    fn files_with(root: &FsPath, text: &str) -> Vec<std::path::PathBuf> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
            let (path, kind) = (entry.path(), entry.file_type().unwrap());
            if kind.is_dir() {
                found.extend(files_with(&path, text));
            } else if kind.is_file()
                && std::fs::read(&path).is_ok_and(|bytes| {
                    bytes
                        .windows(text.len())
                        .any(|part| part == text.as_bytes())
                })
            {
                found.push(path);
            }
        }
        found
    }
    fn lock_keyring() {
        let done = std::process::Command::new("gdbus")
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
        assert!(done.status.success(), "the fixture keyring was not locked");
    }
    fn isolated(name: &str) -> std::path::PathBuf {
        std::path::PathBuf::from(
            std::env::var_os("TILLER_ISOLATED_KEYRING_TEST")
                .expect("run under the isolated keyring rig"),
        )
        .join(name)
    }

    #[tokio::test]
    async fn tool_access_rejects_stale_defaults_and_project_overrides() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        app.data.lock().await.projects.push(
            serde_json::from_value(json!({"id":"p", "name":"Project", "root":runtime.path()}))
                .unwrap(),
        );
        let mut catalog = app.connectors.load().unwrap();
        catalog
            .add(
                serde_json::from_value(
                    json!({"name":"example","type":"http","url":"https://example.test/mcp"}),
                )
                .unwrap(),
            )
            .unwrap();
        app.connectors.save(&catalog).unwrap();
        let _ = act(
            app,
            "example",
            json!({"action":"default_tools","tools":["read"]}),
        )
        .await
        .unwrap();
        let stale = act(app, "example", json!({"action":"default_tools","tools":["write"],"expected":{"current":null,"default":null}})).await;
        assert!(said(stale).contains("changed elsewhere"));
        assert_eq!(
            app.connectors.load().unwrap().defaults["example"],
            vec!["read"]
        );
        let inherited = json!({"current":null,"default":["read"]});
        let _ = act(
            app,
            "example",
            json!({"action":"tools","project":"p","tools":["search"],"expected":inherited}),
        )
        .await
        .unwrap();
        let stale = act(app, "example", json!({"action":"tools","project":"p","tools":[],"expected":{"current":null,"default":["read"]}})).await;
        assert!(said(stale).contains("changed elsewhere"));
        let stale = act(app, "example", json!({"action":"inherit_tools","project":"p","expected":{"current":["search"],"default":null}})).await;
        assert!(said(stale).contains("changed elsewhere"));
        assert_eq!(
            app.connectors.load().unwrap().projects["p"]["example"],
            vec!["search"]
        );
        let _ = act(app, "example", json!({"action":"inherit_tools","project":"p","expected":{"current":["search"],"default":["read"]}})).await.unwrap();
    }

    #[tokio::test]
    async fn general_tools_and_project_inheritance_are_persisted() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        let folder = runtime.path().join("project");
        std::fs::create_dir(&folder).unwrap();
        app.data.lock().await.projects.push(
            serde_json::from_value(json!({"id":"p", "name":"Project", "root":folder})).unwrap(),
        );
        let mut catalog = app.connectors.load().unwrap();
        catalog
            .add(
                serde_json::from_value(
                    json!({"name":"example","type":"http","url":"https://example.test/mcp"}),
                )
                .unwrap(),
            )
            .unwrap();
        app.connectors.save(&catalog).unwrap();
        assert!(
            act(
                app,
                "example",
                json!({"action":"default_tools","tools":["read","read"]})
            )
            .await
            .is_ok()
        );
        assert_eq!(
            app.connectors.load().unwrap().session_config("p")[0]["config"]["toolExposure"],
            json!({"read":"direct"})
        );
        assert!(
            act(
                app,
                "example",
                json!({"action":"tools","project":"p","tools":[]})
            )
            .await
            .is_ok()
        );
        assert!(
            app.connectors
                .load()
                .unwrap()
                .session_config("p")
                .is_empty()
        );
        assert!(
            act(
                app,
                "example",
                json!({"action":"inherit_tools","project":"p"})
            )
            .await
            .is_ok()
        );
        assert_eq!(
            app.connectors.load().unwrap().session_config("p")[0]["config"]["toolExposure"],
            json!({"read":"direct"})
        );
        assert!(
            act(
                app,
                "example",
                json!({"action":"inherit_tools","project":"missing"})
            )
            .await
            .is_err()
        );
        assert!(
            act(
                app,
                "example",
                json!({"action":"default_tools","tools":["*"]})
            )
            .await
            .is_err()
        );
        let Json(result) = list(State(app.clone())).await.unwrap();
        assert_eq!(result["defaults"]["example"], json!(["read"]));
        let mut catalog = app.connectors.load().unwrap();
        catalog
            .add(Server {
                name: "pi-local".into(),
                transport: Transport::Pi {
                    project: "p".into(),
                    pi_name: "pi-local".into(),
                    scope: "project".into(),
                    kind: "http".into(),
                    binding: "a".repeat(64),
                },
            })
            .unwrap();
        app.connectors.save(&catalog).unwrap();
        assert!(
            act(
                app,
                "pi-local",
                json!({"action":"default_tools","tools":["read"]})
            )
            .await
            .is_err()
        );
        assert!(
            act(
                app,
                "pi-local",
                json!({"action":"tools","project":"other","tools":["read"]})
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn plain_values_are_shown_and_bad_names_are_refused_with_a_reason() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        assert!(
            said(
                try_add(
                    app,
                    "one",
                    json!([{"name":"LD_PRELOAD","value":"x","secret":false}])
                )
                .await
            )
            .contains("how programs load")
        );
        assert!(said(try_add(app, "one", json!([{"name":"A","value":"x","secret":false},{"name":"A","value":"y","secret":false}])).await).contains("twice"));
        assert!(
            said(
                try_add(
                    app,
                    "one",
                    json!([{"name":"A","value":"two\nlines","secret":false}])
                )
                .await
            )
            .contains("one line")
        );
        // A declared secret always comes with its value.
        let mut unfilled = body("one", json!([]));
        if let Transport::Stdio { variables, .. } = &mut unfilled.server.transport {
            variables.insert("TOKEN".into(), None);
        }
        assert!(
            add(State(app.clone()), origin_headers(), Json(unfilled))
                .await
                .is_err()
        );
        assert_eq!(
            servers(app).await,
            json!({}),
            "a refused server is not added"
        );

        let _ = try_add(
            app,
            "one",
            json!([{"name":"PORT","value":"3000","secret":false}]),
        )
        .await
        .unwrap();
        assert_eq!(
            servers(app).await["one"]["variables"],
            json!({"PORT":"3000"})
        );
        let _ = act(
            app,
            "one",
            json!({"action":"set_variable","variable":"PORT","value":"4000","secret":false}),
        )
        .await
        .unwrap();
        assert_eq!(
            servers(app).await["one"]["variables"],
            json!({"PORT":"4000"})
        );
        assert!(
            act(
                app,
                "one",
                json!({"action":"set_variable","variable":"OTHER","value":"x","secret":false})
            )
            .await
            .is_err()
        );
        let _ = act(
            app,
            "one",
            json!({"action":"remove_variable","variable":"PORT"}),
        )
        .await
        .unwrap();
        assert_eq!(servers(app).await["one"]["variables"], Value::Null);

        // Added to a server that is already there, under the rules for a new one.
        let more = |name: &str, value: &str| json!({"action":"add_variable","variable":name,"value":value,"secret":false});
        let _ = act(app, "one", more("PORT", "5000")).await.unwrap();
        assert!(said(act(app, "one", more("PORT", "6000")).await).contains("already has"));
        assert!(said(act(app, "one", more("LD_PRELOAD", "x")).await).contains("how programs load"));
        assert!(said(act(app, "one", more("OTHER", "two\nlines")).await).contains("one line"));
        assert_eq!(
            servers(app).await["one"]["variables"],
            json!({"PORT":"5000"}),
            "a refused variable changed something"
        );
        for n in 1..32 {
            let _ = act(app, "one", more(&format!("V{n}"), "x")).await.unwrap();
        }
        assert!(said(act(app, "one", more("ONE_MORE", "x")).await).contains("up to 32"));
        let remote = serde_json::from_value(
            json!({"name":"far","type":"http","url":"https://example.com/mcp","piAccount":true}),
        )
        .unwrap();
        let _ = add(State(app.clone()), origin_headers(), Json(remote))
            .await
            .unwrap();
        assert!(said(act(app, "far", more("PORT", "1")).await).contains("Only a local server"));
    }

    async fn chat_lines(app: &App, id: &str) -> Vec<String> {
        let data = app.data.lock().await;
        data.chats
            .iter()
            .find(|chat| chat.id == id)
            .unwrap()
            .messages
            .iter()
            .map(|m| format!("{}: {}", m.speaker, m.text))
            .collect()
    }
    fn turn_of(app: &App, left_out: &[(&str, &str)], written: Option<Value>) -> McpOperation {
        let servers: Vec<Value> = ["one", "two"]
            .iter()
            .map(|name| json!({"name":name,"config":{}}))
            .collect();
        let directory = app.connectors.session(&servers, "p", "c", "chat").unwrap();
        if let Some(written) = written {
            std::fs::write(directory.path().join("left-out.json"), written.to_string()).unwrap();
        }
        McpOperation {
            broker: None,
            directory,
            pi_root: None,
            offers: true,
            left_out: left_out
                .iter()
                .map(|(name, text)| (name.to_string(), text.to_string()))
                .collect(),
        }
    }

    #[tokio::test]
    async fn a_chat_names_each_left_out_server_once_per_problem_and_the_turn_goes_on() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        app.data.lock().await.chats = vec![
            super::super::new_chat("c".into(), None),
            super::super::new_chat("d".into(), None),
        ];
        let turn = async |left_out: &[(&str, &str)], written: Option<Value>| {
            assert_eq!(
                telling(app, "c", Some(&turn_of(app, left_out, written)), async {
                    "answer"
                })
                .await,
                "answer"
            );
            chat_lines(app, "c").await
        };
        assert!(
            turn(&[], Some(json!({}))).await.is_empty(),
            "control: every server takes part"
        );
        let first = turn(
            &[("one", "one has no key")],
            Some(json!({"one":"key","two":"program","stranger":"program"})),
        )
        .await;
        assert_eq!(first.len(), 1, "one message for both: {first:?}");
        assert!(
            first[0].starts_with("Tiller: one has no key\n\n")
                && first[0].contains("server two")
                && first[0].contains("program was not found"),
            "{first:?}"
        );
        assert!(
            !first[0].contains("stranger") && !first[0].contains("saved key or value"),
            "{first:?}"
        );
        assert_eq!(
            turn(
                &[("one", "one has no key")],
                Some(json!({"one":"key","two":"program"}))
            )
            .await
            .len(),
            1,
            "said again"
        );
        // One of them is repaired: the other is no news. A different problem is, and so is one that comes back.
        assert_eq!(turn(&[], Some(json!({"two":"program"}))).await.len(), 1);
        assert!(turn(&[], Some(json!({"two":"not-started"}))).await[1].contains("did not start"));
        assert_eq!(
            turn(
                &[("one", "one has no key")],
                Some(json!({"one":"key","two":"not-started"}))
            )
            .await[2],
            "Tiller: one has no key"
        );
        // Pi stopped before it could report: what the engine knows is said, and nothing counts as repaired.
        assert_eq!(
            turn(&[("two", "two has no key")], None).await[3],
            "Tiller: two has no key"
        );
        assert_eq!(turn(&[("one", "one has no key")], None).await.len(), 4);
        assert!(chat_lines(app, "d").await.is_empty(), "another chat got it");
    }

    #[tokio::test]
    async fn a_left_out_server_is_named_while_the_turn_still_runs() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        app.data.lock().await.chats = vec![super::super::new_chat("c".into(), None)];
        let operation = turn_of(app, &[], None);
        let file = operation.directory.path().join("left-out.json");
        telling(app, "c", Some(&operation), async {
            std::fs::write(&file, r#"{"two":"refused"}"#).unwrap();
            tokio::time::timeout(Duration::from_secs(5), async {
                while chat_lines(app, "c").await.is_empty() {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
            })
            .await
            .expect("nothing was said before the turn ended");
        })
        .await;
        assert_eq!(chat_lines(app, "c").await.len(), 1);
    }

    #[test]
    fn every_reason_the_session_can_write_has_its_own_words() {
        let source = include_str!("../../providers/assets/mcp-left-out.mjs");
        let other = left_out_text("one", "setup");
        let mut seen = HashSet::new();
        for reason in [
            "slow",
            "program",
            "folder",
            "key",
            "trust",
            "pi",
            "sandbox",
            "not-started",
            "not-reached",
            "sign-in",
            "refused",
        ] {
            assert!(
                source.contains(&format!("'{reason}'")),
                "{reason} is not a reason the session writes"
            );
            let text = left_out_text("one", reason);
            assert!(
                text != other && text.contains("server one") && seen.insert(text.clone()),
                "{reason}: {text}"
            );
        }
    }

    #[tokio::test]
    async fn a_server_saved_before_a_rule_is_named_and_the_turn_runs_without_it() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = super::super::Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        let mut catalog = app.connectors.load().unwrap();
        catalog.servers.insert(
            "old".into(),
            serde_json::from_value(
                json!({"name":"old","type":"stdio","command":"npx","args":["-y","some-server"]}),
            )
            .unwrap(),
        );
        catalog.projects.insert(
            "p".into(),
            [("old".to_owned(), vec!["read".to_owned()])].into(),
        );
        app.connectors.save(&catalog).unwrap();
        let operation = prepare(app, "p", "c", "chat").await.unwrap().unwrap();
        assert!(
            session(app, Some(&operation)).is_none(),
            "nothing to offer, so no connector session"
        );
        assert!(
            operation.left_out["old"].contains("server old")
                && operation.left_out["old"].contains("no longer allowed"),
            "{:?}",
            operation.left_out
        );
    }

    async fn left_out(app: &App, name: &str) -> String {
        let config = json!(app.connectors.load().unwrap().servers[name]);
        let directory = tempfile::tempdir().unwrap();
        broker_for_config(
            app,
            directory.path(),
            &[json!({"name":name,"config":config})],
        )
        .await
        .unwrap()
        .1[name]
            .chat_text(name)
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_secret_variable_is_kept_by_the_keyring_alone_and_per_server() {
        let runtime = isolated("profile-variables");
        let runner = super::super::Runner::open(&runtime, "tiller://app".into()).unwrap();
        let app = &runner.app;
        NamedKeys::providers(&runtime)
            .save("openai", "fixture-provider-key")
            .await
            .unwrap();
        for (server, value) in [("one", "fixture-value-one"), ("two", "fixture-value-two")] {
            let Json(answer) = try_add(app, server, json!([{"name":"TOKEN","value":value,"secret":true},{"name":"OPENAI_API_KEY","value":"fixture-typed","secret":true}])).await.unwrap();
            assert!(!answer.to_string().contains("fixture-"), "{answer}");
        }
        let shown = servers(app).await;
        assert_eq!(
            shown["one"]["variables"],
            json!({"OPENAI_API_KEY":null,"TOKEN":null})
        );
        assert_eq!(shown["one"]["variableProblem"], Value::Null);
        assert!(!shown.to_string().contains("fixture-"), "{shown}");
        for value in [
            "fixture-value-one",
            "fixture-value-two",
            "fixture-typed",
            "fixture-provider-key",
        ] {
            assert_eq!(
                files_with(&runtime, value),
                Vec::<std::path::PathBuf>::new(),
                "{value} is in a file"
            );
        }
        let keys = NamedKeys::servers(&runtime);
        assert_eq!(keys.load("one/TOKEN").await.unwrap(), "fixture-value-one");
        assert_eq!(keys.load("two/TOKEN").await.unwrap(), "fixture-value-two");
        assert_eq!(
            keys.load("one/OPENAI_API_KEY").await.unwrap(),
            "fixture-typed",
            "Tiller's provider key was used"
        );
        assert!(
            NamedKeys::new(&runtime).list().await.unwrap().is_empty(),
            "a script can see a server's variable"
        );

        // What one server's session is handed: its own values and nothing else.
        let directory = tempfile::tempdir().unwrap();
        let config = json!(app.connectors.load().unwrap().servers["one"]);
        let broker = broker_for_config(
            app,
            directory.path(),
            &[json!({"name":"one","config":config})],
        )
        .await
        .unwrap();
        assert!(broker.1.is_empty());
        let broker = broker.0.unwrap();
        let mut client = tokio::net::UnixStream::connect(&broker.path).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut client, format!("{}\n", broker.nonce).as_bytes())
            .await
            .unwrap();
        let mut handed = String::new();
        tokio::io::AsyncReadExt::read_to_string(&mut client, &mut handed)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&handed).unwrap(),
            json!({"one/OPENAI_API_KEY":"fixture-typed","one/TOKEN":"fixture-value-one"})
        );

        let _ = act(app, "one", json!({"action":"set_variable","variable":"TOKEN","value":"fixture-replaced","secret":true})).await.unwrap();
        assert_eq!(keys.load("one/TOKEN").await.unwrap(), "fixture-replaced");
        assert_eq!(keys.load("two/TOKEN").await.unwrap(), "fixture-value-two");
        let Json(answer) = act(
            app,
            "one",
            json!({"action":"add_variable","variable":"LATER","value":"fixture-later"}),
        )
        .await
        .unwrap();
        assert!(!answer.to_string().contains("fixture-"), "{answer}");
        assert_eq!(keys.load("one/LATER").await.unwrap(), "fixture-later");
        assert!(
            keys.load("two/LATER").await.is_err(),
            "another server got it"
        );
        assert_eq!(servers(app).await["one"]["variables"]["LATER"], Value::Null);
        assert!(
            servers(app).await["one"]["variables"]
                .as_object()
                .unwrap()
                .contains_key("LATER")
        );
        assert_eq!(
            files_with(&runtime, "fixture-later"),
            Vec::<std::path::PathBuf>::new()
        );
        assert!(
            act(
                app,
                "one",
                json!({"action":"add_variable","variable":"LATER","value":"fixture-other"})
            )
            .await
            .is_err()
        );
        assert_eq!(
            keys.load("one/LATER").await.unwrap(),
            "fixture-later",
            "a refused add replaced the value"
        );
        let _ = act(
            app,
            "one",
            json!({"action":"remove_variable","variable":"LATER"}),
        )
        .await
        .unwrap();
        assert!(keys.load("one/LATER").await.is_err());
        // Turned into plain text: the keyring no longer holds it.
        let _ = act(
            app,
            "one",
            json!({"action":"set_variable","variable":"TOKEN","value":"plain-now","secret":false}),
        )
        .await
        .unwrap();
        assert!(keys.load("one/TOKEN").await.is_err());
        assert_eq!(servers(app).await["one"]["variables"]["TOKEN"], "plain-now");
        let _ = act(app, "two", json!({"action":"remove"})).await.unwrap();
        assert_eq!(
            keys.list().await.unwrap(),
            ["one/OPENAI_API_KEY"],
            "removing a server deletes its values"
        );
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_missing_value_is_named_and_the_server_does_not_start() {
        let runtime = isolated("profile-variable-missing");
        let runner = super::super::Runner::open(&runtime, "tiller://app".into()).unwrap();
        let app = &runner.app;
        let _ = try_add(
            app,
            "one",
            json!([{"name":"TOKEN","value":"fixture-value","secret":true}]),
        )
        .await
        .unwrap();
        NamedKeys::servers(&runtime)
            .delete("one/TOKEN")
            .await
            .unwrap();
        let problem = servers(app).await["one"]["variableProblem"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            problem.contains("TOKEN") && problem.contains("missing"),
            "{problem}"
        );
        assert_eq!(
            said(act(app, "one", json!({"action":"inspect"})).await),
            problem
        );
        let told = left_out(app, "one").await;
        assert!(
            told.contains("server one")
                && told.contains("TOKEN is missing")
                && !told.contains("fixture"),
            "{told}"
        );

        // A saved key that is missing leaves out the server that uses it; the other server still gets its key.
        NamedKeys::new(&runtime)
            .save("KEPT_TOKEN", "fixture-kept")
            .await
            .unwrap();
        let uses = |name: &str, key: &str| json!({"name":name,"config":{"type":"stdio","envKeyRefs":{"TOKEN":key}}});
        let directory = tempfile::tempdir().unwrap();
        let (broker, unread) = broker_for_config(
            app,
            directory.path(),
            &[
                uses("gone", "GONE_TOKEN"),
                uses("also", "GONE_TOKEN"),
                uses("works", "KEPT_TOKEN"),
            ],
        )
        .await
        .unwrap();
        assert_eq!(unread.keys().collect::<Vec<_>>(), ["also", "gone"]);
        let told = unread["gone"].chat_text("gone");
        assert!(
            told.contains("saved key GONE_TOKEN is missing") && told.contains("Connectors"),
            "{told}"
        );
        let broker = broker.unwrap();
        let mut client = tokio::net::UnixStream::connect(&broker.path).await.unwrap();
        tokio::io::AsyncWriteExt::write_all(&mut client, format!("{}\n", broker.nonce).as_bytes())
            .await
            .unwrap();
        let mut handed = String::new();
        tokio::io::AsyncReadExt::read_to_string(&mut client, &mut handed)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&handed).unwrap(),
            json!({"KEPT_TOKEN":"fixture-kept"})
        );
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_locked_keyring_adds_nothing_and_removes_nothing() {
        let runtime = isolated("profile-variable-locked");
        let runner = super::super::Runner::open(&runtime, "tiller://app".into()).unwrap();
        let app = &runner.app;
        let secret = || json!([{"name":"TOKEN","value":"fixture-value","secret":true}]);
        let _ = try_add(app, "kept", secret()).await.unwrap();
        lock_keyring();
        assert!(said(try_add(app, "new", secret()).await).contains("keyring"));
        assert!(said(act(app, "kept", json!({"action":"remove"})).await).contains("keyring"));
        assert!(
            said(
                act(
                    app,
                    "kept",
                    json!({"action":"remove_variable","variable":"TOKEN"})
                )
                .await
            )
            .contains("keyring")
        );
        assert!(
            said(
                act(
                    app,
                    "kept",
                    json!({"action":"add_variable","variable":"LATER","value":"fixture-later"})
                )
                .await
            )
            .contains("keyring")
        );
        let shown = servers(app).await;
        assert_eq!(
            shown.as_object().unwrap().keys().collect::<Vec<_>>(),
            ["kept"]
        );
        assert_eq!(shown["kept"]["variables"], json!({"TOKEN":null}));
        let problem = shown["kept"]["variableProblem"].as_str().unwrap();
        assert!(
            problem.contains("TOKEN") && problem.contains("locked"),
            "{problem}"
        );
        assert_eq!(
            said(act(app, "kept", json!({"action":"inspect"})).await),
            problem
        );
        let told = left_out(app, "kept").await;
        assert!(
            told.contains("server kept")
                && told.contains("TOKEN")
                && told.contains("locked")
                && !told.contains("fixture"),
            "{told}"
        );
    }
}

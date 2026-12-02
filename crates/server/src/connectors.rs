use super::{App, ResultJson, error, origin};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{path::Path as FsPath, process::Stdio, sync::Arc, time::Duration};
use tiller_connectors::{Server, Transport};
use tiller_providers::McpSession;

fn unavailable() -> (StatusCode, Json<Value>) {
    error(
        StatusCode::SERVICE_UNAVAILABLE,
        "Could not access the local connector store.",
    )
}

pub async fn list(State(app): State<Arc<App>>) -> ResultJson {
    let catalog = app.connectors.load().map_err(|_| unavailable())?;
    let auth = app.connector_sign_in.lock().await;
    Ok(Json(
        json!({"servers":catalog.servers, "projects":catalog.projects, "sign_in":*auth}),
    ))
}

#[derive(Deserialize)]
pub struct AddServer {
    #[serde(default)]
    trusted: bool,
    #[serde(flatten)]
    server: Server,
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
    let _lock = app.connector_update.lock().await;
    let mut catalog = app.connectors.load().map_err(|_| unavailable())?;
    catalog
        .add(input.server)
        .map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    app.connectors.save(&catalog).map_err(|_| unavailable())?;
    Ok(Json(json!({})))
}

async fn inspect(app: &App, server: &Server) -> Result<Value, (StatusCode, Json<Value>)> {
    let operation = app.connectors.probe(server).map_err(|_| unavailable())?;
    let mut command = app.engine.mcp_manage(McpSession {
        home: app.connectors.root(),
        operation: operation.path(),
    });
    let output = tokio::time::timeout(
        Duration::from_secs(20),
        command.args(["list", "--json"]).output(),
    )
    .await
    .map_err(|_| {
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
    let problem = server["error"].as_str().filter(|message| {
        message.contains("bwrap:") && (message.contains("namespace")
            || message.contains("Permission denied") || message.contains("Operation not permitted"))
    }).map(|_| "Linux refused to start the Bubblewrap sandbox. Check the system’s Bubblewrap configuration.");
    Ok(json!({"state":server["state"], "tools":server["tools"], "error":problem}))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Action {
    Inspect,
    Login,
    Logout,
    Remove,
    Tools { project: String, tools: Vec<String> },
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
    let server = catalog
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
            .is_some_and(|state| state["pending"] == true)
    {
        return Err(error(
            StatusCode::CONFLICT,
            "Sign-in is already in progress.",
        ));
    }
    match action {
        Action::Inspect => {
            drop(update);
            Ok(Json(inspect(&app, &server).await?))
        }
        Action::Remove => {
            if matches!(server.transport, Transport::Http { .. }) {
                let operation = app.connectors.probe(&server).map_err(|_| unavailable())?;
                let mut command = app.engine.mcp_manage(McpSession {
                    home: app.connectors.root(),
                    operation: operation.path(),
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
            catalog.remove(&name);
            app.connectors.save(&catalog).map_err(|_| unavailable())?;
            app.connector_sign_in.lock().await.remove(&name);
            Ok(Json(json!({})))
        }
        Action::Tools { project, mut tools } => {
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
            });
            let login = matches!(action, Action::Login);
            command
                .args([if login { "login" } else { "logout" }, &name])
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            if login {
                command.args(["--timeout", "180"]);
            }
            let mut child = command.spawn().map_err(|_| unavailable())?;
            app.connector_sign_in
                .lock()
                .await
                .insert(name.clone(), json!({"pending":true}));
            drop(update);
            tokio::spawn(async move {
                let result = tokio::time::timeout(Duration::from_secs(190), child.wait()).await;
                let state = if matches!(result, Ok(Ok(status)) if status.success()) {
                    json!({"finished":true})
                } else {
                    json!({"error":"Pi could not finish the connector sign-in request."})
                };
                app.connector_sign_in.lock().await.insert(name, state);
                drop(operation);
            });
            Ok(Json(json!({"pending":true})))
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

pub fn operation(
    app: &App,
    project: Option<&str>,
    owner: &str,
    kind: &str,
) -> Result<Option<tempfile::TempDir>, String> {
    if !app.private_connector_host {
        return Ok(None);
    }
    let Some(project) = project else {
        return Ok(None);
    };
    let catalog = app
        .connectors
        .load()
        .map_err(|_| "Could not read project connector permissions.")?;
    let config = catalog.session_config(project);
    if config.is_empty() {
        return Ok(None);
    }
    app.connectors
        .session(&config, project, owner, kind)
        .map(Some)
        .map_err(|_| "Could not start project connector session.".into())
}

pub fn session<'a>(app: &'a App, operation: Option<&'a FsPath>) -> Option<McpSession<'a>> {
    operation.map(|operation| McpSession {
        home: app.connectors.root(),
        operation,
    })
}

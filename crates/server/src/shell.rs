use super::{App, ResultJson, TerminalTarget, error, origin, terminal_folder};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::json;
use std::{io, sync::Arc};
use tiller_terminal::{Frame, Geometry};

#[derive(Deserialize)]
pub(super) struct Size {
    cols: u16,
    rows: u16,
}

impl From<Size> for Geometry {
    fn from(size: Size) -> Self {
        Self {
            cols: size.cols,
            rows: size.rows,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Request {
    Attach {
        target: TerminalTarget,
        id: Option<String>,
    },
    Start {
        target: TerminalTarget,
        size: Size,
    },
    List {
        project_id: Option<String>,
    },
    New {
        target: TerminalTarget,
        size: Size,
    },
    Exchange {
        id: String,
        cursor: u64,
        #[serde(default)]
        input: String,
        size: Option<Size>,
    },
    End {
        id: String,
    },
    Close {
        id: String,
    },
}

fn frame(value: Frame) -> serde_json::Value {
    json!({"id": value.id, "cwd": value.cwd, "current_cwd": value.current_cwd, "from": value.from, "next": value.next,
        "bytes": STANDARD.encode(value.bytes), "active": value.active, "stopping": value.stopping, "more": value.more})
}

fn shell_error(problem: io::Error) -> (StatusCode, Json<serde_json::Value>) {
    match problem.kind() {
        io::ErrorKind::InvalidInput => error(StatusCode::BAD_REQUEST, problem.to_string()),
        io::ErrorKind::WouldBlock => error(StatusCode::CONFLICT, problem.to_string()),
        io::ErrorKind::NotFound => error(
            StatusCode::NOT_FOUND,
            "The shell or its folder is unavailable.",
        ),
        _ => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The interactive shell could not be opened.",
        ),
    }
}

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> ResultJson {
    origin(&app, &headers)?;
    if headers
        .get("x-tiller-desktop")
        .and_then(|value| value.to_str().ok())
        != Some("shell")
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "Use the Tiller terminal dock.",
        ));
    }

    let result = match request {
        Request::List { project_id } => {
            let data = app.data.lock().await;
            if let Some(id) = &project_id
                && !data
                    .projects
                    .iter()
                    .any(|project| &project.id == id && !project.archived)
            {
                return Err(error(StatusCode::NOT_FOUND, "Select an open project."));
            }
            let mut tabs = Vec::new();
            let mut collect = |target: String, run: Option<&str>| {
                for tab in app.shells.tabs(&target) {
                    tabs.push(
                        json!({"id":tab.id,"cwd":tab.cwd,"current_cwd":tab.current_cwd,"number":tab.number,"run_id":run,
                        "active":tab.active,"stopping":tab.stopping}),
                    );
                }
            };
            if let Some(id) = &project_id {
                collect(format!("project-{id}"), None);
            }
            for run in data.runs.iter().filter(|run| run.project_id == project_id) {
                collect(format!("run-{}", run.id), Some(&run.id));
            }
            json!({ "tabs": tabs })
        }
        Request::Attach { target, id } => {
            if let Some(id) = &target.run_id {
                let data = app.data.lock().await;
                if !data
                    .runs
                    .iter()
                    .any(|run| &run.id == id && run.project_id == target.project_id)
                {
                    return Err(error(
                        StatusCode::NOT_FOUND,
                        "Run checkout not found for this project.",
                    ));
                }
            }
            let key = target
                .key()
                .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Choose a terminal folder."))?;
            let session = match id {
                Some(id) => app.shells.attach_tab(&key, &id),
                None => app.shells.attach(&key),
            };
            session.map(frame).unwrap_or(serde_json::Value::Null)
        }
        Request::Start { target, size } => open(app, target, size.into(), false).await?,
        Request::New { target, size } => open(app, target, size.into(), true).await?,
        Request::Exchange {
            id,
            cursor,
            input,
            size,
        } => frame(
            app.shells
                .exchange(&id, cursor, input, size.map(Into::into))
                .map_err(shell_error)?,
        ),
        Request::End { id } => {
            app.shells.end(&id).map_err(shell_error)?;
            json!({"ended":true})
        }
        Request::Close { id } => {
            app.shells.close(&id).map_err(shell_error)?;
            json!({"closed":true})
        }
    };
    Ok(Json(result))
}

async fn open(
    app: Arc<App>,
    target: TerminalTarget,
    size: Geometry,
    new_tab: bool,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    tokio::spawn(start(app, target, size, new_tab))
        .await
        .map_err(|_| {
            error(
                StatusCode::SERVICE_UNAVAILABLE,
                "The shell startup stopped.",
            )
        })?
}

async fn start(
    app: Arc<App>,
    target: TerminalTarget,
    size: Geometry,
    new_tab: bool,
) -> Result<serde_json::Value, (StatusCode, Json<serde_json::Value>)> {
    let key = target
        .key()
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Choose a terminal folder."))?;
    let _checkout = app.checkout_changes.lock().await;
    let _apply = app.applying.lock().await;
    let jobs = app.jobs.lock().await;
    let data = app.data.lock().await;
    let folder = terminal_folder(&app, &target, &jobs, &data)?;
    let shell_host = app.clone();
    let opened = tokio::task::spawn_blocking(move || {
        if new_tab {
            shell_host.shells.start_tab(&key, &folder, size)
        } else {
            shell_host.shells.start(&key, &folder, size)
        }
    })
    .await
    .map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "The shell startup stopped.",
        )
    })?;
    opened.map(frame).map_err(shell_error)
}

pub(super) fn check_run_shell(
    app: &App,
    id: &str,
) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if app.shells.is_active(&format!("run-{id}")) {
        return Err(error(
            StatusCode::CONFLICT,
            "End the checkout's interactive shell before changing the run.",
        ));
    }
    Ok(())
}

//! Local desktop adapter. Model-originated actions use the authenticated native protocol.
use super::*;
use tiller_teams::{Error, Request, Store};

fn failure(e: Error) -> (StatusCode, Json<Value>) {
    let (code, message) = match e {
        Error::Invalid(m) => (StatusCode::BAD_REQUEST, m),
        Error::Missing(m) => (StatusCode::NOT_FOUND, m),
        Error::Conflict(m) => (StatusCode::CONFLICT, m),
        Error::Forbidden(m) => (StatusCode::FORBIDDEN, m),
        Error::Storage(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Team storage is unavailable".into(),
        ),
    };
    error(code, message)
}
async fn access(app: &App, project: &str) -> Result<(), (StatusCode, Json<Value>)> {
    if app
        .data
        .lock()
        .await
        .projects
        .iter()
        .any(|p| p.id == project && !p.archived && p.backup_folder.is_none())
    {
        Ok(())
    } else {
        Err(error(
            StatusCode::NOT_FOUND,
            "Open an active project to use teams",
        ))
    }
}
async fn read<F>(app: &App, project: &str, operation: F) -> ResultJson
where
    F: FnOnce(&Store) -> Result<Value, Error> + Send + 'static,
{
    access(app, project).await?;
    let root = app.runtime.join("teams");
    tokio::task::spawn_blocking(move || operation(&Store::open(&root)?))
        .await
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Team worker interrupted"))?
        .map(Json)
        .map_err(failure)
}
pub(super) async fn snapshot(
    State(app): State<Arc<App>>,
    Path(project): Path<String>,
) -> ResultJson {
    let id = project.clone();
    read(&app, &project, move |store| store.snapshot(&id)).await
}
#[derive(Deserialize)]
pub(super) struct Cursor {
    #[serde(default)]
    after: u64,
}
pub(super) async fn events(
    State(app): State<Arc<App>>,
    Path(project): Path<String>,
    Query(cursor): Query<Cursor>,
) -> ResultJson {
    let id = project.clone();
    read(&app, &project, move |store| store.events(&id, cursor.after)).await
}
pub(super) async fn command(
    State(app): State<Arc<App>>,
    Path(project): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> ResultJson {
    origin(&app, &headers)?;
    let id = project.clone();
    read(&app, &project, move |store| {
        store.execute(&id, &request, evidence_now() as i64)
    })
    .await
}

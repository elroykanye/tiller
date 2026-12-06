//! Namespace-scoped Kubernetes inventory through the user's existing kubectl login.
use super::*;
use std::io::Write;
#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Access {
    context: String,
    namespace: String,
    enabled: bool,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Action {
    Status,
    Configure(Access),
    List { resource: String },
}
fn file(app: &App, id: &str) -> PathBuf {
    app.runtime
        .join(format!("cluster-{:x}.json", Sha256::digest(id.as_bytes())))
}
fn config(app: &App, id: &str) -> io::Result<Option<Access>> {
    match fs::read(file(app, id)) {
        Ok(b) => Ok(Some(serde_json::from_slice(&b)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
fn kubectl() -> Option<&'static str> {
    [
        "/usr/bin/kubectl",
        "/usr/local/bin/kubectl",
        "/snap/bin/kubectl",
    ]
    .into_iter()
    .find(|p| FsPath::new(p).is_file())
}
pub(super) async fn inventory(app: &App, id: &str, resource: &str) -> Result<Value, String> {
    if !app.private_connector_host {
        return Err("Cluster reads require the desktop host.".into());
    }
    super::pi_runtime::project_root(app, id)
        .await
        .map_err(|_| "Open a local project.")?;
    let access = config(app, id)
        .map_err(|e| e.to_string())?
        .filter(|c| c.enabled)
        .ok_or("Enable cluster reads for this project first.")?;
    if ![
        "pods",
        "deployments",
        "services",
        "jobs",
        "cronjobs",
        "statefulsets",
    ]
    .contains(&resource)
    {
        return Err("Choose a supported resource type.".into());
    }
    let binary = kubectl().ok_or("kubectl is unavailable on this computer.")?;
    let mut cmd = tokio::process::Command::new(binary);
    cmd.current_dir("/")
        .args([
            "--context",
            &access.context,
            "--namespace",
            &access.namespace,
            "--request-timeout=8s",
            "get",
            resource,
            "--no-headers",
            "-o",
            "custom-columns=NAME:.metadata.name,CREATED:.metadata.creationTimestamp",
        ])
        .kill_on_drop(true);
    cmd.stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    use tokio::io::AsyncReadExt;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("Cluster output unavailable.")?
        .take(65537);
    let mut output = Vec::new();
    tokio::time::timeout(std::time::Duration::from_secs(12),async {
        stdout.read_to_end(&mut output).await.map_err(|e|e.to_string())?;
        if output.len()>65536{return Err("Cluster result exceeds 64 KiB. Select a smaller namespace.".to_string())}
        if !child.wait().await.map_err(|e|e.to_string())?.success(){return Err("kubectl could not list this resource. Check the context, namespace and cluster permissions.".into())}Ok(())
    }).await.map_err(|_|"Cluster read timed out.")??;
    let rows = String::from_utf8_lossy(&output)
        .lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            Some(json!({"name":cols.next()?,"created":cols.next()?}))
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"context":access.context,"namespace":access.namespace,"resource":resource,"observed_at":evidence_now(),"rows":rows}),
    )
}
pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::pi_runtime::project_root(&app, &id).await?;
    let problem = |e: io::Error| error(StatusCode::CONFLICT, e.to_string());
    match action {
        Action::List { resource } => {
            return inventory(&app, &id, &resource)
                .await
                .map(Json)
                .map_err(|e| error(StatusCode::CONFLICT, e));
        }
        Action::Configure(c) => {
            if c.context.is_empty()
                || c.context.len() > 253
                || c.context.starts_with('-')
                || c.context.chars().any(char::is_control)
                || c.namespace.is_empty()
                || c.namespace.len() > 63
                || !c
                    .namespace
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "Enter a kubeconfig context and namespace.",
                ));
            }
            let mut tmp = tempfile::NamedTempFile::new_in(&app.runtime).map_err(problem)?;
            serde_json::to_writer(&mut tmp, &c).map_err(|e| problem(e.into()))?;
            tmp.flush().map_err(problem)?;
            tmp.as_file().sync_all().map_err(problem)?;
            tmp.persist(file(&app, &id)).map_err(|e| problem(e.error))?;
        }
        Action::Status => (),
    }
    Ok(Json(
        json!({"access":config(&app,&id).map_err(problem)?,"installed":kubectl().is_some()}),
    ))
}

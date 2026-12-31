use super::*;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    enabled: bool,
    #[serde(default)]
    project_aws_credentials: bool,
    host: String,
    folder: String,
}
fn path(app: &App, project: &str) -> PathBuf {
    app.runtime
        .join("compute")
        .join(format!("{:x}.json", Sha256::digest(project)))
}
fn read(app: &App, project: &str) -> io::Result<Profile> {
    match fs::read(path(app, project)) {
        Ok(b) => Ok(serde_json::from_slice(&b)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Profile::default()),
        Err(e) => Err(e),
    }
}
pub(super) async fn get(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    pi_runtime::project_root(&app, &id).await?;
    read(&app, &id)
        .map(|p| Json(json!(p)))
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))
}
pub(super) async fn set(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    h: HeaderMap,
    Json(p): Json<Profile>,
) -> ResultJson {
    origin(&app, &h)?;
    pi_runtime::project_root(&app, &id).await?;
    if p.enabled
        && (p.host.is_empty()
            || p.host.starts_with('-')
            || p.host.len() > 180
            || !p
                .host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.@".contains(&b))
            || !FsPath::new(&p.folder).is_absolute()
            || p.folder.len() > 1024
            || p.folder.chars().any(char::is_control))
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose an SSH host and an absolute remote project path.",
        ));
    }
    continuity::atomic(
        &path(&app, &id),
        &serde_json::to_vec(&p).expect("profile serializes"),
    )
    .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    Ok(Json(json!(p)))
}
pub(super) fn bucket_command(
    app: &App,
    project: &str,
    root: &FsPath,
    binary: &str,
) -> io::Result<tokio::process::Command> {
    if !read(app, project)?.project_aws_credentials {
        return Ok(tokio::process::Command::new(binary));
    }
    let mut cmd = tokio::process::Command::new("/usr/bin/python3");
    cmd.env_clear()
        .args(["-I", "-S", "-c", include_str!("../assets/provider_env.py")])
        .arg(root)
        .args(["aws", binary]);
    Ok(cmd)
}
pub(super) fn command(
    app: &App,
    project_id: Option<&str>,
    root: &FsPath,
    plan: &VerificationPlan,
    markers: bool,
) -> io::Result<tokio::process::Command> {
    command_with_environment(app, project_id, root, plan, markers).map(|(command, _)| command)
}

pub(super) fn command_with_environment(
    app: &App,
    project_id: Option<&str>,
    root: &FsPath,
    plan: &VerificationPlan,
    markers: bool,
) -> io::Result<(tokio::process::Command, bool)> {
    let profile = project_id
        .map(|id| read(app, id))
        .transpose()?
        .unwrap_or_default();
    if !profile.enabled {
        let mut sandbox =
            project::verification_sandbox(root, plan, app.engine.bundled_node(), markers)?;
        sandbox.env("TILLER_PRIVATE_ROOT", &app.runtime);
        return Ok((sandbox, true));
    }
    // The remote host supplies its own /usr/bin toolchain and must match all pinned versions.
    let original = project::verification_sandbox(root, plan, None, markers)?;
    let mut args = original.as_std().get_args().skip(5).peekable();
    let mut remote = tokio::process::Command::new("/usr/bin/python3");
    remote
        .kill_on_drop(true)
        .env("TILLER_PRIVATE_ROOT", &app.runtime)
        .args([
            "-I",
            "-S",
            "-c",
            include_str!("../assets/remote_check.py"),
            &profile.host,
            &profile.folder,
            tiller_providers::PROJECT_MOUNTS,
        ])
        .arg(root);
    while let Some(arg) = args.next() {
        if arg == "--ro-bind"
            && args
                .peek()
                .is_some_and(|p| p.to_string_lossy().ends_with("/node"))
        {
            args.next();
            args.next();
        } else {
            remote.arg(arg);
        }
    }
    Ok((remote, false))
}
pub(super) async fn verify(
    app: &App,
    project_id: Option<&str>,
    root: &FsPath,
    plan: &VerificationPlan,
) -> io::Result<(bool, String)> {
    if project::shell_trap(&plan.test) || project::shell_trap(&plan.setup) {
        return Err(io::Error::other("This check may terminate its own shell."));
    }
    let command = command(app, project_id, root, plan, true)?;
    project::verification_output(command, plan, std::time::Duration::from_secs(280)).await
}

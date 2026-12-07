//! Opt-in GitHub synchronization of project continuity files.
use super::*;
use std::os::unix::fs::MetadataExt;
use tokio::process::Command;

const INTERVAL: u64 = 60 * 60 * 1000;
const MAX_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Config {
    enabled: bool,
    repository: String,
    branch: String,
    author_name: String,
    author_email: String,
    #[serde(default)]
    next_at_ms: u64,
    #[serde(default)]
    last_attempt_ms: Option<u64>,
    #[serde(default)]
    last_success_ms: Option<u64>,
    #[serde(default)]
    last_head: Option<String>,
    #[serde(default)]
    last_error: Option<String>,
}

fn path(app: &App, project: &str) -> PathBuf {
    app.runtime
        .join("record-sync")
        .join(format!("{:x}.json", Sha256::digest(project.as_bytes())))
}
fn load(app: &App, project: &str) -> io::Result<Option<Config>> {
    match fs::read(path(app, project)) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}
fn save(app: &App, project: &str, value: &Config) -> io::Result<()> {
    continuity::atomic(&path(app, project), &serde_json::to_vec(value)?)
}
fn branch_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 180
        && !s.starts_with(['-', '/', '.'])
        && !s.ends_with(['/', '.'])
        && !s.contains("..")
        && !s.contains("//")
        && !s.contains("@{")
        && !s.ends_with(".lock")
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_/ .".contains(&c))
        && !s.contains(' ')
        && s.split('/').all(|p| {
            !p.is_empty() && !p.starts_with('.') && !p.ends_with('.') && !p.ends_with(".lock")
        })
}
fn config_valid(c: &Config) -> bool {
    tiller_integrations::GitHubRepository::from_origin(&format!(
        "https://github.com/{}",
        c.repository
    ))
    .is_some()
        && branch_ok(&c.branch)
        && !c.author_name.trim().is_empty()
        && c.author_name.len() <= 120
        && !c.author_name.chars().any(char::is_control)
        && c.author_email.contains('@')
        && c.author_email.len() <= 254
        && !c
            .author_email
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '<' || ch == '>')
}

fn inspect_tree(path: &FsPath, total: &mut u64) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err("Could not read continuity records.".into()),
    };
    if meta.is_symlink() {
        return Err("Continuity records contain a symlink; review it before syncing.".into());
    }
    if meta.is_dir() {
        let mut files = false;
        for child in fs::read_dir(path).map_err(|_| "Could not read continuity records.")? {
            let child = child.map_err(|_| "Could not read continuity records.")?;
            let name = child.file_name().to_string_lossy().to_ascii_lowercase();
            if name == ".git"
                || name == ".secrets"
                || name.starts_with(".env")
                || name == "auth.json"
                || name == "credentials.json"
            {
                return Err(
                    "Protected content in the records folder cannot be synchronized.".into(),
                );
            }
            files |= inspect_tree(&child.path(), total)?;
        }
        return Ok(files);
    }
    if !meta.is_file() || meta.nlink() != 1 || meta.len() > 16 * 1024 * 1024 {
        return Err("A record is linked, unsupported or too large to sync.".into());
    }
    *total = total
        .checked_add(meta.len())
        .ok_or("Records are too large to sync.")?;
    if *total > MAX_BYTES {
        return Err("Continuity records exceed the 50 MiB sync limit.".into());
    }
    let bytes = fs::read(path).map_err(|_| "Could not read a continuity record.")?;
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| "Only text continuity records can be synchronized.")?;
    if tiller_channel::private(text) {
        return Err(
            "A continuity record contains protected content. Remove it before syncing.".into(),
        );
    }
    Ok(true)
}

fn git(root: &FsPath) -> Command {
    let mut cmd = Command::new("/usr/bin/git");
    cmd.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", "/nonexistent")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .current_dir(root)
        .args([
            "--no-pager",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
        ])
        .kill_on_drop(true);
    cmd
}
async fn command(mut cmd: Command) -> Result<std::process::Output, String> {
    tokio::time::timeout(Duration::from_secs(90), cmd.output())
        .await
        .map_err(|_| "Git timed out. Check the remote before retrying.".to_owned())?
        .map_err(|_| "Could not start Git.".into())
}
async fn run(root: &FsPath, args: &[&str]) -> Result<String, String> {
    let mut cmd = git(root);
    cmd.args(args);
    let output = command(cmd).await?;
    if !output.status.success() {
        return Err("Git could not prepare the records repository.".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "Git returned invalid text.".into())
}

/// Prepare a commit locally; the caller performs a separate authenticated, non-force push.
async fn commit(root: &FsPath, c: &Config) -> Result<Option<String>, String> {
    fs::create_dir_all(root).map_err(|_| "Could not create the records folder.")?;
    if !fs::symlink_metadata(root).is_ok_and(|meta| meta.is_dir())
        || root.canonicalize().ok().as_deref() != Some(root)
    {
        return Err("The continuity records folder changed or is unavailable.".into());
    }
    let mut total = 0;
    let mut tracked = Vec::new();
    for name in ["MEMORY.md", "notes", "handovers"] {
        let item = root.join(name);
        if inspect_tree(&item, &mut total)? {
            tracked.push(name);
        }
    }
    let gitdir = root.join(".git");
    let marker = root.join(".tiller-sync-owned");
    let git_meta = fs::symlink_metadata(&gitdir);
    if matches!(&git_meta,Err(e) if e.kind()==io::ErrorKind::NotFound) {
        if tracked.is_empty() {
            return Ok(None);
        }
        run(root, &["init", "-q", "-b", &c.branch]).await?;
        continuity::atomic(&marker, b"tiller-records-v1\n")
            .map_err(|_| "Could not mark the records repository.")?;
    } else if !git_meta.is_ok_and(|meta| meta.is_dir())
        || !fs::symlink_metadata(&marker)
            .is_ok_and(|meta| meta.is_file() && meta.nlink() == 1 && meta.len() <= 64)
        || fs::read(&marker).ok().as_deref() != Some(b"tiller-records-v1\n")
    {
        return Err(
            "The records folder already contains a Git repository not created by Tiller.".into(),
        );
    }
    if gitdir.is_symlink() || !gitdir.is_dir() {
        return Err("The records Git directory is invalid.".into());
    }
    if run(root, &["rev-parse", "--show-toplevel"]).await?.trim() != root.to_str().unwrap_or("")
        || run(root, &["branch", "--show-current"]).await?.trim() != c.branch
    {
        return Err("The records repository or branch changed. Review sync settings.".into());
    }
    let allowed = ["MEMORY.md", "notes", "handovers"];
    let staged = run(root, &["diff", "--cached", "--name-only", "-z"]).await?;
    if staged.split('\0').filter(|s| !s.is_empty()).any(|s| {
        !allowed
            .iter()
            .any(|base| s == *base || s.starts_with(&format!("{base}/")))
    }) {
        return Err(
            "The records repository has other staged changes; review them before syncing.".into(),
        );
    }
    let previous = run(
        root,
        &["ls-files", "-z", "--", "MEMORY.md", "notes", "handovers"],
    )
    .await?;
    for base in allowed {
        if !tracked.contains(&base)
            && previous
                .split('\0')
                .any(|s| s == base || s.starts_with(&format!("{base}/")))
        {
            tracked.push(base);
        }
    }
    if tracked.is_empty() {
        return Ok(None);
    }
    let mut add = vec!["add", "-A", "--"];
    add.extend(tracked);
    run(root, &add).await?;
    let mut diff = git(root);
    diff.args(["diff", "--cached", "--quiet", "--exit-code"]);
    let state = command(diff).await?;
    if state.status.code() == Some(1) {
        let mut cmd = git(root);
        cmd.env("GIT_AUTHOR_NAME", &c.author_name)
            .env("GIT_AUTHOR_EMAIL", &c.author_email)
            .env("GIT_COMMITTER_NAME", &c.author_name)
            .env("GIT_COMMITTER_EMAIL", &c.author_email)
            .args(["commit", "-q", "-m", "Update Tiller continuity records"]);
        if !command(cmd).await?.status.success() {
            return Err("Git could not commit the continuity records.".into());
        }
    } else if !state.status.success() {
        return Err("Git could not inspect the staged records.".into());
    }
    let head = run(root, &["rev-parse", "HEAD"]).await?;
    Ok(Some(head.trim().to_owned()))
}

pub(super) async fn status(State(app): State<Arc<App>>, Path(project): Path<String>) -> ResultJson {
    teams::access(&app, &project).await?;
    let config = load(&app, &project).map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    Ok(Json(
        json!({"configuration":config,"included":["memory notes","handovers"],"excluded":["activity ledger","decisions","Pi histories","project files","credentials"]}),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Input {
    enabled: bool,
    repository: String,
    branch: String,
    author_name: String,
    author_email: String,
}
pub(super) async fn configure(
    State(app): State<Arc<App>>,
    Path(project): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    teams::access(&app, &project).await?;
    let _guard = app.release_push.lock().await;
    let config = Config {
        enabled: input.enabled,
        repository: input.repository,
        branch: input.branch,
        author_name: input.author_name,
        author_email: input.author_email,
        next_at_ms: evidence_now().saturating_add(INTERVAL),
        last_attempt_ms: None,
        last_success_ms: None,
        last_head: None,
        last_error: None,
    };
    if !config_valid(&config) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Enter a GitHub owner/repository, a valid branch, and the commit author name and email.",
        ));
    }
    save(&app, &project, &config).map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?;
    Ok(Json(
        json!({"configuration":config,"included":["memory notes","handovers"]}),
    ))
}

async fn sync(app: &Arc<App>, project: &str, force: bool) -> Result<Value, String> {
    let _guard = app.release_push.lock().await;
    teams::access(app, project)
        .await
        .map_err(|_| "Open the project first.")?;
    if let Some(reason) = operations::held(app) {
        return Err(reason);
    }
    let mut config = load(app, project)
        .map_err(|_| "Could not read records sync settings.")?
        .ok_or("Configure records sync first.")?;
    if !config.enabled {
        return Err("Records sync is turned off.".into());
    }
    if !config_valid(&config) {
        return Err("Records sync settings are invalid.".into());
    }
    let now = evidence_now();
    if !force && now < config.next_at_ms {
        return Ok(json!({"status":"not_due"}));
    }
    config.last_attempt_ms = Some(now);
    config.next_at_ms = now.saturating_add(INTERVAL);
    config.last_error = Some(
        "Sync was interrupted before its result was recorded. Check the remote before retrying."
            .into(),
    );
    save(app, project, &config).map_err(|_| "Could not record the sync attempt.")?;
    let result = async {
        let root = record_paths::resolve(&app.runtime, project)
            .map_err(|_| "The continuity records folder is unavailable.")?;
        let Some(head) = commit(&root, &config).await? else {
            return Ok(None);
        };
        let repository = tiller_integrations::GitHubRepository::from_origin(&format!(
            "https://github.com/{}",
            config.repository
        ))
        .ok_or("Invalid GitHub repository.")?;
        let token = app.integrations.github_push_credential().await?;
        project::push_github_branch(&root, &head, &config.branch, &repository, &token).await?;
        Ok::<_, String>(Some(head))
    }
    .await;
    let (failure, outcome) = match result {
        Ok(Some(head)) => {
            config.last_error = None;
            config.last_head = Some(head);
            config.last_success_ms = Some(evidence_now());
            (None, "pushed")
        }
        Ok(None) => {
            config.last_error = None;
            (None, "nothing_to_sync")
        }
        Err(reason) => {
            config.last_error = Some(reason.clone());
            (Some(reason), "failed")
        }
    };
    save(app, project, &config)
        .map_err(|_| "Could not save the sync result. Check the remote before retrying.")?;
    if let Some(reason) = failure {
        return Err(reason);
    }
    Ok(json!({"status":outcome,"configuration":config}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Config {
        Config {
            enabled: true,
            repository: "fixture/records".into(),
            branch: "tiller-records".into(),
            author_name: "Fixture".into(),
            author_email: "fixture@example.invalid".into(),
            next_at_ms: 0,
            last_attempt_ms: None,
            last_success_ms: None,
            last_head: None,
            last_error: None,
        }
    }
    #[tokio::test]
    async fn syncs_only_records_to_a_local_remote_and_tracks_deletions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("records");
        let remote = temp.path().join("remote.git");
        fs::create_dir(&root).unwrap();
        assert!(
            std::process::Command::new("/usr/bin/git")
                .args(["init", "--bare", "-q"])
                .arg(&remote)
                .status()
                .unwrap()
                .success()
        );
        fs::create_dir(root.join("notes")).unwrap();
        fs::write(root.join("notes/note.md"), "A useful note\n").unwrap();
        fs::write(root.join("ignored.txt"), "not a record").unwrap();
        let c = config();
        let head = commit(&root, &c).await.unwrap().unwrap();
        project::push_from_objects(&root, &head, &c.branch, remote.to_str().unwrap(), None)
            .await
            .unwrap();
        let mut command = Command::new("/usr/bin/git");
        command.args([
            "--git-dir",
            remote.to_str().unwrap(),
            "ls-tree",
            "-r",
            "--name-only",
            "refs/heads/tiller-records",
        ]);
        let output = command.output().await.unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8(output.stdout).unwrap(), "notes/note.md\n");
        fs::remove_file(root.join("notes/note.md")).unwrap();
        fs::remove_dir(root.join("notes")).unwrap();
        let new_head = commit(&root, &c).await.unwrap().unwrap();
        assert_ne!(head, new_head);
        project::push_from_objects(&root, &new_head, &c.branch, remote.to_str().unwrap(), None)
            .await
            .unwrap();
        let mut command = Command::new("/usr/bin/git");
        command.args([
            "--git-dir",
            remote.to_str().unwrap(),
            "ls-tree",
            "-r",
            "--name-only",
            "refs/heads/tiller-records",
        ]);
        let output = command.output().await.unwrap();
        assert!(output.status.success());
        assert!(output.stdout.is_empty());
        assert!(
            project::push_from_objects(&root, &head, &c.branch, remote.to_str().unwrap(), None)
                .await
                .is_err(),
            "record sync must not force-push"
        );
    }
    #[test]
    fn rejects_bad_remote_and_protected_records() {
        let mut c = config();
        assert!(config_valid(&c));
        c.repository = "fixture/records?token=secret".into();
        assert!(!config_valid(&c));
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("auth.json"), b"fixture").unwrap();
        assert!(inspect_tree(temp.path(), &mut 0).is_err());
    }
    #[tokio::test]
    async fn sync_is_opt_in_and_configuration_does_not_contact_a_remote() {
        let runtime = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let input: super::super::RegisterProject =
            serde_json::from_value(json!({"path":folder.path()})).unwrap();
        let Json(project) = register_project(State(app.clone()), headers.clone(), Json(input))
            .await
            .unwrap();
        let id = project["id"].as_str().unwrap();
        let Json(before) = status(State(app.clone()), Path(id.into())).await.unwrap();
        assert!(before["configuration"].is_null());
        let input = Input {
            enabled: true,
            repository: "fixture/records".into(),
            branch: "tiller-records".into(),
            author_name: "Fixture".into(),
            author_email: "fixture@example.invalid".into(),
        };
        let Json(saved) = configure(
            State(app.clone()),
            Path(id.into()),
            headers.clone(),
            Json(input),
        )
        .await
        .unwrap();
        assert_eq!(saved["configuration"]["enabled"], true);
        assert!(saved["configuration"]["nextAtMs"].as_u64().unwrap() > evidence_now());
        let root = record_paths::resolve(&app.runtime, id).unwrap();
        assert!(
            !root.join(".git").exists(),
            "configuration must not initialize or push"
        );
        let invalid = Input {
            enabled: true,
            repository: "fixture/records?token=secret".into(),
            branch: "main".into(),
            author_name: "Fixture".into(),
            author_email: "fixture@example.invalid".into(),
        };
        assert!(
            configure(State(app.clone()), Path(id.into()), headers, Json(invalid))
                .await
                .is_err()
        );
        let Json(after) = status(State(app), Path(id.into())).await.unwrap();
        assert_eq!(after["configuration"]["repository"], "fixture/records");
    }
    #[tokio::test]
    async fn refuses_a_symlinked_git_directory_without_following_it() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("records");
        let target = temp.path().join("other");
        fs::create_dir(&root).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(root.join("MEMORY.md"), "test\n").unwrap();
        std::os::unix::fs::symlink(&target, root.join(".git")).unwrap();
        assert!(commit(&root, &config()).await.is_err());
        assert_eq!(fs::read_dir(target).unwrap().count(), 0);
    }
}

pub(super) async fn sync_now(
    State(app): State<Arc<App>>,
    Path(project): Path<String>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    sync(&app, &project, true)
        .await
        .map(Json)
        .map_err(|e| error(StatusCode::CONFLICT, e))
}

pub(super) fn start(app: &Arc<App>) {
    let weak = Arc::downgrade(app);
    tokio::spawn(async move {
        loop {
            let Some(app) = weak.upgrade() else { return };
            if operations::held(&app).is_none() {
                let projects = app
                    .data
                    .lock()
                    .await
                    .projects
                    .iter()
                    .filter(|p| !p.archived && p.backup_folder.is_none())
                    .map(|p| p.id.clone())
                    .collect::<Vec<_>>();
                for project in projects {
                    if load(&app, &project)
                        .ok()
                        .flatten()
                        .is_some_and(|c| c.enabled && evidence_now() >= c.next_at_ms)
                    {
                        let _ = sync(&app, &project, false).await;
                    }
                }
            }
            drop(app);
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

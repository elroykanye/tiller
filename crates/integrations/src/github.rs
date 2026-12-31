use crate::{Entry, oauth::Status, rows, safe_id, text};
use reqwest::Url;
use serde_json::Value;
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tokio::{process::Command, task::AbortHandle, time::timeout};
use uuid::Uuid;

pub struct Repository {
    owner: String,
    name: String,
}

impl Repository {
    pub fn from_origin(remote: &str) -> Option<Self> {
        let path = [
            "https://github.com/",
            "ssh://git@github.com/",
            "git@github.com:",
        ]
        .into_iter()
        .find_map(|prefix| remote.strip_prefix(prefix))?;
        let (owner, name) = path.strip_suffix('/').unwrap_or(path).split_once('/')?;
        let name = name.strip_suffix(".git").unwrap_or(name);
        if owner.is_empty()
            || owner.len() > 39
            || owner.starts_with('-')
            || owner.ends_with('-')
            || !owner
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            || name.is_empty()
            || name.len() > 100
            || matches!(name, "." | "..")
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        {
            return None;
        }
        Some(Self {
            owner: owner.into(),
            name: name.into(),
        })
    }

    pub fn slug(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    fn issues_path(&self) -> String {
        format!(
            "repos/{}/issues?state=open&sort=updated&direction=desc&per_page=30",
            self.slug()
        )
    }

    fn contains(&self, url: &Url, number: u64, pull: bool) -> bool {
        let Some(mut parts) = url.path_segments() else {
            return false;
        };
        parts
            .next()
            .is_some_and(|part| part.eq_ignore_ascii_case(&self.owner))
            && parts
                .next()
                .is_some_and(|part| part.eq_ignore_ascii_case(&self.name))
            && parts.next() == Some(if pull { "pull" } else { "issues" })
            && parts.next().is_some_and(|part| part.parse() == Ok(number))
            && parts.next().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    }
}

#[derive(Default)]
struct Session {
    status: Status,
    source: Option<Source>,
    restore_checked: bool,
    attempt: u64,
    login: Option<AbortHandle>,
}

#[derive(Clone, Copy)]
enum Source {
    Managed,
    External,
}

impl Source {
    fn marker(self) -> &'static str {
        match self {
            Self::Managed => "managed\n",
            Self::External => "external\n",
        }
    }
}

#[derive(Clone)]
struct CliProfile {
    config: PathBuf,
    connection: PathBuf,
    #[cfg(test)]
    executable_override: Option<PathBuf>,
}

pub struct GitHub {
    profile: CliProfile,
    session: Arc<Mutex<Session>>,
}

impl GitHub {
    pub fn new(runtime: &Path) -> Self {
        Self {
            profile: CliProfile {
                config: runtime.join("github-cli"),
                connection: runtime.join("github-connection"),
                #[cfg(test)]
                executable_override: None,
            },
            session: Arc::default(),
        }
    }

    #[cfg(test)]
    fn with_executable(mut self, path: PathBuf) -> Self {
        self.profile.executable_override = Some(path);
        self
    }

    fn lock_session(&self) -> MutexGuard<'_, Session> {
        self.session
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub async fn status(&self) -> Status {
        let mut session = self.lock_session();
        session.status.available = self.profile.executable().is_some();
        if !session.status.available && session.source.take().is_some() {
            session.status.connected = false;
            session.restore_checked = false;
        }
        if session.status.available && !session.restore_checked {
            session.restore_checked = true;
            match self.profile.saved_source() {
                Ok(Some(source)) => self.begin(&mut session, Some(source)),
                Ok(None) => (),
                Err(_) => {
                    session.status.storage_warning = Some(
                        "Tiller couldn’t read its saved GitHub connection. Sign in again to replace it.",
                    )
                }
            }
        }
        session.status.clone()
    }

    pub async fn start(&self) -> Result<Status, String> {
        if self.profile.executable().is_none() {
            return Err("GitHub sign-in is unavailable in this build.".into());
        }
        let mut session = self.lock_session();
        if session.status.pending {
            return Ok(session.status.clone());
        }
        self.begin(&mut session, None);
        Ok(session.status.clone())
    }

    fn begin(&self, session: &mut Session, restore: Option<Source>) {
        session.attempt = session.attempt.wrapping_add(1);
        let attempt = session.attempt;
        session.restore_checked = true;
        session.source = None;
        session.status = Status {
            available: true,
            pending: true,
            restoring: restore.is_some(),
            ..Status::default()
        };
        let profile = self.profile.clone();
        let session_state = self.session.clone();
        let handle = tokio::spawn(async move {
            let outcome = match restore {
                Some(source) if profile.authenticated(source).await => Ok(source),
                Some(_) => Err(
                    "Tiller couldn’t use the saved GitHub sign-in. Please sign in again.".into(),
                ),
                None => profile.connect().await,
            };
            let mut session = session_state
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            profile.finish(&mut session, attempt, restore.is_some(), outcome);
        });
        session.login = Some(handle.abort_handle());
    }

    fn cancel_pending(session: &mut Session) {
        session.attempt = session.attempt.wrapping_add(1);
        if let Some(login) = session.login.take() {
            login.abort();
        }
        session.status.pending = false;
        session.status.restoring = false;
    }

    pub async fn cancel(&self) {
        Self::cancel_pending(&mut self.lock_session());
    }

    pub async fn disconnect(&self) {
        let mut session = self.lock_session();
        Self::cancel_pending(&mut session);
        let failure = match fs::remove_file(&self.profile.connection) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(_) => true,
            Ok(()) => self.profile.connection.parent().is_none_or(|parent| {
                fs::File::open(parent)
                    .and_then(|folder| folder.sync_all())
                    .is_err()
            }),
        };
        *session = Session {
            restore_checked: true,
            attempt: session.attempt,
            ..Session::default()
        };
        if failure {
            session.status.forget_pending = true;
            session.status.storage_warning = Some(
                "Disconnected for now. Tiller couldn’t remove the saved GitHub connection. Try forgetting it again.",
            );
        }
    }

    async fn connected_config(&self) -> Result<Source, String> {
        self.status().await;
        self.lock_session()
            .source
            .ok_or_else(|| "Sign in to GitHub first.".into())
    }

    pub async fn list(&self) -> Result<Vec<Entry>, String> {
        let source = self.connected_config().await?;
        let profile = self.api(source, "user").await?;
        let data = self.api(source, &search_path(&profile, "")?).await?;
        Ok(entries(rows(&data, "items").iter(), None))
    }

    pub async fn list_repository(&self, repository: &Repository) -> Result<Vec<Entry>, String> {
        let source = self.connected_config().await?;
        let data = self.api(source, &repository.issues_path()).await?;
        repository_entries(&data, repository)
    }

    pub(super) async fn read_resource(&self, path: &str) -> Result<Value, String> {
        let source = self.connected_config().await?;
        self.api(source, path).await
    }

    pub(super) async fn push_credential(&self) -> Result<String, String> {
        let source = self.connected_config().await?;
        let result = timeout(
            Duration::from_secs(10),
            self.profile
                .command(source)?
                .args(["auth", "token", "--hostname", "github.com"])
                .output(),
        )
        .await
        .map_err(|_| "GitHub credential lookup timed out.")?
        .map_err(|_| "Could not open GitHub CLI.")?;
        let token = std::str::from_utf8(&result.stdout).unwrap_or("").trim();
        if !result.status.success()
            || token.is_empty()
            || token.len() > 8192
            || token.chars().any(char::is_control)
        {
            return Err("Reconnect GitHub to push this branch.".into());
        }
        Ok(token.into())
    }

    pub(super) async fn release_state(
        &self,
        branch: &str,
        queue: &str,
    ) -> Result<(Value, Value), String> {
        let source = self.connected_config().await?;
        tokio::try_join!(self.api(source, branch), self.api(source, queue))
    }

    async fn api(&self, source: Source, path: &str) -> Result<Value, String> {
        self.api_request(source, path, None).await
    }

    pub(super) async fn create_resource(
        &self,
        path: &str,
        payload: &Value,
    ) -> Result<Value, String> {
        self.api_request(self.connected_config().await?, path, Some(payload))
            .await
    }

    async fn api_request(
        &self,
        source: Source,
        path: &str,
        payload: Option<&Value>,
    ) -> Result<Value, String> {
        use tokio::io::AsyncWriteExt;
        let mut command = self.profile.command(source)?;
        command.args(["api", "--hostname", "github.com", path]);
        if payload.is_some() {
            command
                .args(["--method", "POST", "--input", "-"])
                .stdin(Stdio::piped());
        }
        let output = timeout(Duration::from_secs(18), async {
            let mut child = command
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()?;
            if let (Some(mut stdin), Some(payload)) = (child.stdin.take(), payload) {
                stdin.write_all(&serde_json::to_vec(payload)?).await?;
            }
            child.wait_with_output().await
        })
        .await
        .map_err(|_| "GitHub request timed out.")?
        .map_err(|_| "Could not complete the GitHub CLI request.")?;
        if !output.status.success() || output.stdout.len() > 5 * 1024 * 1024 {
            return Err(
                "GitHub could not return this view. Check that the signed-in account has access."
                    .into(),
            );
        }
        serde_json::from_slice(&output.stdout)
            .map_err(|_| "GitHub returned an unreadable response.".into())
    }
}

impl Drop for GitHub {
    fn drop(&mut self) {
        Self::cancel_pending(&mut self.lock_session());
    }
}

impl CliProfile {
    fn executable(&self) -> Option<PathBuf> {
        #[cfg(test)]
        if let Some(path) = &self.executable_override {
            return Some(path.clone());
        }
        env::split_paths(&env::var_os("PATH")?)
            .map(|path| path.join("gh"))
            .find(|path| path.is_file())
    }

    fn command(&self, source: Source) -> Result<Command, String> {
        let exe = self
            .executable()
            .ok_or("GitHub sign-in is unavailable in this build.")?;
        let mut command = Command::new(exe);
        command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN")
            .env_remove("GH_ENTERPRISE_TOKEN")
            .env_remove("GITHUB_ENTERPRISE_TOKEN")
            .env_remove("GH_REPO")
            .env_remove("GH_HOST")
            .env_remove("GH_DEBUG")
            .env("GH_PROMPT_DISABLED", "1")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null");
        if matches!(source, Source::Managed) {
            command.env("GH_CONFIG_DIR", &self.config);
        }
        Ok(command)
    }

    async fn authenticated(&self, source: Source) -> bool {
        let Ok(mut command) = self.command(source) else {
            return false;
        };
        timeout(
            Duration::from_secs(15),
            command
                .args(["auth", "status", "--hostname", "github.com"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status(),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .is_some_and(|status| status.success())
    }

    fn finish(
        &self,
        session: &mut Session,
        attempt: u64,
        restoring: bool,
        outcome: Result<Source, String>,
    ) {
        if session.attempt != attempt {
            return;
        }
        session.status.pending = false;
        session.status.restoring = false;
        session.login = None;
        match outcome {
            Ok(source) => {
                session.source = Some(source);
                session.status.connected = true;
                if !restoring && self.save_source(source).is_err() {
                    session.status.storage_warning = Some(
                        "Connected for now. Tiller couldn’t save the GitHub connection for restart.",
                    );
                }
            }
            Err(error) => session.status.error = Some(error),
        }
    }

    async fn connect(&self) -> Result<Source, String> {
        if self.authenticated(Source::Managed).await {
            Ok(Source::Managed)
        } else if self.authenticated(Source::External).await {
            Ok(Source::External)
        } else {
            self.login().await.map(|()| Source::Managed)
        }
    }

    fn saved_source(&self) -> io::Result<Option<Source>> {
        match fs::symlink_metadata(&self.connection) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Ok(metadata) if metadata.is_file() => (),
            Ok(_) => return Err(io::Error::other("Invalid GitHub connection file")),
            Err(error) => return Err(error),
        }
        let mut marker = String::new();
        fs::File::open(&self.connection)?
            .take(32)
            .read_to_string(&mut marker)?;
        match marker.as_str() {
            "managed\n" => Ok(Some(Source::Managed)),
            "external\n" => Ok(Some(Source::External)),
            _ => Err(io::Error::other("Invalid GitHub connection choice")),
        }
    }

    fn save_source(&self, source: Source) -> io::Result<()> {
        let parent = self
            .connection
            .parent()
            .ok_or_else(|| io::Error::other("Invalid GitHub profile"))?;
        fs::create_dir_all(parent)?;
        let temporary = parent.join(format!(".github-connection-{}", Uuid::new_v4()));
        let result = (|| {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            options.mode(0o600);
            let mut file = options.open(&temporary)?;
            file.write_all(source.marker().as_bytes())?;
            file.sync_all()?;
            fs::rename(&temporary, &self.connection)?;
            #[cfg(unix)]
            {
                fs::File::open(parent)?.sync_all()
            }
            #[cfg(windows)]
            {
                tiller_native_sessions::windows_private_dir::sync_directory(parent)
            }
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }

    async fn login(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.config)
            .map_err(|_| "Could not initialize the Tiller GitHub session.")?;
        let status = timeout(
            Duration::from_secs(180),
            self.command(Source::Managed)?
                .args([
                    "auth",
                    "login",
                    "--hostname",
                    "github.com",
                    "--web",
                    "--clipboard",
                    "--git-protocol",
                    "ssh",
                    "--skip-ssh-key",
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status(),
        )
        .await
        .ok()
        .and_then(Result::ok);
        if status.is_some_and(|status| status.success())
            && self.authenticated(Source::Managed).await
        {
            Ok(())
        } else {
            Err("GitHub browser sign-in did not finish. Try again and complete authorization in the browser.".into())
        }
    }
}

pub async fn list_oauth(client: &reqwest::Client, token: &str) -> Result<Vec<Entry>, String> {
    let url = "https://api.github.com";
    let profile = super::json(client.get(format!("{url}/user")).bearer_auth(token)).await?;
    let fetch = |kind| -> Result<_, String> {
        let path = search_path(&profile, kind)?;
        Ok(super::json(
            client.get(format!("{url}/{path}")).bearer_auth(token),
        ))
    };
    let (issues, pulls) = tokio::try_join!(fetch("is:issue")?, fetch("is:pull-request")?)?;
    let mut items: Vec<_> = rows(&issues, "items")
        .iter()
        .chain(rows(&pulls, "items"))
        .collect();
    items.sort_by(|left, right| {
        right["updated_at"]
            .as_str()
            .cmp(&left["updated_at"].as_str())
    });
    Ok(entries(items.into_iter().take(30), None))
}

pub async fn list_oauth_repository(
    client: &reqwest::Client,
    token: &str,
    repository: &Repository,
) -> Result<Vec<Entry>, String> {
    let data = super::json(
        client
            .get(format!(
                "https://api.github.com/{}",
                repository.issues_path()
            ))
            .bearer_auth(token),
    )
    .await?;
    repository_entries(&data, repository)
}

fn repository_entries(data: &Value, repository: &Repository) -> Result<Vec<Entry>, String> {
    let issues = data
        .as_array()
        .ok_or("GitHub returned an unreadable repository view.")?;
    Ok(entries(issues.iter(), Some(repository)))
}

fn search_path(profile: &Value, kind: &str) -> Result<String, String> {
    let name = profile["login"]
        .as_str()
        .filter(|name| safe_id(name))
        .ok_or("GitHub did not return an account name.")?;
    let mut url = Url::parse("https://api.github.com/search/issues").expect("static GitHub URL");
    url.query_pairs_mut()
        .append_pair("q", format!("is:open involves:{name} {kind}").trim_end())
        .append_pair("sort", "updated")
        .append_pair("order", "desc")
        .append_pair("per_page", "30");
    Ok(format!("search/issues?{}", url.query().unwrap_or_default()))
}

fn entries<'a>(
    items: impl Iterator<Item = &'a Value>,
    repository: Option<&Repository>,
) -> Vec<Entry> {
    items
        .filter_map(|item| {
            let url = item["html_url"]
                .as_str()
                .and_then(|url| super::external(url, &["github.com"]))?;
            let number = item["number"].as_u64()?;
            let pull = item["pull_request"].is_object();
            if repository
                .is_some_and(|repo| item["state"] != "open" || !repo.contains(&url, number, pull))
            {
                return None;
            }
            let segments: Vec<_> = url.path_segments()?.take(2).collect();
            let repo = segments.join("/");
            let kind = if pull { "Pull request" } else { "Issue" };
            Some(Entry {
                id: format!("{repo}#{number}"),
                title: text(&item["title"], kind),
                detail: format!("{kind} · {repo}"),
                url: Some(url.into()),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn connection_choice_survives_replacement() {
        let directory = tempfile::tempdir().unwrap();
        let runtime = directory.path().join("profile");
        #[cfg(windows)]
        let _guard = tiller_native_sessions::windows_private_dir::ensure_tree(&runtime).unwrap();
        let app = GitHub::new(&runtime);
        let profile = &app.profile;
        assert!(profile.saved_source().unwrap().is_none());
        profile.save_source(Source::Managed).unwrap();
        assert!(matches!(
            profile.saved_source().unwrap(),
            Some(Source::Managed)
        ));
        profile.save_source(Source::External).unwrap();
        assert!(matches!(
            profile.saved_source().unwrap(),
            Some(Source::External)
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn explicit_cli_connection_restores_and_disconnect_only_forgets_tiller() {
        let profile = tempfile::tempdir().unwrap();
        let executable = profile.path().join("gh-fixture");
        let ready = profile.path().join("cli-signed-in");
        std::fs::write(&ready, "yes").unwrap();
        std::fs::write(&executable, "#!/bin/sh\ncase \"$1:$2\" in\n  auth:status) test -f \"${0%/*}/cli-signed-in\" && test \"${GH_CONFIG_DIR:-}\" != \"${0%/*}/profile/github-cli\";;\n  api:--hostname) printf '[]';;\n  *) exit 1;;\nesac\n").unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let runtime = profile.path().join("profile");
        let open = || GitHub::new(&runtime).with_executable(executable.clone());
        let app = open();
        assert!(!app.status().await.connected);
        assert!(!app.status().await.pending);
        app.start().await.unwrap();
        assert!(settled(&app).await.connected);
        assert_eq!(
            fs::read_to_string(&app.profile.connection).unwrap(),
            "external\n"
        );
        assert_eq!(
            fs::metadata(&app.profile.connection)
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        drop(app);

        let app = open();
        assert!(settled(&app).await.connected);
        let repository = Repository::from_origin("https://github.com/Acme/project").unwrap();
        assert!(app.list_repository(&repository).await.unwrap().is_empty());
        app.disconnect().await;
        assert!(!app.status().await.connected);
        drop(app);
        let app = open();
        assert!(!app.status().await.pending);
        assert!(app.list_repository(&repository).await.is_err());
        assert!(ready.exists());
        app.start().await.unwrap();
        assert!(settled(&app).await.connected);
        drop(app);

        std::fs::remove_file(ready).unwrap();
        let app = open();
        let expired = settled(&app).await;
        assert!(!expired.connected);
        assert!(expired.error.unwrap().contains("sign in again"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancelled_or_disconnected_attempts_cannot_restore_a_connection() {
        let profile = tempfile::tempdir().unwrap();
        let app = GitHub::new(profile.path()).with_executable(PathBuf::from("/bin/false"));
        app.start().await.unwrap();
        let interrupted = app.lock_session().attempt;
        app.cancel().await;
        {
            let mut session = app.lock_session();
            app.profile
                .finish(&mut session, interrupted, false, Ok(Source::External));
            assert!(!session.status.connected);
        }
        app.start().await.unwrap();
        let disconnected = app.lock_session().attempt;
        app.disconnect().await;
        let mut session = app.lock_session();
        app.profile
            .finish(&mut session, disconnected, false, Ok(Source::External));
        assert!(!session.status.connected);
        assert!(!app.profile.connection.exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dropping_github_invalidates_an_unfinished_connection() {
        let directory = tempfile::tempdir().unwrap();
        let app = GitHub::new(directory.path()).with_executable(PathBuf::from("/bin/false"));
        app.start().await.unwrap();
        let interrupted = app.lock_session().attempt;
        let state = app.session.clone();
        let profile = app.profile.clone();
        drop(app);
        let mut session = state.lock().unwrap();
        profile.finish(&mut session, interrupted, false, Ok(Source::External));
        assert!(!session.status.connected);
        assert!(!profile.connection.exists());
    }

    async fn settled(github: &GitHub) -> Status {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        loop {
            let status = github.status().await;
            if !status.pending {
                return status;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "GitHub has not settled"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn repository_origin_matches_only_literal_github_remotes() {
        for remote in [
            "https://github.com/Acme/project.name.git",
            "git@github.com:Acme/project.name.git",
            "ssh://git@github.com/Acme/project.name",
        ] {
            let repo = Repository::from_origin(remote).unwrap();
            assert_eq!(repo.slug(), "Acme/project.name");
            assert_eq!(
                repo.issues_path(),
                "repos/Acme/project.name/issues?state=open&sort=updated&direction=desc&per_page=30"
            );
        }
        for remote in [
            "https://github.com.example/Acme/project",
            "https://github.com@evil.test/Acme/project",
            "https://embedded-token@github.com/Acme/project",
            "https://github.com/Acme/../project",
            "https://github.com/Acme/%2e%2e",
            "https://github.com/Acme/repo?state=all",
            "ssh://root@github.com/Acme/project",
            "git@github.com:Acme/project/extra",
            "/home/test/project",
        ] {
            assert!(
                Repository::from_origin(remote).is_none(),
                "accepted {remote}"
            );
        }
    }

    #[test]
    fn repository_feed_only_exposes_open_items_from_the_selected_repository() {
        let repo = Repository::from_origin("https://github.com/Acme/project.git").unwrap();
        let data = serde_json::json!([
            {"html_url":"https://github.com/Acme/project/issues/1","number":1,"state":"open","title":"Open issue"},
            {"html_url":"https://github.com/acme/PROJECT/pull/2","number":2,"state":"open","pull_request":{},"title":"Open pull request"},
            {"html_url":"https://github.com/acme/other/issues/3","number":3,"state":"open"},
            {"html_url":"https://github.com/acme/project/issues/4","number":4,"state":"closed"},
            {"html_url":"https://github.com/acme/project/issues/5","number":6,"state":"open"},
            {"html_url":"https://github.com/acme/project/pull/7","number":7,"state":"open"},
            {"html_url":"https://github.com/acme/project/issues/8?query=1","number":8,"state":"open"}
        ]);
        let entries = repository_entries(&data, &repo).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "Acme/project#1");
        assert_eq!(entries[1].detail, "Pull request · acme/PROJECT");
        assert!(repository_entries(&serde_json::json!({}), &repo).is_err());
    }

    #[test]
    fn github_app_search_qualifies_issues_and_pull_requests_separately() {
        let profile = serde_json::json!({"login":"octocat"});
        for kind in ["is:issue", "is:pull-request"] {
            let path = search_path(&profile, kind).unwrap();
            let url = Url::parse(&format!("https://api.github.com/{path}")).unwrap();
            assert_eq!(
                url.query_pairs().find(|(key, _)| key == "q").unwrap().1,
                format!("is:open involves:octocat {kind}")
            );
        }
    }
}

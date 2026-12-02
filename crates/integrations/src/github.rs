use crate::{Entry, oauth::Status, rows, safe_id, text};
use reqwest::Url;
use serde_json::Value;
use std::{
    env,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{process::Command, sync::Mutex, task::AbortHandle, time::timeout};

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
    managed: bool,
    login: Option<AbortHandle>,
}

#[derive(Clone)]
pub struct GitHub {
    config: PathBuf,
    session: Arc<Mutex<Session>>,
}

impl GitHub {
    pub fn new(runtime: &Path) -> Self {
        Self {
            config: runtime.join("github-cli"),
            session: Arc::default(),
        }
    }

    fn executable() -> Option<PathBuf> {
        env::split_paths(&env::var_os("PATH")?)
            .map(|path| path.join("gh"))
            .find(|path| path.is_file())
    }

    fn command(&self, managed: bool) -> Result<Command, String> {
        let exe = Self::executable().ok_or("GitHub sign-in is unavailable in this build.")?;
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
        if managed {
            command.env("GH_CONFIG_DIR", &self.config);
        }
        Ok(command)
    }

    async fn authenticated(&self, managed: bool) -> bool {
        let Ok(mut command) = self.command(managed) else {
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

    pub async fn status(&self) -> Status {
        let mut status = self.session.lock().await.status.clone();
        status.available = Self::executable().is_some();
        status
    }

    pub async fn start(&self) -> Result<Status, String> {
        if Self::executable().is_none() {
            return Err("GitHub sign-in is unavailable in this build.".into());
        }
        let mut session = self.session.lock().await;
        if session.status.pending {
            return Ok(session.status.clone());
        }
        session.status = Status {
            available: true,
            pending: true,
            ..Status::default()
        };
        let this = self.clone();
        let handle = tokio::spawn(async move {
            let outcome = if this.authenticated(true).await {
                Ok(true)
            } else if this.authenticated(false).await {
                Ok(false)
            } else {
                this.login().await.map(|()| true)
            };
            let mut session = this.session.lock().await;
            session.status.pending = false;
            session.login = None;
            match outcome {
                Ok(managed) => {
                    session.managed = managed;
                    session.status.connected = true;
                }
                Err(error) => session.status.error = Some(error),
            }
        });
        session.login = Some(handle.abort_handle());
        Ok(session.status.clone())
    }

    async fn login(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.config)
            .map_err(|_| "Could not initialize the Tiller GitHub session.")?;
        let status = timeout(
            Duration::from_secs(180),
            self.command(true)?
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
        if status.is_some_and(|status| status.success()) && self.authenticated(true).await {
            Ok(())
        } else {
            Err("GitHub browser sign-in did not finish. Try again and complete authorization in the browser.".into())
        }
    }

    pub async fn disconnect(&self) {
        let mut session = self.session.lock().await;
        if let Some(login) = session.login.take() {
            login.abort();
        }
        *session = Session::default();
    }

    async fn connected_config(&self) -> Result<bool, String> {
        let session = self.session.lock().await;
        if !session.status.connected {
            return Err("Sign in to GitHub first.".into());
        }
        Ok(session.managed)
    }

    pub async fn list(&self) -> Result<Vec<Entry>, String> {
        let managed = self.connected_config().await?;
        let profile = self.api(managed, "user").await?;
        let data = self.api(managed, &search_path(&profile, "")?).await?;
        Ok(entries(rows(&data, "items").iter(), None))
    }

    pub async fn list_repository(&self, repository: &Repository) -> Result<Vec<Entry>, String> {
        let managed = self.connected_config().await?;
        let data = self.api(managed, &repository.issues_path()).await?;
        repository_entries(&data, repository)
    }

    async fn api(&self, managed: bool, path: &str) -> Result<Value, String> {
        let output = timeout(
            Duration::from_secs(18),
            self.command(managed)?
                .args(["api", "--hostname", "github.com", path])
                .output(),
        )
        .await
        .map_err(|_| "GitHub request timed out.")?
        .map_err(|_| "Could not start GitHub CLI.")?;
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

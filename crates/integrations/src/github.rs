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

    pub async fn list(&self) -> Result<Vec<Entry>, String> {
        let session = self.session.lock().await;
        if !session.status.connected {
            return Err("Sign in to GitHub first.".into());
        }
        let managed = session.managed;
        drop(session);
        let profile = self.api(managed, "user").await?;
        let data = self.api(managed, &search_path(&profile, "")?).await?;
        Ok(entries(rows(&data, "items").iter()))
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
    Ok(entries(items.into_iter().take(30)))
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

fn entries<'a>(items: impl Iterator<Item = &'a Value>) -> Vec<Entry> {
    items
        .filter_map(|item| {
            let url = item["html_url"]
                .as_str()
                .and_then(|url| super::external(url, &["github.com"]))?;
            let number = item["number"].as_u64()?;
            let segments: Vec<_> = url.path_segments()?.take(2).collect();
            let repo = segments.join("/");
            let kind = if item["pull_request"].is_object() {
                "Pull request"
            } else {
                "Issue"
            };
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

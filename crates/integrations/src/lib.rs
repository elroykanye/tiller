mod bitbucket;
mod confluence;
mod github;
mod github_actions;
mod jira;
mod jira_board;
pub mod mobile;
pub mod npm_registry;
mod outbound;
pub mod public_page;
pub use jira::Transition as JiraTransition;
pub use outbound::{FileRequest, JiraCreate, Outbound, OutboundFile};
mod keyring;
pub mod named_keys;
mod oauth;
mod update;

use futures_util::future::try_join_all;
pub use github::Repository as GitHubRepository;
pub use oauth::Status;
use reqwest::{Client, RequestBuilder, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, path::Path, time::Duration};

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Slack,
    Jira,
    Gmail,
    GitHub,
    Calendar,
    Linear,
    Figma,
    Confluence,
    Bitbucket,
}

impl Tool {
    pub const ALL: [Self; 9] = [
        Self::GitHub,
        Self::Slack,
        Self::Jira,
        Self::Gmail,
        Self::Calendar,
        Self::Linear,
        Self::Figma,
        Self::Confluence,
        Self::Bitbucket,
    ];
}

#[derive(Serialize)]
pub struct Entry {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub url: Option<String>,
}

pub struct Integrations {
    client: Client,
    oauth: oauth::OAuth,
    github: github::GitHub,
}

impl Integrations {
    pub fn new(runtime: &Path) -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .user_agent("Tiller")
            .timeout(Duration::from_secs(18))
            .redirect(Policy::none())
            .build()?;
        Ok(Self {
            oauth: oauth::OAuth::new(client.clone(), runtime),
            client,
            github: github::GitHub::new(runtime),
        })
    }

    pub async fn status(&self, tool: Tool) -> Status {
        if tool == Tool::GitHub && !oauth::OAuth::available(tool) {
            self.github.status().await
        } else {
            self.oauth.status(tool).await
        }
    }

    pub async fn statuses(&self) -> HashMap<Tool, Status> {
        futures_util::future::join_all(
            Tool::ALL.map(|tool| async move { (tool, self.status(tool).await) }),
        )
        .await
        .into_iter()
        .collect()
    }

    pub async fn start(&self, tool: Tool) -> Result<Status, String> {
        if tool == Tool::GitHub && !oauth::OAuth::available(tool) {
            self.github.start().await
        } else {
            self.oauth.start(tool).await
        }
    }

    pub async fn disconnect(&self, tool: Tool) {
        if tool == Tool::GitHub && !oauth::OAuth::available(tool) {
            self.github.disconnect().await;
        } else {
            self.oauth.disconnect(tool).await;
        }
    }

    pub async fn cancel(&self, tool: Tool) {
        if tool == Tool::GitHub && !oauth::OAuth::available(tool) {
            self.github.cancel().await;
        } else {
            self.oauth.cancel(tool).await;
        }
    }

    async fn gmail_summaries(
        &self,
        base: &str,
        token: &str,
        data: &Value,
    ) -> Result<Vec<Entry>, String> {
        let ids = rows(data, "messages")
            .iter()
            .filter_map(|item| item["id"].as_str())
            .filter(|id| safe_id(id))
            .take(15);
        try_join_all(ids.map(|id| async move {
            let detail = json(
                self.client
                    .get(format!("{base}/{id}"))
                    .bearer_auth(token)
                    .query(&[("format", "full"), ("fields", "snippet,payload(headers)")]),
            )
            .await?;
            Ok(gmail_entry(id, &detail))
        }))
        .await
    }
    pub async fn search_messages(&self, tool: Tool, query: &str) -> Result<Vec<Entry>, String> {
        if query.trim().is_empty() || query.len() > 512 || query.chars().any(char::is_control) {
            return Err("Enter a search of up to 512 bytes.".into());
        }
        let token = self.oauth.access(tool).await?;
        match tool {
            Tool::Slack => {
                let data = json(
                    self.client
                        .get("https://slack.com/api/search.messages")
                        .bearer_auth(token.as_str())
                        .query(&[("query", query), ("count", "30")]),
                )
                .await?;
                if data["ok"] != true {
                    return Err("Slack declined search. Check the search:read permission.".into());
                }
                Ok(rows(&data["messages"], "matches")
                    .iter()
                    .filter_map(|item| {
                        let channel = item["channel"]["id"].as_str().filter(|s| safe_id(s))?;
                        let ts = item["ts"].as_str().filter(|s| slack_time(s))?;
                        Some(Entry {
                            id: format!("{channel}|{ts}"),
                            title: text(&item["channel"]["name"], channel),
                            detail: text(&item["text"], "Attachment or event"),
                            url: Some(format!(
                                "https://app.slack.com/archives/{channel}/p{}",
                                ts.replace('.', "")
                            )),
                        })
                    })
                    .collect())
            }
            Tool::Gmail => {
                let base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
                let data = json(
                    self.client
                        .get(base)
                        .bearer_auth(token.as_str())
                        .query(&[("q", query), ("maxResults", "15")]),
                )
                .await?;
                self.gmail_summaries(base, token.as_str(), &data).await
            }
            _ => Err("Choose Slack or Gmail to search messages.".into()),
        }
    }
    pub async fn jira_team_source(&self, query: &str) -> Result<Vec<Entry>, String> {
        if query.trim().is_empty() || query.len() > 4000 {
            return Err("Invalid team JQL".into());
        }
        let token = self.oauth.access(Tool::Jira).await?;
        self.jira_query(&token, query, true).await
    }
    async fn jira_query(
        &self,
        token: &str,
        query: &str,
        require_complete: bool,
    ) -> Result<Vec<Entry>, String> {
        let sites = json(
            self.client
                .get("https://api.atlassian.com/oauth/token/accessible-resources")
                .bearer_auth(token),
        )
        .await?;

        let mut entries = Vec::new();
        for site in sites
            .as_array()
            .ok_or("Invalid Jira site list")?
            .iter()
            .take(if require_complete { usize::MAX } else { 5 })
        {
            let Some(id) = site["id"].as_str().filter(|id| safe_id(id)) else {
                continue;
            };
            let Some(url) = site["url"].as_str().and_then(jira_site) else {
                continue;
            };
            if !site["scopes"].as_array().is_some_and(|scopes| {
                scopes
                    .iter()
                    .any(|scope| scope.as_str() == Some("read:jira-work"))
            }) {
                continue;
            }
            let mut cursor: Option<String> = None;
            let mut seen = std::collections::HashSet::new();
            loop {
                let mut request = self
                    .client
                    .get(format!(
                        "https://api.atlassian.com/ex/jira/{id}/rest/api/3/search/jql"
                    ))
                    .bearer_auth(token)
                    .query(&[
                        ("jql", query),
                        ("fields", "summary,status,priority"),
                        ("maxResults", "30"),
                    ]);
                if let Some(next) = &cursor {
                    request = request.query(&[("nextPageToken", next)]);
                }
                let page = json(request).await?;
                if !page["issues"].is_array() {
                    return Err("Invalid Jira issue list".into());
                }
                entries.extend(jira_entries(&page, &url));
                if !require_complete {
                    break;
                }
                if entries.len() > 1000 {
                    return Err("Team plans support 1,000 tasks. Narrow this Jira query.".into());
                }
                let Some(next) = page["nextPageToken"].as_str().filter(|s| !s.is_empty()) else {
                    if page["isLast"] == false {
                        return Err("Jira did not supply the next page token".into());
                    }
                    break;
                };
                if !seen.insert(next.to_owned()) {
                    return Err("Jira returned a repeated page token".into());
                }
                cursor = Some(next.into());
            }
        }
        Ok(entries)
    }
    pub async fn slack_thread(&self, channel: &str, ts: &str) -> Result<Vec<Entry>, String> {
        if !safe_id(channel) || !slack_time(ts) {
            return Err("Choose a Slack thread.".into());
        }
        let token = self.oauth.access(Tool::Slack).await?;
        let data = json(
            self.client
                .get("https://slack.com/api/conversations.replies")
                .bearer_auth(token.as_str())
                .query(&[("channel", channel), ("ts", ts), ("limit", "15")]),
        )
        .await?;
        if data["ok"] != true {
            return Err("Slack declined access to this thread.".into());
        }
        Ok(slack_entries(&data, Some(channel)))
    }
    pub async fn list(&self, tool: Tool, channel: Option<&str>) -> Result<Vec<Entry>, String> {
        if tool == Tool::GitHub && !oauth::OAuth::available(tool) {
            return self.github.list().await;
        }
        let token = self.oauth.access(tool).await?;
        let token = token.as_str();
        match tool {
            Tool::Slack => {
                let (method, params) = if let Some(channel) = channel {
                    if !safe_id(channel) {
                        return Err("Choose a valid Slack channel.".into());
                    }
                    (
                        "conversations.history",
                        vec![("channel", channel), ("limit", "15")],
                    )
                } else {
                    (
                        "conversations.list",
                        vec![
                            ("types", "public_channel,private_channel"),
                            ("exclude_archived", "true"),
                            ("limit", "100"),
                        ],
                    )
                };
                let url = format!("https://slack.com/api/{method}");
                let data = json(self.client.get(url).bearer_auth(token).query(&params)).await?;
                if data["ok"] != true {
                    return Err(
                        "Slack declined access. Check your channel membership or sign in again."
                            .into(),
                    );
                }
                Ok(slack_entries(&data, channel))
            }
            Tool::Jira => {
                self.jira_query(
                    token,
                    "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
                    false,
                )
                .await
            }
            Tool::Gmail => {
                let base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
                let data = json(
                    self.client
                        .get(base)
                        .bearer_auth(token)
                        .query(&[("labelIds", "INBOX"), ("maxResults", "15")]),
                )
                .await?;
                self.gmail_summaries(base, token, &data).await
            }
            Tool::Calendar => {
                let now = time::OffsetDateTime::now_utc()
                    .format(&time::format_description::well_known::Rfc3339)
                    .map_err(|_| "Could not determine the current time.")?;
                let data = json(
                    self.client
                        .get("https://www.googleapis.com/calendar/v3/calendars/primary/events")
                        .bearer_auth(token)
                        .query(&[
                            ("timeMin", now.as_str()),
                            ("maxResults", "25"),
                            ("singleEvents", "true"),
                            ("orderBy", "startTime"),
                        ]),
                )
                .await?;
                Ok(rows(&data, "items")
                    .iter()
                    .filter_map(calendar_entry)
                    .collect())
            }
            Tool::Bitbucket => self.bitbucket_list(token, channel).await,
            Tool::Confluence => self.confluence_pages(token).await,
            Tool::Figma => {
                let Some(reference) = channel else {
                    return Ok(vec![]);
                };
                let url = Url::parse(reference).ok().filter(|u| {
                    u.scheme() == "https"
                        && u.host_str()
                            .is_some_and(|h| matches!(h, "figma.com" | "www.figma.com"))
                });
                let key = url
                    .as_ref()
                    .and_then(|u| {
                        let mut parts = u.path_segments()?;
                        matches!(parts.next()?, "design" | "file" | "board" | "slides")
                            .then(|| parts.next())
                            .flatten()
                    })
                    .unwrap_or(reference);
                if key.is_empty()
                    || key.len() > 120
                    || !key.bytes().all(|b| b.is_ascii_alphanumeric())
                {
                    return Err("Enter a Figma file link or file key.".into());
                }
                let data = json(
                    self.client
                        .get(format!("https://api.figma.com/v1/files/{key}"))
                        .query(&[("depth", "1")])
                        .bearer_auth(token),
                )
                .await?;
                let version = data["version"].as_str().unwrap_or("unknown");
                let modified = data["lastModified"].as_str().unwrap_or("unknown");
                Ok(data
                    .pointer("/document/children")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|node| {
                        let id = node["id"].as_str()?;
                        let mut url =
                            Url::parse(&format!("https://www.figma.com/design/{key}")).ok()?;
                        url.query_pairs_mut().append_pair("node-id", id);
                        Some(Entry {
                            id: format!("{key}/{id}"),
                            title: node["name"].as_str()?.into(),
                            detail: format!(
                                "{} · {} · version {version} · updated {modified}",
                                data["name"].as_str().unwrap_or("Figma"),
                                node["type"].as_str().unwrap_or("Page")
                            ),
                            url: Some(url.into()),
                        })
                    })
                    .collect())
            }
            Tool::Linear => {
                let data = json(self.client.post("https://api.linear.app/graphql").bearer_auth(token)
                    .json(&serde_json::json!({"query":"query { viewer { assignedIssues(first: 25, filter: { state: { type: { nin: [\"completed\", \"canceled\"] } } }) { nodes { id identifier title url state { name } } } } }"}))).await?;
                if data["errors"].is_array() {
                    return Err("Linear could not read your assigned issues.".into());
                }
                Ok(rows(&data["data"]["viewer"]["assignedIssues"], "nodes")
                    .iter()
                    .filter_map(linear_entry)
                    .collect())
            }
            Tool::GitHub => github::list_oauth(&self.client, token).await,
        }
    }

    pub async fn github_push_credential(&self) -> Result<String, String> {
        if oauth::OAuth::available(Tool::GitHub) {
            self.oauth.access(Tool::GitHub).await
        } else {
            self.github.push_credential().await
        }
    }

    pub async fn github_release_state(
        &self,
        repository: &GitHubRepository,
        target: &str,
    ) -> Result<(String, u64), String> {
        if target.is_empty()
            || target.len() > 240
            || target
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || !target
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
        {
            return Err("Enter a target branch name.".into());
        }
        let slug = repository.slug();
        let branch = format!("repos/{slug}/branches/{}", target.replace('/', "%2F"));
        let queue = format!("repos/{slug}/actions/runs?status=queued&per_page=1");
        let (branch, queue) = if oauth::OAuth::available(Tool::GitHub) {
            let token = self.oauth.access(Tool::GitHub).await?;
            let get = |path: &str| {
                json(
                    self.client
                        .get(format!("https://api.github.com/{path}"))
                        .bearer_auth(token.as_str()),
                )
            };
            tokio::try_join!(get(&branch), get(&queue))?
        } else {
            self.github.release_state(&branch, &queue).await?
        };
        let head = branch
            .pointer("/commit/sha")
            .and_then(Value::as_str)
            .filter(|sha| sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("GitHub did not return a target commit.")?;
        let queued = queue["total_count"]
            .as_u64()
            .ok_or("GitHub did not return a workflow queue count.")?;
        Ok((head.into(), queued))
    }

    pub async fn open_draft_pull(
        &self,
        repository: &GitHubRepository,
        branch: &str,
        base: &str,
        title: &str,
        body: &str,
        expected: &str,
    ) -> Result<String, String> {
        let token = if oauth::OAuth::available(Tool::GitHub) {
            Some(self.oauth.access(Tool::GitHub).await?)
        } else {
            None
        };
        let slug = repository.slug();
        let branch_path = format!("repos/{slug}/branches/{}", branch.replace('/', "%2F"));
        let remote = match &token {
            Some(token) => {
                json(
                    self.client
                        .get(format!("https://api.github.com/{branch_path}"))
                        .bearer_auth(token),
                )
                .await?
            }
            None => self.github.read_resource(&branch_path).await?,
        };
        if remote.pointer("/commit/sha").and_then(Value::as_str) != Some(expected) {
            return Err(
                "Push the reviewed commit to the source branch before opening its pull request."
                    .into(),
            );
        }
        let payload =
            serde_json::json!({"title":title,"body":body,"head":branch,"base":base,"draft":true});
        let path = format!("repos/{slug}/pulls");
        let response = match token {
            Some(token) => {
                json(
                    self.client
                        .post(format!("https://api.github.com/{path}"))
                        .bearer_auth(token)
                        .json(&payload),
                )
                .await?
            }
            None => self.github.create_resource(&path, &payload).await?,
        };
        let number = response["number"]
            .as_u64()
            .ok_or("GitHub did not return a pull request number. Refresh the repository view.")?;
        if response.pointer("/head/sha").and_then(Value::as_str) != Some(expected) {
            return Err(format!(
                "Pull request #{number} opened while the source branch was changing. Refresh its verdict before review."
            ));
        }
        Ok(format!("https://github.com/{slug}/pull/{number}"))
    }

    pub async fn dev_package_version(
        &self,
        repo: &GitHubRepository,
        expected: &str,
    ) -> Result<Option<(String, String)>, String> {
        use base64::{Engine as _, engine::general_purpose::STANDARD};
        let token = if oauth::OAuth::available(Tool::GitHub) {
            Some(self.oauth.access(Tool::GitHub).await?)
        } else {
            None
        };
        let get = |suffix: String| {
            let token = token.as_deref();
            let path = format!("repos/{}/{suffix}", repo.slug());
            async move {
                if let Some(token) = token {
                    json(
                        self.client
                            .get(format!("https://api.github.com/{path}"))
                            .bearer_auth(token),
                    )
                    .await
                } else {
                    self.github.read_resource(&path).await
                }
            }
        };
        let head = get("commits/dev".into()).await?;
        let sha = head["sha"]
            .as_str()
            .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("The dev branch has no commit identifier.")?;
        let data = get(format!("contents/package.json?ref={sha}")).await?;
        let text = data["content"]
            .as_str()
            .filter(|v| v.len() <= 256000)
            .ok_or("No readable package.json on dev.")?;
        let manifest: Value = serde_json::from_slice(
            &STANDARD
                .decode(text.replace('\n', ""))
                .map_err(|_| "Invalid file encoding.")?,
        )
        .map_err(|_| "Invalid package.json.")?;
        if manifest["version"] != expected {
            return Ok(None);
        }
        let time = head
            .pointer("/commit/committer/date")
            .and_then(Value::as_str)
            .ok_or("GitHub did not return a commit timestamp.")?;
        Ok(Some((
            format!("package.json version {expected} present on dev at {sha}"),
            time.into(),
        )))
    }

    /// Only expose the event and its source time. Review bodies and job logs stay out of wakes.
    pub async fn pull_checks(&self, repo: &GitHubRepository, number: u64) -> Result<Value, String> {
        if number == 0 {
            return Err("Choose a pull request number.".into());
        }
        let token = if oauth::OAuth::available(Tool::GitHub) {
            Some(self.oauth.access(Tool::GitHub).await?)
        } else {
            None
        };
        let read = |path: String| {
            let token = token.as_deref();
            async move {
                if let Some(token) = token {
                    json(
                        self.client
                            .get(format!("https://api.github.com/{path}"))
                            .bearer_auth(token),
                    )
                    .await
                } else {
                    self.github.read_resource(&path).await
                }
            }
        };
        let base = format!("repos/{}", repo.slug());
        let pull = read(format!("{base}/pulls/{number}")).await?;
        let head = pull["head"]["sha"]
            .as_str()
            .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("Pull request head unavailable.")?;
        let first = read(format!("{base}/commits/{head}/check-runs?per_page=100")).await?;
        let total = first["total_count"]
            .as_u64()
            .ok_or("Missing check count from GitHub.")?;
        let mut by_id = std::collections::BTreeMap::new();
        let mut batch = first;
        for page in 1..=10 {
            for check in batch["check_runs"]
                .as_array()
                .ok_or("Invalid check history from GitHub.")?
            {
                let id = check["id"].as_u64().ok_or("Missing GitHub check ID.")?;
                by_id.insert(id,serde_json::json!({"name":text(&check["name"],"Check"),
                    "state":check["conclusion"].as_str().or(check["status"].as_str()).unwrap_or("unknown")}));
            }
            if by_id.len() as u64 >= total || page == 10 || rows(&batch, "check_runs").len() < 100 {
                break;
            }
            batch = read(format!(
                "{base}/commits/{head}/check-runs?per_page=100&page={}",
                page + 1
            ))
            .await?;
            if batch["total_count"].as_u64() != Some(total) {
                return Err(
                    "GitHub checks changed during pagination. Refresh the pull request.".into(),
                );
            }
        }
        let checks = by_id.into_values().collect::<Vec<_>>();
        let mut reviews = Vec::new();
        let mut reviews_truncated = false;
        for page in 1..=10 {
            let response = read(format!(
                "{base}/pulls/{number}/reviews?per_page=100&page={page}"
            ))
            .await?;
            let batch = response
                .as_array()
                .ok_or("Invalid review history from GitHub.")?;
            reviews.extend(batch.iter().filter(|r| r["submitted_at"].is_string()).map(|r|
                serde_json::json!({"id":r["id"],"reviewer":r["user"]["login"],"state":r["state"],"commit":r["commit_id"],"submitted":r["submitted_at"]})
            ));
            if batch.len() < 100 {
                break;
            }
            reviews_truncated = page == 10;
        }
        reviews.reverse();
        let reviewers = rows(&pull, "requested_reviewers")
            .iter()
            .filter_map(|u| u["login"].as_str())
            .chain(
                rows(&pull, "requested_teams")
                    .iter()
                    .filter_map(|t| t["slug"].as_str()),
            )
            .collect::<Vec<_>>();
        Ok(
            serde_json::json!({"head":head,"head_branch":pull["head"]["ref"],"head_repo":pull["head"]["repo"]["full_name"],"base_branch":pull["base"]["ref"],"base_head":pull["base"]["sha"],"base_repo":pull["base"]["repo"]["full_name"],"checks":checks,"total":total,"reviewers":reviewers,"reviews":reviews,"reviews_truncated":reviews_truncated,"draft":pull["draft"],"state":pull["state"],"updated":pull["updated_at"]}),
        )
    }
    /// GitHub verifies the expected head again inside the merge operation.
    pub async fn merge_pull(
        &self,
        repo: &GitHubRepository,
        number: u64,
        head: &str,
    ) -> Result<Value, String> {
        if number == 0 || head.len() != 40 || !head.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Choose a pull request and its full reviewed commit.".into());
        }
        let credential = self.github_push_credential().await?;
        let url = format!(
            "https://api.github.com/repos/{}/pulls/{number}/merge",
            repo.slug()
        );
        let response = json(
            self.client
                .put(url)
                .bearer_auth(credential)
                .json(&serde_json::json!({"sha":head})),
        )
        .await?;
        let sha = response["sha"]
            .as_str()
            .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()));
        if response["merged"] != true || sha.is_none() {
            return Err(
                "GitHub did not confirm a merge. Refresh the pull request before retrying.".into(),
            );
        }
        Ok(serde_json::json!({"number":number,"merged":true,"head":head,"mergeCommit":sha}))
    }

    pub async fn github_watch(
        &self,
        repo: &GitHubRepository,
        number: u64,
        review: bool,
        since: &str,
    ) -> Result<Option<(String, String)>, String> {
        if number == 0 {
            return Err("Choose a positive PR or workflow run number.".into());
        }
        let base = format!("repos/{}", repo.slug());
        let path = if review {
            format!("{base}/issues/{number}/timeline?per_page=100&since={since}")
        } else {
            format!("{base}/actions/runs/{number}")
        };
        let token = if oauth::OAuth::available(Tool::GitHub) {
            Some(self.oauth.access(Tool::GitHub).await?)
        } else {
            None
        };
        let read = |path: String| {
            let token = token.as_deref();
            async move {
                if let Some(token) = token {
                    json(
                        self.client
                            .get(format!("https://api.github.com/{path}"))
                            .bearer_auth(token),
                    )
                    .await
                } else {
                    self.github.read_resource(&path).await
                }
            }
        };
        if review {
            for page in 1..=100 {
                let data = read(format!("{path}&page={page}")).await?;
                let rows = data
                    .as_array()
                    .ok_or("GitHub returned an invalid timeline.")?;
                for review in rows.iter().filter(|r| r["event"] == "reviewed") {
                    let time = review["submitted_at"]
                        .as_str()
                        .or_else(|| review["created_at"].as_str());
                    if let Some(time) = time.filter(|t| *t >= since) {
                        return Ok(Some(("Pull request reviewed".into(), time.into())));
                    }
                }
                if rows.len() < 100 {
                    return Ok(None);
                }
            }
            return Err("The timeline exceeded 10,000 events in this watch interval.".into());
        }
        let data = read(path).await?;
        if data["status"] != "completed" {
            return Ok(None);
        }
        Ok(Some((
            format!(
                "Workflow run completed ({})",
                data["conclusion"].as_str().unwrap_or("unknown")
            ),
            data["updated_at"]
                .as_str()
                .ok_or("Workflow completion time unavailable.")?
                .into(),
        )))
    }

    pub async fn search_papers(&self, query: &str) -> Result<Vec<Value>, String> {
        let data = json(self.client.get("https://api.crossref.org/works").query(&[
            ("query.bibliographic", query),
            ("rows", "12"),
            ("select", "DOI,title,author,published,publisher"),
        ]))
        .await?;
        let works = data
            .pointer("/message/items")
            .and_then(Value::as_array)
            .ok_or("Crossref returned an invalid work list.")?;
        Ok(works.iter().filter_map(|w|{
            let doi=w["DOI"].as_str()?.to_lowercase();
            if !doi.starts_with("10.") || doi.len()>256 || doi.chars().any(|c|c.is_whitespace()||c.is_control()){return None}
            let title=w.pointer("/title/0")?.as_str()?.chars().take(500).collect::<String>();
            let authors=w["author"].as_array().into_iter().flatten().take(12).filter_map(|a|a["family"].as_str()).collect::<Vec<_>>().join(", ");
            let year=w.pointer("/published/date-parts/0/0").and_then(Value::as_i64);
            Some(serde_json::json!({"doi":doi,"title":title,"authors":authors,"year":year,"publisher":w["publisher"]}))
        }).collect())
    }

    pub async fn github_repository(
        &self,
        repository: &GitHubRepository,
    ) -> Result<Vec<Entry>, String> {
        if !oauth::OAuth::available(Tool::GitHub) {
            return self.github.list_repository(repository).await;
        }
        let token = self.oauth.access(Tool::GitHub).await?;
        github::list_oauth_repository(&self.client, token.as_str(), repository).await
    }
}

async fn json(request: RequestBuilder) -> Result<Value, String> {
    let mut response = request
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| "The service could not be reached.")?;
    match response.status().as_u16() {
        200 | 201 => (),
        401 | 403 => return Err("The credential expired or lacks permission for this view.".into()),
        422 => return Err("The service rejected the request. Check the submitted values.".into()),
        429 => return Err("The service is rate limiting requests. Try again shortly.".into()),
        _ => return Err("The service could not return this view.".into()),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The service response was interrupted.")?
    {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("The service response was too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| "The service returned an unreadable response.".into())
}

fn external(input: &str, hosts: &[&str]) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    if url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.host_str().is_some_and(|host| hosts.contains(&host))
    {
        Some(url)
    } else {
        None
    }
}

fn calendar_entry(item: &Value) -> Option<Entry> {
    let id = item["id"].as_str().filter(|id| safe_id(id))?;
    let start = item["start"]["dateTime"]
        .as_str()
        .or_else(|| item["start"]["date"].as_str())
        .unwrap_or("Time unavailable");
    Some(Entry {
        id: id.into(),
        title: text(&item["summary"], "(Untitled event)"),
        detail: start.into(),
        url: item["htmlLink"]
            .as_str()
            .and_then(|url| external(url, &["www.google.com", "calendar.google.com"]))
            .map(Into::into),
    })
}

fn linear_entry(item: &Value) -> Option<Entry> {
    let id = item["identifier"].as_str().filter(|id| safe_id(id))?;
    Some(Entry {
        id: id.into(),
        title: text(&item["title"], id),
        detail: text(&item["state"]["name"], ""),
        url: item["url"]
            .as_str()
            .and_then(|url| external(url, &["linear.app"]))
            .map(Into::into),
    })
}

fn jira_site(input: &str) -> Option<String> {
    let url = Url::parse(input).ok()?;
    let host = url.host_str()?;
    let tenant = host.strip_suffix(".atlassian.net")?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || tenant.is_empty()
        || !tenant
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return None;
    }
    Some(format!("https://{host}"))
}

fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn rows<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn text(value: &Value, fallback: &str) -> String {
    value
        .as_str()
        .unwrap_or(fallback)
        .chars()
        .take(3000)
        .collect()
}

fn slack_time(value: &str) -> bool {
    value.split_once('.').is_some_and(|(s, us)| {
        !s.is_empty()
            && s.len() <= 12
            && us.len() == 6
            && s.bytes().chain(us.bytes()).all(|b| b.is_ascii_digit())
    })
}

fn slack_entries(data: &Value, channel: Option<&str>) -> Vec<Entry> {
    if let Some(channel) = channel {
        return rows(data, "messages")
            .iter()
            .map(|item| Entry {
                id: text(&item["ts"], ""),
                title: text(&item["user"], "Slack message"),
                detail: text(&item["text"], "Attachment or event"),
                url: Some(format!("https://app.slack.com/archives/{channel}")),
            })
            .collect();
    }
    rows(data, "channels")
        .iter()
        .filter_map(|item| {
            let id = item["id"].as_str().filter(|value| safe_id(value))?;
            Some(Entry {
                id: id.into(),
                title: format!("#{}", text(&item["name"], id)),
                detail: text(&item["purpose"]["value"], ""),
                url: Some(format!("https://app.slack.com/archives/{id}")),
            })
        })
        .collect()
}

fn jira_entries(data: &Value, site: &str) -> Vec<Entry> {
    rows(data, "issues")
        .iter()
        .filter_map(|item| {
            let id = item["key"].as_str().filter(|value| safe_id(value))?;
            Some(Entry {
                id: id.into(),
                title: text(&item["fields"]["summary"], id),
                detail: format!(
                    "{} · {}",
                    text(&item["fields"]["status"]["name"], "Unknown status"),
                    text(&item["fields"]["priority"]["name"], "Unprioritized")
                ),
                url: Some(format!("{site}/browse/{id}")),
            })
        })
        .collect()
}

fn gmail_entry(id: &str, item: &Value) -> Entry {
    let header = |name: &str, fallback: &str| {
        rows(&item["payload"], "headers")
            .iter()
            .find(|header| {
                header["name"]
                    .as_str()
                    .is_some_and(|key| key.eq_ignore_ascii_case(name))
            })
            .map(|header| text(&header["value"], fallback))
            .unwrap_or_else(|| fallback.into())
    };
    Entry {
        id: id.into(),
        title: header("subject", "(No subject)"),
        detail: format!(
            "{}\n{}",
            header("from", "Unknown sender"),
            text(&item["snippet"], "")
        ),
        url: Some(format!("https://mail.google.com/mail/u/0/#inbox/{id}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_can_only_go_to_the_expected_jira_tenant() {
        assert_eq!(
            jira_site("https://team.atlassian.net/").as_deref(),
            Some("https://team.atlassian.net")
        );
        for input in [
            "http://team.atlassian.net",
            "https://evil.com",
            "https://team.atlassian.net.evil.com",
            "https://evil.com@team.atlassian.net",
            "https://team.atlassian.net:8443",
            "https://team.atlassian.net/browse",
        ] {
            assert!(jira_site(input).is_none(), "{input}");
        }
    }

    #[test]
    fn service_records_keep_plain_text_and_use_fixed_link_hosts() {
        let data = serde_json::json!({"channels":[{"id":"C123","name":"builds"},{"id":"../../x","name":"invalid"}]});
        let list = slack_entries(&data, None);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "#builds");
        let mail = gmail_entry(
            "abcdef",
            &serde_json::json!({"payload":{"headers":[{"name":"Subject","value":"Status"}]},"snippet":"A message"}),
        );
        assert_eq!(mail.title, "Status");
        assert!(mail.detail.contains("A message"));
    }
}

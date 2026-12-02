mod github;
mod keyring;
mod oauth;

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
}

impl Tool {
    pub const ALL: [Self; 6] = [
        Self::GitHub,
        Self::Slack,
        Self::Jira,
        Self::Gmail,
        Self::Calendar,
        Self::Linear,
    ];
}

#[derive(Serialize)]
pub struct Entry {
    id: String,
    title: String,
    detail: String,
    url: Option<String>,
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
            self.github.disconnect().await;
        } else {
            self.oauth.cancel(tool).await;
        }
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
                let sites = json(
                    self.client
                        .get("https://api.atlassian.com/oauth/token/accessible-resources")
                        .bearer_auth(token),
                )
                .await?;
                let mut entries = Vec::new();
                for site in sites.as_array().into_iter().flatten().take(5) {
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
                    let data = json(self.client.get(format!("https://api.atlassian.com/ex/jira/{id}/rest/api/3/search/jql"))
                        .bearer_auth(token).query(&[
                            ("jql","assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC"),
                            ("fields","summary,status,priority"),("maxResults","30"),
                        ])).await?;
                    entries.extend(jira_entries(&data, &url));
                }
                Ok(entries)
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
                let ids = rows(&data, "messages")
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
        200 => (),
        401 | 403 => return Err("The credential expired or lacks permission for this view.".into()),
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

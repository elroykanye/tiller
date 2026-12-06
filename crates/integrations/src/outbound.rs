use super::{Integrations, Tool, json, safe_id};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileRequest {
    pub path: String,
    #[serde(default)]
    pub inline: bool,
}
pub struct OutboundFile {
    pub name: String,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
    pub inline: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JiraCreate {
    pub project_key: String,
    pub issue_type_id: String,
    #[serde(default, skip_serializing_if = "serde_json::Map::is_empty")]
    pub fields: serde_json::Map<String, Value>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Outbound {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jira: Option<JiraCreate>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<FileRequest>,
    pub action: String,
    pub target: String,
    pub text: String,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub thread: String,
}
impl Outbound {
    pub fn validate(&self) -> Result<(), String> {
        if self.text.trim().is_empty()
            || self.text.len() > 10000
            || self.target.trim().is_empty()
            || self.target.len() > 1024
            || self.target.chars().any(char::is_control)
            || self.subject.len() > 400
            || self.subject.chars().any(char::is_control)
        {
            return Err("Enter a valid destination, subject and message.".into());
        }
        if self.files.len() > 6
            || self.files.iter().any(|f| {
                f.path.is_empty() || f.path.len() > 512 || f.path.chars().any(char::is_control)
            })
            || (!self.files.is_empty()
                && !matches!(
                    self.action.as_str(),
                    "gmail_send" | "gmail_draft" | "jira_attach"
                ))
            || (self.action == "jira_attach"
                && (self.files.is_empty() || self.files.iter().any(|f| f.inline)))
        {
            return Err("Choose up to six project files for Gmail or Jira. Only a Gmail image may be inline.".into());
        }
        if let Some(issue) = &self.jira {
            if self.action != "jira_create"
                || !safe_id(&issue.project_key)
                || issue.issue_type_id.is_empty()
                || issue.issue_type_id.len() > 32
                || !issue.issue_type_id.bytes().all(|b| b.is_ascii_digit())
                || issue.fields.keys().any(|k| {
                    !safe_id(k)
                        || matches!(
                            k.as_str(),
                            "project" | "issuetype" | "summary" | "description"
                        )
                })
                || serde_json::to_vec(&issue.fields)
                    .map_err(|e| e.to_string())?
                    .len()
                    > 32000
            {
                return Err("Invalid Jira project, issue type or additional fields.".into());
            }
        }
        match self.action.as_str() {
            "jira_create"
                if self.jira.is_some()
                    && super::jira_site(&self.target).is_some()
                    && !self.subject.trim().is_empty()
                    && self.subject.chars().count() <= 255
                    && self.thread.is_empty() =>
            {
                ()
            }
            "slack_post" | "slack_react"
                if safe_id(&self.target)
                    && self.thread.len() < 32
                    && self.thread.bytes().all(|b| b.is_ascii_digit() || b == b'.') =>
            {
                if self.action == "slack_react" && (self.thread.is_empty() || !safe_id(&self.text))
                {
                    return Err("Choose a message timestamp and reaction name.".into());
                }
            }
            "gmail_send" | "gmail_draft"
                if self
                    .target
                    .split_once('@')
                    .is_some_and(|(a, b)| !a.is_empty() && b.contains('.') && !b.contains('@'))
                    && self
                        .target
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-_+@".contains(&b))
                    && !self.subject.trim().is_empty() =>
            {
                ()
            }
            "bitbucket_pipeline"
                if !self.subject.is_empty()
                    && self.text.len() <= 150
                    && !self.text.chars().any(char::is_control) =>
            {
                ()
            }
            "confluence_create" | "confluence_update"
                if self.target.starts_with("https://") && !self.subject.trim().is_empty() =>
            {
                ()
            }
            "jira_comment" | "jira_attach" if self.target.starts_with("https://") => (),
            _ => return Err("Unsupported action or invalid destination.".into()),
        }
        Ok(())
    }
}
impl Integrations {
    /// Capture only the provider identity and destination fields that an approval depends on.
    pub async fn outbound_state(&self, m: &Outbound) -> Result<Value, String> {
        m.validate()?;
        match m.action.as_str() {
            "jira_create" => {
                let issue = m.jira.as_ref().ok_or("Missing Jira issue settings")?;
                let (api, token) = self.jira_write_site(&m.target).await?;
                let get = |path: String| {
                    json(self.client.get(format!("{api}/{path}")).bearer_auth(&token))
                };
                let (project, kind, actor) = tokio::try_join!(
                    get(format!("project/{}", issue.project_key)),
                    get(format!("issuetype/{}", issue.issue_type_id)),
                    get("myself".into())
                )?;
                let project_id = project["id"]
                    .as_str()
                    .filter(|id| safe_id(id))
                    .ok_or("Jira project identity unavailable")?;
                let account = actor["accountId"]
                    .as_str()
                    .ok_or("Jira account identity unavailable")?;
                if project["key"] != issue.project_key || kind["id"] != issue.issue_type_id {
                    return Err("Jira project or issue type changed.".into());
                }
                Ok(
                    json!({"site":super::jira_site(&m.target),"account":account,"projectId":project_id,"projectKey":project["key"],
                    "projectName":project["name"],"issueTypeId":kind["id"],"issueTypeName":kind["name"]}),
                )
            }
            "bitbucket_pipeline" => self.bitbucket_before(m).await,
            "confluence_create" | "confluence_update" => self.confluence_before(m).await,
            "gmail_send" | "gmail_draft" => {
                let token = self.oauth.access(Tool::Gmail).await?;
                let account = json(
                    self.client
                        .get("https://gmail.googleapis.com/gmail/v1/users/me/profile")
                        .bearer_auth(token),
                )
                .await?;
                let from = account["emailAddress"]
                    .as_str()
                    .ok_or("Gmail account identity unavailable.")?;
                Ok(json!({"account":from,"recipient":m.target}))
            }
            "slack_post" | "slack_react" => {
                let token = self.oauth.access(Tool::Slack).await?;
                let identity = json(
                    self.client
                        .post("https://slack.com/api/auth.test")
                        .bearer_auth(&token),
                )
                .await?;
                let team = identity["team_id"]
                    .as_str()
                    .ok_or("Slack workspace identity unavailable.")?;
                let actor = identity["user_id"]
                    .as_str()
                    .ok_or("Slack user identity unavailable.")?;
                let channel = json(
                    self.client
                        .get("https://slack.com/api/conversations.info")
                        .query(&[("channel", &m.target)])
                        .bearer_auth(token),
                )
                .await?;
                let channel = &channel["channel"];
                if channel["id"] != m.target || channel["is_archived"] == true {
                    return Err("The Slack conversation is unavailable or archived.".into());
                }
                Ok(
                    json!({"team":team,"actor":actor,"channel":m.target,"name":channel["name"],"private":channel["is_private"],"public_channel":channel["is_channel"]==true && channel["is_private"]==false && channel["is_shared"]==false}),
                )
            }
            _ => {
                let (url, token) = self.jira_issue(&m.target).await?;
                let issue = json(
                    self.client
                        .get(url)
                        .query(&[("fields", "updated,status")])
                        .bearer_auth(token),
                )
                .await?;
                let updated = issue
                    .pointer("/fields/updated")
                    .and_then(Value::as_str)
                    .ok_or("Jira issue revision unavailable.")?;
                Ok(
                    json!({"issue":issue["id"],"key":issue["key"],"updated":updated,"status":issue.pointer("/fields/status/name")}),
                )
            }
        }
    }
    pub async fn deliver_outbound(
        &self,
        m: &Outbound,
        nonce: &str,
        files: &[OutboundFile],
        before: &Value,
    ) -> Result<Value, String> {
        m.validate()?;
        match m.action.as_str() {
            "jira_create" => {
                let issue = m.jira.as_ref().ok_or("Missing Jira issue settings")?;
                if before["projectKey"] != issue.project_key
                    || before["issueTypeId"] != issue.issue_type_id
                    || before["site"].as_str() != super::jira_site(&m.target).as_deref()
                {
                    return Err(
                        "Review the exact Jira project and issue type before creating a ticket."
                            .into(),
                    );
                }
                let (api, token) = self.jira_write_site(&m.target).await?;
                let project = before["projectId"]
                    .as_str()
                    .ok_or("Missing approved project ID")?;
                let mut fields = issue.fields.clone();
                fields.insert("project".into(), json!({"id":project}));
                fields.insert("issuetype".into(), json!({"id":issue.issue_type_id}));
                fields.insert("summary".into(), json!(m.subject));
                let paragraphs = m
                    .text
                    .lines()
                    .map(|line| {
                        if line.is_empty() {
                            json!({"type":"paragraph","content":[]})
                        } else {
                            json!({"type":"paragraph","content":[{"type":"text","text":line}]})
                        }
                    })
                    .collect::<Vec<_>>();
                fields.insert(
                    "description".into(),
                    json!({"type":"doc","version":1,"content":paragraphs}),
                );
                let receipt = json(
                    self.client
                        .post(format!("{api}/issue"))
                        .bearer_auth(token)
                        .json(&json!({"fields":fields})),
                )
                .await?;
                let key = receipt["key"]
                    .as_str()
                    .filter(|key| safe_id(key))
                    .ok_or("Jira did not return an issue key; reconcile before retrying.")?;
                let id = receipt["id"]
                    .as_str()
                    .ok_or("Jira did not return an issue ID; reconcile before retrying.")?;
                Ok(
                    json!({"id":id,"key":key,"url":format!("{}/browse/{key}",before["site"].as_str().unwrap())}),
                )
            }
            "bitbucket_pipeline" => self.bitbucket_dispatch(m, before).await,
            "confluence_create" | "confluence_update" => self.publish_confluence(m, before).await,
            "slack_post" | "slack_react" => {
                let token = self.oauth.access(Tool::Slack).await?;
                let (method, payload) = if m.action == "slack_post" {
                    let mut p = json!({"channel":m.target,"text":m.text,"client_msg_id":nonce,"unfurl_links":false,"unfurl_media":false});
                    if !m.thread.is_empty() {
                        p["thread_ts"] = json!(m.thread)
                    }
                    ("chat.postMessage", p)
                } else {
                    (
                        "reactions.add",
                        json!({"channel":m.target,"name":m.text,"timestamp":m.thread}),
                    )
                };
                let response = json(
                    self.client
                        .post(format!("https://slack.com/api/{method}"))
                        .bearer_auth(token)
                        .json(&payload),
                )
                .await?;
                if response["ok"] != true {
                    return Err(format!(
                        "Slack declined the action ({})",
                        response["error"].as_str().unwrap_or("unknown")
                    ));
                }
                Ok(json!({"channel":m.target,"timestamp":response["ts"]}))
            }
            "gmail_send" | "gmail_draft" => {
                let token = self.oauth.access(Tool::Gmail).await?;
                let subject = STANDARD.encode(m.subject.as_bytes());
                let raw = URL_SAFE_NO_PAD.encode(gmail_message(m, nonce, &subject, files));
                let (endpoint, payload) = if m.action == "gmail_send" {
                    ("messages/send", json!({"raw":raw}))
                } else {
                    ("drafts", json!({"message":{"raw":raw}}))
                };
                let r = json(
                    self.client
                        .post(format!(
                            "https://gmail.googleapis.com/gmail/v1/users/me/{endpoint}"
                        ))
                        .bearer_auth(token)
                        .json(&payload),
                )
                .await?;
                Ok(json!({"id":r["id"],"thread":r["threadId"]}))
            }
            "jira_attach" => {
                let (url, token) = self.jira_issue(&m.target).await?;
                let boundary = format!("tiller-{nonce}");
                let mut body = Vec::new();
                for file in files {
                    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",file.name,file.mime).as_bytes());
                    body.extend_from_slice(&file.bytes);
                    body.extend_from_slice(b"\r\n");
                }
                body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
                let result = json(
                    self.client
                        .post(format!("{url}/attachments"))
                        .bearer_auth(token)
                        .header("X-Atlassian-Token", "no-check")
                        .header(
                            "Content-Type",
                            format!("multipart/form-data; boundary={boundary}"),
                        )
                        .body(body),
                )
                .await?;
                let ids = result
                    .as_array()
                    .ok_or("Jira did not return attachment receipts.")?
                    .iter()
                    .filter_map(|a| a["id"].as_str())
                    .collect::<Vec<_>>();
                if ids.len() != files.len() {
                    return Err("Jira returned an incomplete attachment receipt.".into());
                }
                Ok(json!({"issue":m.target,"attachment_ids":ids}))
            }
            _ => {
                let (url, token) = self.jira_issue(&m.target).await?;
                let r=json(self.client.post(format!("{url}/comment")).bearer_auth(token).json(&json!({"body":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":m.text}]}]}}))).await?;
                Ok(json!({"issue":m.target,"comment":r["id"]}))
            }
        }
    }
}

fn encoded_lines(bytes: &[u8]) -> String {
    STANDARD
        .encode(bytes)
        .as_bytes()
        .chunks(76)
        .map(|line| std::str::from_utf8(line).expect("base64 is ASCII"))
        .collect::<Vec<_>>()
        .join("\r\n")
}
fn gmail_message(m: &Outbound, nonce: &str, subject: &str, files: &[OutboundFile]) -> String {
    let mut mail = format!(
        "To: {}\r\nSubject: =?UTF-8?B?{subject}?=\r\nMessage-ID: <{nonce}@tiller.local>\r\nMIME-Version: 1.0\r\n",
        m.target
    );
    if files.is_empty() {
        mail.push_str(&format!("Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",encoded_lines(m.text.as_bytes())));
        return mail;
    }
    let boundary = format!("tiller-{nonce}");
    let nested = format!("related-{nonce}");
    mail.push_str(&format!(
        "Content-Type: multipart/mixed; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\n"
    ));
    let inline = files.iter().any(|f| f.inline);
    let mut text = m.text.clone();
    if inline {
        mail.push_str(&format!(
            "Content-Type: multipart/related; boundary=\"{nested}\"\r\n\r\n--{nested}\r\n"
        ));
        text = text
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\n', "<br>");
        for (i, _) in files.iter().enumerate().filter(|(_, f)| f.inline) {
            text.push_str(&format!("<br><img src=\"cid:{i}.{nonce}@tiller.local\">"));
        }
    }
    let mime = if inline { "text/html" } else { "text/plain" };
    mail.push_str(&format!(
        "Content-Type: {mime}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
        encoded_lines(text.as_bytes())
    ));
    for in_body in [true, false] {
        let part = if in_body { &nested } else { &boundary };
        for (i, f) in files
            .iter()
            .enumerate()
            .filter(|(_, f)| f.inline == in_body)
        {
            let disposition = if in_body { "inline" } else { "attachment" };
            mail.push_str(&format!("--{part}\r\nContent-Type: {}\r\nContent-Disposition: {disposition}; filename=\"{}\"\r\n",f.mime,f.name));
            if in_body {
                mail.push_str(&format!("Content-ID: <{i}.{nonce}@tiller.local>\r\n"));
            }
            mail.push_str(&format!(
                "Content-Transfer-Encoding: base64\r\n\r\n{}\r\n",
                encoded_lines(&f.bytes)
            ));
        }
        if !in_body || inline {
            mail.push_str(&format!("--{part}--\r\n"));
        }
    }
    mail
}

#[cfg(test)]
mod jira_create_tests {
    use super::*;

    #[test]
    fn issue_fields_cannot_override_the_reviewed_destination_or_summary() {
        let draft = json!({"action":"jira_create","target":"https://fixture.atlassian.net","subject":"Review the sample",
            "text":"Fixture details","jira":{"projectKey":"TEST","issueTypeId":"10001","fields":{"labels":["desktop"]}}});
        let valid = |data: Value| {
            serde_json::from_value::<Outbound>(data)
                .unwrap()
                .validate()
                .is_ok()
        };
        assert!(valid(draft.clone()));
        for protected in ["project", "issuetype", "summary", "description"] {
            let mut changed = draft.clone();
            changed["jira"]["fields"][protected] = json!("different");
            assert!(!valid(changed));
        }
        for site in [
            "https://example.org",
            "https://user@fixture.atlassian.net",
            "https://fixture.atlassian.net/browse/A-1",
        ] {
            let mut changed = draft.clone();
            changed["target"] = json!(site);
            assert!(!valid(changed));
        }
        let mut missing = draft.clone();
        missing.as_object_mut().unwrap().remove("jira");
        assert!(!valid(missing));
        let mut invalid_type = draft;
        invalid_type["jira"]["issueTypeId"] = json!("1/../another");
        assert!(!valid(invalid_type));
    }
}

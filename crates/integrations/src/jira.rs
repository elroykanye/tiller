use super::{Integrations, Tool, jira_site, json, safe_id};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Transition {
    pub id: String,
    pub name: String,
    pub status_id: String,
    pub status: String,
}

fn issue_site(ticket: &str) -> Result<(String, String), String> {
    let invalid = "Select a Jira Cloud issue from Connections.";
    let (site, key) = ticket.split_once("/browse/").ok_or(invalid)?;
    let site = jira_site(site).ok_or(invalid)?;
    let (prefix, number) = key.rsplit_once('-').ok_or(invalid)?;
    if !safe_id(prefix)
        || number.is_empty()
        || number.len() > 20
        || !number.bytes().all(|b| b.is_ascii_digit())
        || format!("{site}/browse/{key}") != ticket
    {
        return Err(invalid.into());
    }
    Ok((site, key.into()))
}

fn options(data: &Value) -> Result<Vec<Transition>, String> {
    let rows = data["transitions"]
        .as_array()
        .ok_or("Jira returned an unreadable transition list.")?;
    Ok(rows
        .iter()
        .filter(|row| row["isAvailable"].as_bool() != Some(false))
        .filter_map(|row| {
            Some(Transition {
                id: row["id"].as_str().filter(|id| safe_id(id))?.into(),
                name: row["name"].as_str()?.into(),
                status_id: row["to"]["id"].as_str().filter(|id| safe_id(id))?.into(),
                status: row["to"]["name"].as_str()?.into(),
            })
        })
        .collect())
}

impl Integrations {
    pub(super) async fn jira_issue(&self, ticket: &str) -> Result<(String, String), String> {
        let (site, key) = issue_site(ticket)?;
        let (api, token) = self.jira_write_site(&site).await?;
        Ok((format!("{api}/issue/{key}"), token))
    }

    pub(super) async fn jira_write_site(&self, site: &str) -> Result<(String, String), String> {
        let site = jira_site(site).ok_or("Choose a Jira Cloud site.")?;
        let token = self.oauth.access(Tool::Jira).await?;
        let resources = json(
            self.client
                .get("https://api.atlassian.com/oauth/token/accessible-resources")
                .bearer_auth(&token),
        )
        .await?;
        let resource = resources
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| item["url"].as_str().and_then(jira_site).as_ref() == Some(&site))
            .ok_or("This Jira site is outside the connected account.")?;
        if !resource["scopes"].as_array().is_some_and(|scopes| {
            scopes
                .iter()
                .any(|scope| scope.as_str() == Some("write:jira-work"))
        }) {
            return Err("Reconnect Jira with write access.".into());
        }
        let id = resource["id"]
            .as_str()
            .filter(|id| safe_id(id))
            .ok_or("Invalid Jira site identifier.")?;
        Ok((
            format!("https://api.atlassian.com/ex/jira/{id}/rest/api/3"),
            token,
        ))
    }

    pub async fn jira_create_options(
        &self,
        site: &str,
        project: &str,
        issue_type: Option<&str>,
        start: u32,
    ) -> Result<Value, String> {
        if !safe_id(project)
            || issue_type.is_some_and(|id| {
                id.is_empty() || id.len() > 32 || !id.bytes().all(|b| b.is_ascii_digit())
            })
        {
            return Err("Choose a Jira project key and a valid issue type.".into());
        }
        let (api, token) = self.jira_write_site(site).await?;
        let mut url = format!("{api}/issue/createmeta/{project}/issuetypes");
        if let Some(id) = issue_type {
            url.push('/');
            url.push_str(id);
        }
        let data = json(
            self.client
                .get(url)
                .query(&[("startAt", start), ("maxResults", 50)])
                .bearer_auth(token),
        )
        .await?;
        let key = if issue_type.is_some() {
            "fields"
        } else {
            "issueTypes"
        };
        let rows = data[key]
            .as_array()
            .ok_or("Jira returned unreadable create metadata.")?;
        let offset = data["startAt"]
            .as_u64()
            .ok_or("Missing Jira page offset.")?;
        if offset != u64::from(start) {
            return Err("Jira returned a different metadata page.".into());
        }
        let end = offset + rows.len() as u64;
        let total = data["total"]
            .as_u64()
            .ok_or("Missing Jira metadata count.")?;
        if rows.is_empty() && end < total {
            return Err("Jira returned an incomplete metadata page.".into());
        }
        let mut result = json!({"site":jira_site(site),"projectKey":project,"issueTypeId":issue_type,"startAt":start,"total":total,"nextStartAt":(end<total).then_some(end)});
        result[key]=json!(rows.iter().map(|r|if issue_type.is_some(){json!({"fieldId":r["fieldId"],"name":r["name"],"required":r["required"],"hasDefaultValue":r["hasDefaultValue"],"schema":r["schema"],"allowedValues":r["allowedValues"]})}else{json!({"id":r["id"],"name":r["name"],"subtask":r["subtask"]})}).collect::<Vec<_>>());
        Ok(result)
    }

    pub async fn jira_workflow(&self, ticket: &str) -> Result<Vec<Transition>, String> {
        let (issue, token) = self.jira_issue(ticket).await?;
        available(&self.client, &issue, &token).await
    }

    pub async fn transition_jira(&self, ticket: &str, choice: &Transition) -> Result<(), String> {
        let (issue, token) = self.jira_issue(ticket).await?;
        apply(&self.client, &issue, &token, choice).await
    }
}

async fn available(client: &Client, issue: &str, token: &str) -> Result<Vec<Transition>, String> {
    options(
        &json(
            client
                .get(format!("{issue}/transitions"))
                .bearer_auth(token),
        )
        .await?,
    )
}

async fn apply(
    client: &Client,
    issue: &str,
    token: &str,
    choice: &Transition,
) -> Result<(), String> {
    if !available(client, issue, token).await?.contains(choice) {
        return Err("Jira’s available transitions changed. Reload the workflow.".into());
    }
    let reply = client
        .post(format!("{issue}/transitions"))
        .bearer_auth(token)
        .json(&json!({"transition":{"id":choice.id}}))
        .send()
        .await
        .map_err(
            |_| "The transition response was interrupted. Refresh the issue before retrying.",
        )?;
    if reply.status() != 204 {
        return Err(format!(
            "Jira rejected this transition (HTTP {}). Check the issue’s required fields and permissions.",
            reply.status().as_u16()
        ));
    }
    let updated = json(
        client
            .get(Url::parse(issue).map_err(|_| "Invalid issue URL.")?)
            .bearer_auth(token)
            .query(&[("fields", "status")]),
    )
    .await
    .map_err(|_| "Jira accepted the transition. Refresh the issue to verify its status.")?;
    if updated.pointer("/fields/status/id").and_then(Value::as_str) != Some(&choice.status_id) {
        return Err(
            "Jira accepted the transition but reported a different status. Refresh the issue."
                .into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::StatusCode, routing::get};
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[test]
    fn issue_identity_includes_tenant_and_key() {
        let ticket = "https://team.atlassian.net/browse/PROJ-12";
        assert_eq!(
            issue_site(ticket).unwrap(),
            ("https://team.atlassian.net".into(), "PROJ-12".into())
        );
        for invalid in [
            "https://team.atlassian.net.attacker.example/browse/PROJ-12",
            "https://team.atlassian.net/browse/PROJ-12?next=x",
            "https://team.atlassian.net/browse/../PROJ-12",
        ] {
            assert!(issue_site(invalid).is_err());
        }
    }

    #[tokio::test]
    async fn transition_requires_current_choice_and_reads_back_status() {
        let posts = Arc::new(AtomicUsize::new(0));
        let count = posts.clone();
        let service=Router::new().route("/issue/transitions",get(||async{Json(json!({"transitions":[{"id":"8","name":"Submit review","to":{"id":"19","name":"In review"}}]}))})
            .post(move |Json(payload):Json<Value>|async move {
                assert_eq!(payload,json!({"transition":{"id":"8"}}));
                count.fetch_add(1,Ordering::SeqCst);
                StatusCode::NO_CONTENT
            })).route("/issue",get(||async{Json(json!({"fields":{"status":{"id":"19"}}}))}));
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let issue = format!("http://{}/issue", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });
        let client = Client::new();
        let mut choice = available(&client, &issue, "fixture")
            .await
            .unwrap()
            .remove(0);
        choice.status_id = "other".into();
        assert!(apply(&client, &issue, "fixture", &choice).await.is_err());
        assert_eq!(posts.load(Ordering::SeqCst), 0);
        choice.status_id = "19".into();
        apply(&client, &issue, "fixture", &choice).await.unwrap();
        assert_eq!(posts.load(Ordering::SeqCst), 1);
        server.abort();
    }
}

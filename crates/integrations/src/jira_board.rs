use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    query_hash: String,
    site: String,
    token: Option<String>,
}

fn query_hash(query: &str) -> String {
    format!("{:x}", Sha256::digest(query.as_bytes()))
}
fn encode(cursor: &Cursor) -> Result<String, String> {
    Ok(URL_SAFE_NO_PAD.encode(serde_json::to_vec(cursor).map_err(|_| "Invalid Jira cursor")?))
}
fn decode(value: &str, query: &str) -> Result<Cursor, String> {
    if value.len() > 8192 {
        return Err("Invalid Jira cursor".into());
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| "Invalid Jira cursor")?;
    let cursor: Cursor = serde_json::from_slice(&bytes).map_err(|_| "Invalid Jira cursor")?;
    if cursor.query_hash != query_hash(query)
        || !safe_id(&cursor.site)
        || cursor.token.as_ref().is_some_and(|token| {
            token.is_empty() || token.len() > 4096 || token.chars().any(char::is_control)
        })
    {
        return Err("Jira cursor does not match this query".into());
    }
    Ok(cursor)
}

fn parse_issues(page: &Value, site: &str) -> Result<Vec<Value>, String> {
    let issues = page["issues"].as_array().ok_or("Invalid Jira issue list")?;
    Ok(issues.iter().filter_map(|item| {
        let key=item["key"].as_str().filter(|id|safe_id(id))?;
        let fields=&item["fields"];
        let clean=|value:&Value| value.as_str().filter(|s|!s.chars().any(char::is_control)).map(|s|s.chars().take(3000).collect::<String>());
        Some(serde_json::json!({"key":key,"title":clean(&fields["summary"]),"status":clean(&fields["status"]["name"]),"statusCategory":clean(&fields["status"]["statusCategory"]["key"]),"priority":clean(&fields["priority"]["name"]),"assignee":clean(&fields["assignee"]["displayName"]),"url":format!("{site}/browse/{key}")}))
    }).collect())
}

impl Integrations {
    /// One page from the connected Jira sites, with an opaque query-bound cursor.
    pub async fn jira_board(&self, query: &str, next: Option<&str>) -> Result<Value, String> {
        if query.trim().is_empty() || query.len() > 4000 || query.chars().any(char::is_control) {
            return Err("Enter a Jira query of up to 4,000 characters.".into());
        }
        let cursor = next.map(|value| decode(value, query)).transpose()?;
        let token = self.oauth.access(Tool::Jira).await?;
        let data = json(
            self.client
                .get("https://api.atlassian.com/oauth/token/accessible-resources")
                .bearer_auth(&token),
        )
        .await?;
        let sites: Vec<_> = data
            .as_array()
            .ok_or("Invalid Jira site list")?
            .iter()
            .filter_map(|site| {
                let id = site["id"].as_str().filter(|id| safe_id(id))?;
                let url = site["url"].as_str().and_then(jira_site)?;
                if !site["scopes"].as_array().is_some_and(|scopes| {
                    scopes
                        .iter()
                        .any(|scope| scope.as_str() == Some("read:jira-work"))
                }) {
                    return None;
                }
                Some((id.to_owned(), url))
            })
            .collect();
        if sites.is_empty() {
            return Err("No Jira site grants read:jira-work to this connection.".into());
        }
        let index = match &cursor {
            Some(cursor) => sites
                .iter()
                .position(|(id, _)| *id == cursor.site)
                .ok_or("The Jira site for this cursor is no longer connected.")?,
            None => 0,
        };
        let (id, site) = &sites[index];
        let mut request = self
            .client
            .get(format!(
                "https://api.atlassian.com/ex/jira/{id}/rest/api/3/search/jql"
            ))
            .bearer_auth(&token)
            .query(&[
                ("jql", query),
                ("fields", "summary,status,priority,assignee"),
                ("maxResults", "50"),
            ]);
        if let Some(next) = cursor.as_ref().and_then(|c| c.token.as_ref()) {
            request = request.query(&[("nextPageToken", next)]);
        }
        let page = json(request).await?;
        let issues = parse_issues(&page, site)?;
        let page_token = page["nextPageToken"]
            .as_str()
            .filter(|value| !value.is_empty());
        if page["isLast"] == false && page_token.is_none() {
            return Err("Jira did not supply the next page token.".into());
        }
        let next = if let Some(page_token) = page_token {
            Some(encode(&Cursor {
                query_hash: query_hash(query),
                site: id.clone(),
                token: Some(page_token.into()),
            })?)
        } else if let Some((next_site, _)) = sites.get(index + 1) {
            Some(encode(&Cursor {
                query_hash: query_hash(query),
                site: next_site.clone(),
                token: None,
            })?)
        } else {
            None
        };
        Ok(serde_json::json!({"issues":issues,"next":next}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn board_preserves_real_jira_fields_and_nulls() {
        let page = serde_json::json!({"issues":[{"key":"EX-42","fields":{"summary":"Fix it","status":{"name":"In progress","statusCategory":{"key":"indeterminate"}},"priority":{"name":"High"},"assignee":{"displayName":"Lee"}}},{"key":"EX-43","fields":{}}]});
        let issues = parse_issues(&page, "https://example.atlassian.net").unwrap();
        assert_eq!(
            issues[0],
            serde_json::json!({"key":"EX-42","title":"Fix it","status":"In progress","statusCategory":"indeterminate","priority":"High","assignee":"Lee","url":"https://example.atlassian.net/browse/EX-42"})
        );
        assert!(issues[1]["priority"].is_null());
        assert!(issues[1]["statusCategory"].is_null());
        assert!(parse_issues(&serde_json::json!({}), "https://example.atlassian.net").is_err());
    }
    #[test]
    fn cursor_is_bound_to_query_and_site() {
        let cursor = Cursor {
            query_hash: query_hash("project=EX"),
            site: "site-1".into(),
            token: Some("next-page".into()),
        };
        let encoded = encode(&cursor).unwrap();
        assert_eq!(
            decode(&encoded, "project=EX").unwrap().token.as_deref(),
            Some("next-page")
        );
        assert!(decode(&encoded, "project=OTHER").is_err());
        assert!(decode("not-valid", "project=EX").is_err());
    }
}

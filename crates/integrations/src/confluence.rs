use super::*;
use serde_json::json;

impl Integrations {
    async fn confluence_sites(&self, token: &str) -> Result<Vec<(String, String)>, String> {
        let sites = json(
            self.client
                .get("https://api.atlassian.com/oauth/token/accessible-resources")
                .bearer_auth(token),
        )
        .await?;
        Ok(sites
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| {
                let host = jira_site(v["url"].as_str()?)?;
                let id = v["id"].as_str().filter(|v| safe_id(v))?;
                v["scopes"]
                    .as_array()?
                    .iter()
                    .any(|s| s == "read:page:confluence")
                    .then(|| {
                        (
                            host,
                            format!("https://api.atlassian.com/ex/confluence/{id}/wiki/api/v2"),
                        )
                    })
            })
            .collect())
    }
    pub(super) async fn confluence_pages(&self, token: &str) -> Result<Vec<Entry>, String> {
        let mut rows = vec![];
        for (site, base) in self.confluence_sites(token).await?.into_iter().take(5) {
            let data = json(
                self.client
                    .get(format!("{base}/pages"))
                    .bearer_auth(token)
                    .query(&[("limit", "30"), ("status", "current")]),
            )
            .await?;
            rows.extend(
                data["results"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|p| {
                        let id = p["id"].as_str()?;
                        let title = p["title"].as_str()?.to_owned();
                        let link = format!("{site}/wiki/pages/{id}");
                        Some(Entry {
                            id: link.clone(),
                            title,
                            detail: format!(
                                "Page {id} · space {} · version {}",
                                p["spaceId"], p["version"]["number"]
                            ),
                            url: Some(link),
                        })
                    }),
            );
        }
        Ok(rows)
    }
    async fn confluence_target(&self, m: &Outbound) -> Result<(String, String, String), String> {
        let (host, resource) = m
            .target
            .split_once("/wiki/")
            .ok_or("Choose a Confluence page link or numeric space link.")?;
        let site = jira_site(host).ok_or("Choose a Confluence Cloud site.")?;
        let label = if m.action == "confluence_create" {
            "spaces"
        } else {
            "pages"
        };
        let mut parts = resource.split('/');
        let id = parts
            .find(|p| *p == label)
            .and_then(|_| parts.next())
            .filter(|p| !p.is_empty() && p.len() <= 32 && p.bytes().all(|b| b.is_ascii_digit()))
            .ok_or("Use a numeric Confluence page or space ID.")?
            .to_owned();
        let token = self.oauth.access(Tool::Confluence).await?;
        let (_, base) = self
            .confluence_sites(&token)
            .await?
            .into_iter()
            .find(|(url, _)| url == &site)
            .ok_or("This Confluence site is outside the connected account.")?;
        Ok((base, token, id))
    }
    pub(super) async fn confluence_before(&self, m: &Outbound) -> Result<Value, String> {
        let (base, token, id) = self.confluence_target(m).await?;
        let resource = if m.action == "confluence_create" {
            "spaces"
        } else {
            "pages"
        };
        let row = json(
            self.client
                .get(format!("{base}/{resource}/{id}"))
                .bearer_auth(token),
        )
        .await?;
        if row["id"] != id {
            return Err("The selected Confluence resource changed.".into());
        }
        Ok(
            json!({"target":m.target,"id":id,"title":row["title"],"space":row["name"],"version":row["version"]["number"]}),
        )
    }
    pub(super) async fn publish_confluence(
        &self,
        m: &Outbound,
        before: &Value,
    ) -> Result<Value, String> {
        let (base, token, id) = self.confluence_target(m).await?;
        let escaped = m
            .text
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\n', "</p><p>");
        let mut body = json!({"status":"current","title":m.subject,"body":{"representation":"storage","value":format!("<p>{escaped}</p>")}});
        let request = if m.action == "confluence_create" {
            body["spaceId"] = json!(id);
            self.client.post(format!("{base}/pages"))
        } else {
            let version = before["version"]
                .as_u64()
                .and_then(|v| v.checked_add(1))
                .ok_or("A versioned approval is required.")?;
            body["version"] = json!({"number":version});
            body["id"] = json!(id);
            self.client.put(format!("{base}/pages/{id}"))
        };
        let saved = json(request.bearer_auth(&token).json(&body)).await?;
        let page = saved["id"]
            .as_str()
            .filter(|s| safe_id(s))
            .ok_or("Confluence did not return a page ID.")?;
        let confirmed = json(
            self.client
                .get(format!("{base}/pages/{page}"))
                .bearer_auth(token),
        )
        .await?;
        if confirmed["title"] != m.subject
            || confirmed["version"]["number"] != saved["version"]["number"]
        {
            return Err("Published page changed before readback.".into());
        }
        Ok(
            json!({"page":page,"version":confirmed["version"]["number"],"title":confirmed["title"],"read_back":true}),
        )
    }
}

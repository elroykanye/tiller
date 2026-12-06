use super::*;
use serde_json::json;

fn repo_slug(s: &str) -> Result<&str, String> {
    let slug = s
        .strip_prefix("https://bitbucket.org/")
        .unwrap_or(s)
        .trim_end_matches('/');
    if slug.split('/').count() != 2
        || !slug.split('/').all(|v| {
            !v.is_empty()
                && v != "."
                && v != ".."
                && v.len() <= 100
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        })
    {
        return Err("Enter a Bitbucket workspace/repository.".into());
    }
    Ok(slug)
}
fn uuid(value: &str) -> Result<String, String> {
    uuid::Uuid::parse_str(value.trim_matches(['{', '}']))
        .map(|v| format!("{{{v}}}"))
        .map_err(|_| "Invalid pipeline or step ID.".into())
}
impl Integrations {
    pub(super) async fn bitbucket_list(
        &self,
        token: &str,
        selection: Option<&str>,
    ) -> Result<Vec<Entry>, String> {
        let Some(selection) = selection else {
            return Ok(vec![]);
        };
        let mut parts = selection.split('|');
        let slug = repo_slug(parts.next().unwrap_or(""))?;
        let view = parts.next().unwrap_or("prs");
        let base = format!("https://api.bitbucket.org/2.0/repositories/{slug}");
        let endpoint = match view {
            "prs" => format!("{base}/pullrequests?state=OPEN&pagelen=25"),
            "pipelines" => format!("{base}/pipelines/?sort=-created_on&pagelen=25"),
            "steps" => format!(
                "{base}/pipelines/{}/steps/?pagelen=50",
                uuid(parts.next().unwrap_or(""))?
            ),
            "log" => {
                let pipeline = uuid(parts.next().unwrap_or(""))?;
                let step = uuid(parts.next().unwrap_or(""))?;
                let mut response = self
                    .client
                    .get(format!("{base}/pipelines/{pipeline}/steps/{step}/log"))
                    .header("Range", "bytes=0-16383")
                    .bearer_auth(token)
                    .send()
                    .await
                    .map_err(|_| "Bitbucket log request failed.")?;
                if !response.status().is_success() {
                    return Err("Bitbucket could not supply this step log.".into());
                }
                let mut bytes = vec![];
                while bytes.len() < 16384 {
                    let Some(chunk) = response
                        .chunk()
                        .await
                        .map_err(|_| "Step log interrupted.")?
                    else {
                        break;
                    };
                    let n = chunk.len().min(16384 - bytes.len());
                    bytes.extend_from_slice(&chunk[..n]);
                }
                let text = String::from_utf8_lossy(&bytes);
                return Ok(vec![Entry {
                    id: step,
                    title: "Pipeline step output (first 16 KiB)".into(),
                    detail: if tiller_channel::private(&text) {
                        "[redacted]".into()
                    } else {
                        text.into_owned()
                    },
                    url: None,
                }]);
            }
            _ => return Err("Choose pull requests, pipelines, steps or a step log.".into()),
        };
        let data = json(self.client.get(endpoint).bearer_auth(token)).await?;
        Ok(data["values"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| {
                let id = row["uuid"]
                    .as_str()
                    .map(String::from)
                    .or_else(|| row["id"].as_u64().map(|n| n.to_string()))?;
                let title = row["title"]
                    .as_str()
                    .or(row["name"].as_str())
                    .map(String::from)
                    .unwrap_or_else(|| format!("Pipeline {}", row["build_number"]));
                let state = row["state"]
                    .as_str()
                    .or(row.pointer("/state/result/name").and_then(Value::as_str))
                    .or(row.pointer("/state/name").and_then(Value::as_str))
                    .unwrap_or("unknown");
                let link = row
                    .pointer("/links/html/href")
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with("https://bitbucket.org/"))
                    .map(String::from);
                Some(Entry {
                    id,
                    title,
                    detail: format!(
                        "{state} · {}",
                        row["updated_on"]
                            .as_str()
                            .or(row["completed_on"].as_str())
                            .or(row["created_on"].as_str())
                            .unwrap_or("")
                    ),
                    url: link,
                })
            })
            .collect())
    }
    pub(super) async fn bitbucket_before(&self, m: &Outbound) -> Result<Value, String> {
        let slug = repo_slug(&m.target)?;
        let branch = &m.subject;
        if branch.is_empty() || branch.len() > 200 || branch.chars().any(char::is_control) {
            return Err("Enter the source branch.".into());
        }
        let mut url = Url::parse(&format!(
            "https://api.bitbucket.org/2.0/repositories/{slug}/refs/branches/"
        ))
        .unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(branch);
        let token = self.oauth.access(Tool::Bitbucket).await?;
        let data = json(self.client.get(url).bearer_auth(token)).await?;
        let hash = data
            .pointer("/target/hash")
            .and_then(Value::as_str)
            .filter(|v| v.len() == 40 && v.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or("Branch revision unavailable.")?;
        Ok(json!({"repository":slug,"branch":branch,"head":hash,"custom_pipeline":m.text}))
    }
    pub(super) async fn bitbucket_dispatch(
        &self,
        m: &Outbound,
        before: &Value,
    ) -> Result<Value, String> {
        let slug = repo_slug(&m.target)?;
        let hash = before["head"].as_str().ok_or("Missing approved commit.")?;
        let token = self.oauth.access(Tool::Bitbucket).await?;
        let payload = json!({"target":{"type":"pipeline_commit_target","commit":{"type":"commit","hash":hash},"selector":{"type":"custom","pattern":m.text}}});
        let data = json(
            self.client
                .post(format!(
                    "https://api.bitbucket.org/2.0/repositories/{slug}/pipelines/"
                ))
                .bearer_auth(token)
                .json(&payload),
        )
        .await?;
        let id = data["uuid"]
            .as_str()
            .ok_or("Bitbucket did not return a pipeline UUID.")?;
        Ok(json!({"pipeline":id,"head":hash,"build":data["build_number"]}))
    }
}

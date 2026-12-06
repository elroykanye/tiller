use super::*;
fn positive(input: &str) -> Result<u64, String> {
    input
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| "Choose a valid GitHub Actions ID.".into())
}
fn entries(data: &Value, collection: &str) -> Result<Vec<Entry>, String> {
    let rows = data[collection]
        .as_array()
        .ok_or("GitHub returned an unexpected workflow response.")?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            let id = r["id"].as_u64()?;
            let detail = [
                r["head_branch"].as_str(),
                r["status"].as_str(),
                r["conclusion"].as_str(),
                r["updated_at"].as_str().or(r["completed_at"].as_str()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · ");
            Some(Entry {
                id: id.to_string(),
                title: text(&r["name"], "Workflow"),
                detail,
                url: r["html_url"]
                    .as_str()
                    .and_then(|url| external(url, &["github.com"]))
                    .map(|u| u.to_string()),
            })
        })
        .collect())
}
impl Integrations {
    pub async fn github_actions(
        &self,
        repository: &GitHubRepository,
        view: &str,
    ) -> Result<Vec<Entry>, String> {
        let base = format!("repos/{}/actions", repository.slug());
        let (path, field) = if view == "runs" {
            (format!("{base}/runs?per_page=30"), "workflow_runs")
        } else if let Some(id) = view.strip_prefix("jobs/") {
            (
                format!("{base}/runs/{}/jobs?per_page=100", positive(id)?),
                "jobs",
            )
        } else if let Some(id) = view.strip_prefix("log/") {
            let id = positive(id)?;
            let token = self.github_push_credential().await?;
            let response = self
                .client
                .get(format!("https://api.github.com/{base}/jobs/{id}/logs"))
                .bearer_auth(token)
                .send()
                .await
                .map_err(|_| "GitHub job log request failed.")?;
            let mut response = if response.status().is_redirection() {
                let url = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| Url::parse(s).ok())
                    .ok_or("GitHub supplied no log download URL.")?;
                let host = url.host_str().unwrap_or_default();
                if url.scheme() != "https"
                    || !url.username().is_empty()
                    || url.password().is_some()
                    || url.port().is_some()
                    || ![
                        ".actions.githubusercontent.com",
                        ".blob.core.windows.net",
                        ".blob.storage.azure.net",
                        ".actions.githubusercontent.us",
                    ]
                    .iter()
                    .any(|suffix| host.ends_with(suffix))
                {
                    return Err("GitHub supplied an unsupported log download host.".into());
                }
                self.client
                    .get(url)
                    .header("Range", "bytes=0-16383")
                    .send()
                    .await
                    .map_err(|_| "The signed log download failed.")?
            } else {
                response
            };
            if !response.status().is_success() {
                return Err(format!(
                    "GitHub logs are unavailable (HTTP {}).",
                    response.status()
                ));
            }
            let mut bytes = Vec::new();
            while bytes.len() < 16384 {
                let Some(chunk) = response
                    .chunk()
                    .await
                    .map_err(|_| "Log download interrupted.")?
                else {
                    break;
                };
                bytes.extend_from_slice(&chunk[..chunk.len().min(16384 - bytes.len())]);
            }
            let output = String::from_utf8_lossy(&bytes);
            return Ok(vec![Entry {
                id: id.to_string(),
                title: "Job step output (first 16 KiB)".into(),
                detail: if tiller_channel::private(&output) {
                    "[redacted]".into()
                } else {
                    output.into_owned()
                },
                url: None,
            }]);
        } else {
            return Err("Choose workflow runs, jobs or a log.".into());
        };
        let data = if oauth::OAuth::available(Tool::GitHub) {
            json(
                self.client
                    .get(format!("https://api.github.com/{path}"))
                    .bearer_auth(self.oauth.access(Tool::GitHub).await?),
            )
            .await?
        } else {
            self.github.read_resource(&path).await?
        };
        entries(&data, field)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn job_identity_status_and_source_are_preserved() {
        let data = serde_json::json!({"jobs":[{"id":10,"name":"Build Linux","conclusion":"success","status":"completed","completed_at":"2026-12-04T06:00:00Z","html_url":"https://github.com/example/app/actions/runs/1/job/10"}]});
        let jobs = entries(&data, "jobs").unwrap();
        assert_eq!(jobs[0].id, "10");
        assert!(jobs[0].detail.contains("success"));
        assert!(jobs[0].detail.contains("06:00:00Z"));
        assert!(positive("1/2").is_err());
    }
}

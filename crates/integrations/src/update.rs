//! Read-only metadata for Tiller's public GitHub releases.
use super::*;
use serde_json::json;

fn parse_release(value: &Value, current: &str) -> Result<Value, String> {
    if value["draft"] != false || value["prerelease"] != false {
        return Err("GitHub did not return a published stable release.".into());
    }
    let tag = value["tag_name"]
        .as_str()
        .filter(|tag| {
            tag.len() <= 80
                && tag.strip_prefix('v').is_some_and(|version| {
                    !version.is_empty()
                        && version
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
                })
        })
        .ok_or("GitHub returned an invalid release version.")?;
    let url = value["html_url"]
        .as_str()
        .and_then(|value| Url::parse(value).ok())
        .filter(|url| {
            url.scheme() == "https"
                && url.host_str() == Some("github.com")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.path() == format!("/elroykanye/tiller/releases/tag/{tag}")
        })
        .ok_or("GitHub returned an invalid release link.")?;
    let notes = value["body"]
        .as_str()
        .map(|body| body.chars().take(16000).collect::<String>());
    Ok(
        json!({"current":current,"latest":tag.trim_start_matches('v'),"notes":notes,"url":url.as_str()}),
    )
}
impl Integrations {
    pub async fn latest_tiller_release(&self, current: &str) -> Result<Value, String> {
        let response = self
            .client
            .get("https://api.github.com/repos/elroykanye/tiller/releases/latest")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|_| "Could not reach GitHub releases.")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(
                json!({"current":current,"latest":null,"notes":null,"url":null,"reason":"No published release was found."}),
            );
        }
        if !response.status().is_success() {
            return Err(format!(
                "GitHub releases returned HTTP {}.",
                response.status().as_u16()
            ));
        }
        if response.content_length().is_some_and(|n| n > 2_000_000) {
            return Err("GitHub returned an oversized release.".into());
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|_| "Could not read GitHub release metadata.")?;
        if bytes.len() > 2_000_000 {
            return Err("GitHub returned an oversized release.".into());
        }
        let value: Value = serde_json::from_slice(&bytes)
            .map_err(|_| "GitHub returned invalid release metadata.")?;
        parse_release(&value, current)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_published_tiller_release_metadata() {
        let value = json!({"draft":false,"prerelease":false,"tag_name":"v0.1.1","body":"Changes","html_url":"https://github.com/elroykanye/tiller/releases/tag/v0.1.1"});
        assert_eq!(
            parse_release(&value, "0.1.0").unwrap(),
            json!({"current":"0.1.0","latest":"0.1.1","notes":"Changes","url":"https://github.com/elroykanye/tiller/releases/tag/v0.1.1"})
        );
        let mut bad = value.clone();
        bad["html_url"] = json!("https://github.com.evil/elroykanye/tiller/releases/tag/v0.1.1");
        assert!(parse_release(&bad, "0.1.0").is_err());
        let mut bad = value.clone();
        bad["draft"] = json!(true);
        assert!(parse_release(&bad, "0.1.0").is_err());
        let mut bad = value;
        bad["tag_name"] = json!("v../bad");
        assert!(parse_release(&bad, "0.1.0").is_err());
    }
}

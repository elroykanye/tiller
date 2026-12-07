//! Metadata and verified assets from Tiller's public GitHub releases.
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
#[derive(Debug, Clone)]
pub struct UpdateAsset {
    pub version: String,
    size: u64,
    url: String,
    sha256: String,
}
fn select_asset(value: &Value, arch: &str) -> Result<UpdateAsset, String> {
    parse_release(value, "")?;
    if !matches!(arch, "amd64" | "arm64") {
        return Err("This architecture has no Tiller package.".into());
    }
    let tag = value["tag_name"]
        .as_str()
        .ok_or("Missing release version.")?;
    let version = tag.strip_prefix('v').ok_or("Invalid release version.")?;
    let name = format!("tiller_{version}_{arch}.deb");
    let assets = value["assets"]
        .as_array()
        .ok_or("The release has no package list.")?;
    let matching = assets
        .iter()
        .filter(|asset| asset["name"] == name && asset["state"] == "uploaded")
        .collect::<Vec<_>>();
    if matching.len() != 1 {
        return Err("The release has no unique package for this architecture.".into());
    }
    let asset = matching[0];
    let size = asset["size"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= 256 * 1024 * 1024)
        .ok_or("The release package size is invalid.")?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("GitHub did not provide a SHA-256 package digest.")?;
    let expected = format!("/elroykanye/tiller/releases/download/{tag}/{name}");
    let url = asset["browser_download_url"]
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
                && url.path() == expected
        })
        .ok_or("The release package URL is invalid.")?;
    Ok(UpdateAsset {
        version: version.into(),
        size,
        url: url.into(),
        sha256: digest.to_ascii_lowercase(),
    })
}

impl Integrations {
    async fn fetch_tiller_release(&self) -> Result<Option<Value>, String> {
        let response = self
            .client
            .get("https://api.github.com/repos/elroykanye/tiller/releases/latest")
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
            .map_err(|_| "Could not reach GitHub releases.")?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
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
        let value = serde_json::from_slice(&bytes)
            .map_err(|_| "GitHub returned invalid release metadata.")?;
        Ok(Some(value))
    }
    pub async fn tiller_update_asset(&self, arch: &str) -> Result<UpdateAsset, String> {
        let value = self
            .fetch_tiller_release()
            .await?
            .ok_or("No published release was found.")?;
        select_asset(&value, arch)
    }
    /// Download a GitHub release asset into a caller-owned private temporary folder.
    pub async fn download_tiller_update(
        &self,
        asset: &UpdateAsset,
        path: &Path,
    ) -> Result<(), String> {
        let policy = Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() >= 5
                || url.scheme() != "https"
                || url.port().is_some()
                || !url.username().is_empty()
                || url.password().is_some()
                || !matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                attempt.stop()
            } else {
                attempt.follow()
            }
        });
        let client = Client::builder()
            .user_agent("Tiller")
            .timeout(Duration::from_secs(600))
            .redirect(policy)
            .build()
            .map_err(|_| "Could not initialize the update download.")?;
        let response = client
            .get(&asset.url)
            .send()
            .await
            .map_err(|_| "Could not download the release package.")?;
        save_update_response(response, asset, path).await
    }
    pub async fn latest_tiller_release(&self, current: &str) -> Result<Value, String> {
        match self.fetch_tiller_release().await? {
            Some(value) => parse_release(&value, current),
            None => Ok(
                json!({"current":current,"latest":null,"notes":null,"url":null,"reason":"No published release was found."}),
            ),
        }
    }
}
async fn save_update_response(
    mut response: reqwest::Response,
    asset: &UpdateAsset,
    path: &Path,
) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;
    if !response.status().is_success() {
        return Err(format!(
            "Release download returned HTTP {}.",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size != asset.size)
    {
        return Err("The release package size does not match GitHub metadata.".into());
    }
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .await
        .map_err(|_| "Could not create the private update file.")?;
    let mut hash = Sha256::new();
    let mut total = 0u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "The release download was interrupted.")?
    {
        total = total
            .checked_add(chunk.len() as u64)
            .ok_or("Release package is too large.")?;
        if total > asset.size {
            return Err("The release package exceeded its expected size.".into());
        }
        hash.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|_| "Could not write the release package.")?;
    }
    file.sync_all()
        .await
        .map_err(|_| "Could not save the release package.")?;
    if total != asset.size || format!("{:x}", hash.finalize()) != asset.sha256 {
        return Err("The release package failed its SHA-256 verification.".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn download_rejects_changed_content_and_saves_verified_bytes() {
        use sha2::{Digest, Sha256};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let router =
            axum::Router::new().route("/", axum::routing::get(|| async { "fixture-package" }));
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = Client::new();
        let dir = tempfile::tempdir().unwrap();
        let mut asset = UpdateAsset {
            version: "0.2.0".into(),
            size: 15,
            url: String::new(),
            sha256: format!("{:x}", Sha256::digest(b"fixture-package")),
        };
        let response = client
            .get(format!("http://{address}/"))
            .send()
            .await
            .unwrap();
        save_update_response(response, &asset, &dir.path().join("good.deb"))
            .await
            .unwrap();
        assert_eq!(
            std::fs::read(dir.path().join("good.deb")).unwrap(),
            b"fixture-package"
        );
        asset.sha256 = "a".repeat(64);
        let response = client
            .get(format!("http://{address}/"))
            .send()
            .await
            .unwrap();
        assert!(
            save_update_response(response, &asset, &dir.path().join("bad.deb"))
                .await
                .unwrap_err()
                .contains("SHA-256")
        );
        server.abort();
    }

    #[test]
    fn update_asset_requires_matching_architecture_digest_and_release_url() {
        let payload = json!({"draft":false,"prerelease":false,"tag_name":"v0.2.0","html_url":"https://github.com/elroykanye/tiller/releases/tag/v0.2.0","assets":[{"name":"tiller_0.2.0_amd64.deb","state":"uploaded","size":1000,"digest":format!("sha256:{}","a".repeat(64)),"browser_download_url":"https://github.com/elroykanye/tiller/releases/download/v0.2.0/tiller_0.2.0_amd64.deb"}]});
        let asset = select_asset(&payload, "amd64").unwrap();
        assert_eq!(asset.version, "0.2.0");
        assert_eq!(asset.size, 1000);
        assert!(select_asset(&payload, "arm64").is_err());
        let mut bad = payload.clone();
        bad["assets"][0]["digest"] = json!("sha256:bad");
        assert!(select_asset(&bad, "amd64").is_err());
        let mut bad = payload;
        bad["assets"][0]["browser_download_url"] = json!("https://evil.example/tiller.deb");
        assert!(select_asset(&bad, "amd64").is_err());
    }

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

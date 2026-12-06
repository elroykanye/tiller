use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url};
use serde_json::Value;
use sha2::{Digest, Sha512};
use std::{collections::BTreeMap, time::Duration};

const REGISTRY: &str = "registry.npmjs.org";
const ARCHIVE_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Debug)]
pub struct Archive {
    url: Url,
    digest: sha2::digest::Output<Sha512>,
}

impl Archive {
    pub fn file_name(&self) -> String {
        format!("{:x}.tgz", self.digest)
    }
}

pub fn locked_archives(lockfile: &[u8]) -> Result<Vec<Archive>, String> {
    let lock: Value = serde_json::from_slice(lockfile).map_err(|_| "Invalid package-lock.json.")?;
    if !matches!(lock["lockfileVersion"].as_u64(), Some(2 | 3)) {
        return Err("Use npm package-lock.json format version 2 or 3.".into());
    }
    let packages = lock["packages"]
        .as_object()
        .ok_or("The npm lockfile has no package inventory.")?;
    let mut archives = BTreeMap::new();
    for package in packages.values() {
        let Some(resolved) = package["resolved"].as_str() else {
            continue;
        };
        if package["link"] == true || resolved.starts_with("file:") {
            continue;
        }
        let url = Url::parse(resolved)
            .map_err(|_| "The lockfile contains an unsupported npm package source.")?;
        if url.scheme() != "https"
            || url.host_str() != Some(REGISTRY)
            || url.port_or_known_default() != Some(443)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !url.path().contains("/-/")
            || !url.path().ends_with(".tgz")
        {
            return Err(
                "Downloads require public registry.npmjs.org tarball URLs in package-lock.json."
                    .into(),
            );
        }
        let integrity = package["integrity"]
            .as_str()
            .and_then(|s| {
                s.split_ascii_whitespace()
                    .find_map(|hash| hash.strip_prefix("sha512-"))
            })
            .ok_or("A registry package has no SHA-512 integrity in package-lock.json.")?;
        let digest: [u8; 64] = STANDARD
            .decode(integrity)
            .ok()
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or("A registry package has malformed SHA-512 integrity.")?;
        archives.entry(digest).or_insert(Archive {
            url,
            digest: digest.into(),
        });
        if archives.len() > 4096 {
            return Err("The lockfile references more than 4,096 registry archives.".into());
        }
    }
    Ok(archives.into_values().collect())
}

pub async fn client() -> Result<Client, String> {
    super::public_page::public_https_client(REGISTRY, Duration::from_secs(60)).await
}

pub async fn download(client: &Client, archive: &Archive) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(archive.url.clone())
        .send()
        .await
        .map_err(|_| "Could not reach the public npm registry.")?;
    if !response.status().is_success() {
        return Err(format!(
            "The npm registry returned HTTP {}.",
            response.status()
        ));
    }
    if response
        .content_length()
        .is_some_and(|size| size > ARCHIVE_LIMIT as u64)
    {
        return Err("An npm package archive exceeds 64 MiB.".into());
    }
    let mut bytes = Vec::new();
    let mut hash = Sha512::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read an npm package archive.")?
    {
        if bytes.len() + chunk.len() > ARCHIVE_LIMIT {
            return Err("An npm package archive exceeds 64 MiB.".into());
        }
        hash.update(&chunk);
        bytes.extend_from_slice(&chunk);
    }
    if hash.finalize() != archive.digest {
        return Err("An npm registry archive failed its package-lock.json integrity check.".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(url: &str, bytes: &[u8]) -> Vec<u8> {
        let integrity = STANDARD.encode(Sha512::digest(bytes));
        serde_json::to_vec(&serde_json::json!({
            "lockfileVersion":3,
            "packages":{
                "node_modules/demo":{"resolved":url,"integrity":format!("sha512-{integrity}")},
                "node_modules/copy":{"resolved":url,"integrity":format!("sha512-{integrity}")},
                "node_modules/local":{"resolved":"packages/local","link":true}
            }
        }))
        .unwrap()
    }

    #[test]
    fn only_public_locked_archives_are_selected_and_deduplicated() {
        let valid = "https://registry.npmjs.org/@demo/package/-/package-1.0.0.tgz";
        assert_eq!(
            locked_archives(&fixture(valid, b"tarball")).unwrap().len(),
            1
        );
        for url in [
            "http://registry.npmjs.org/demo/-/demo.tgz",
            "https://127.0.0.1/demo/-/demo.tgz",
            "https://registry.npmjs.org:443@local.invalid/demo/-/demo.tgz",
            "https://registry.npmjs.org:8080/demo/-/demo.tgz",
            "https://registry.npmjs.org/demo/-/demo.tgz?token=x",
            "https://registry.npmjs.org/demo/-/demo.tgz#fragment",
            "https://registry.npmjs.org/demo",
        ] {
            assert!(locked_archives(&fixture(url, b"tarball")).is_err(), "{url}");
        }
    }

    #[tokio::test]
    async fn transport_accepts_matching_bytes_and_rejects_changed_or_redirected_content() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let router = axum::Router::new()
            .route("/package", axum::routing::get(|| async { "archive bytes" }))
            .route(
                "/redirect",
                axum::routing::get(|| async { axum::response::Redirect::temporary("/package") }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let archive = |path: &str, bytes: &[u8]| Archive {
            url: Url::parse(&format!("{endpoint}{path}")).unwrap(),
            digest: Sha512::digest(bytes),
        };
        assert_eq!(
            download(&client, &archive("/package", b"archive bytes"))
                .await
                .unwrap(),
            b"archive bytes"
        );
        assert!(
            download(&client, &archive("/package", b"other bytes"))
                .await
                .unwrap_err()
                .contains("integrity")
        );
        assert!(
            download(&client, &archive("/redirect", b"archive bytes"))
                .await
                .is_err()
        );
        server.abort();
    }
}

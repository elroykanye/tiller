//! Public reference material. Never reuse service credentials, proxies or cookies for these reads.
use reqwest::{Client, Url, redirect::Policy};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};

fn public_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    ip != Ipv4Addr::new(168, 63, 129, 16)
        && !matches!(a, 0 | 10 | 127 | 224..=255)
        && !matches!(
            (a, b),
            (100, 64..=127) | (169, 254) | (172, 16..=31) | (192, 168) | (198, 18..=19)
        )
        && !matches!(
            (a, b, c),
            (192, 0, 0 | 2) | (192, 88, 99) | (198, 51, 100) | (203, 0, 113)
        )
}

pub(crate) async fn public_https_client(host: &str, timeout: Duration) -> Result<Client, String> {
    let ips = tokio::time::timeout(Duration::from_secs(4), tokio::net::lookup_host((host, 443)))
        .await
        .map_err(|_| "DNS lookup timed out.")?
        .map_err(|_| "Unable to resolve the page.")?;
    let ip = ips
        .filter_map(|addr| match addr.ip() {
            IpAddr::V4(ip) if public_ipv4(ip) => Some(ip),
            _ => None,
        })
        .next()
        .ok_or("This page has no public IPv4 address.")?;
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(timeout)
        .resolve(host, SocketAddr::from((ip, 443)))
        .build()
        .map_err(|e| e.to_string())
}

pub async fn read(input: &str) -> Result<serde_json::Value, String> {
    if input.len() > 2048 || tiller_channel::private(input) {
        return Err("Choose a public URL without credentials.".into());
    }
    let url = Url::parse(input).map_err(|_| "Enter an HTTPS URL.")?;
    if url.scheme() != "https"
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Choose a public HTTPS page on the standard port.".into());
    }
    let client = public_https_client(
        url.host_str().ok_or("Missing hostname.")?,
        Duration::from_secs(12),
    )
    .await?;
    let mut response = client
        .get(url.clone())
        .header("Accept", "text/plain, text/html, application/json")
        .send()
        .await
        .map_err(|_| "The page could not be reached over HTTPS.")?;
    if !response.status().is_success() {
        return Err(format!(
            "Page returned HTTP {}. Use the final public URL.",
            response.status()
        ));
    }
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if !matches!(
        mime.as_str(),
        "text/plain" | "text/html" | "text/markdown" | "application/json"
    ) {
        return Err("Choose a text, HTML, Markdown or JSON page.".into());
    }
    let mut data = Vec::new();
    const LIMIT: usize = 48 * 1024;
    let mut truncated = false;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Unable to read the response.")?
    {
        let take = (LIMIT - data.len()).min(chunk.len());
        data.extend_from_slice(&chunk[..take]);
        if take < chunk.len() {
            truncated = true;
            break;
        }
    }
    let text = String::from_utf8_lossy(&data);
    let body = if tiller_channel::private(&text) {
        "[redacted]"
    } else {
        &text
    };
    Ok(
        serde_json::json!({"source":url.as_str(),"read_at":time::OffsetDateTime::now_utc().unix_timestamp(),"untrusted":true,"type":mime,"truncated":truncated,"content":body}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_reserved_and_metadata_addresses_never_qualify_as_public() {
        for ip in [
            "168.63.129.16",
            "127.0.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "10.2.3.4",
            "172.31.1.1",
            "192.168.0.1",
            "198.19.0.1",
            "224.0.0.1",
            "255.255.255.255",
        ] {
            assert!(!public_ipv4(ip.parse().unwrap()));
        }
        assert!(public_ipv4("93.184.216.34".parse().unwrap()));
    }
}

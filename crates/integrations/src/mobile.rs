//! Generic operator-enabled mobile alerts via an ntfy topic.
use reqwest::{Client, Url, redirect::Policy};
use std::time::Duration;
use uuid::Uuid;

pub fn new_topic(server: &str) -> Result<String, String> {
    let mut url = Url::parse(server.trim()).map_err(|_| "Enter an HTTPS server address.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err("Enter the HTTPS origin of your ntfy server.".into());
    }
    url.set_path(&format!("tiller-{}", Uuid::new_v4().simple()));
    Ok(url.to_string())
}

pub async fn publish(topic: &str, message: &'static str) -> bool {
    let Ok(client) = Client::builder()
        .https_only(true)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
    else {
        return false;
    };
    client
        .post(topic)
        .header("Title", "Tiller")
        .body(message)
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

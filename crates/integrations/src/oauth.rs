use crate::{Tool, json};
use axum::{
    Router,
    extract::{Query, State},
    http::{StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env,
    sync::{Arc, Mutex as SyncMutex},
    time::{Duration, Instant},
};
use tokio::{
    net::TcpListener,
    sync::{Mutex, oneshot},
    task::AbortHandle,
};
use uuid::Uuid;

#[derive(Clone, Default, Serialize)]
pub struct Status {
    pub available: bool,
    pub connected: bool,
    pub pending: bool,
    pub url: Option<String>,
    pub error: Option<String>,
}

#[derive(Default)]
struct Session {
    status: Status,
    credentials: Option<Credentials>,
    login: Option<AbortHandle>,
}

struct Credentials {
    access: String,
    refresh: Option<String>,
    expires: Option<Instant>,
}

#[derive(Clone)]
pub struct OAuth {
    client: Client,
    sessions: Arc<Mutex<HashMap<Tool, Session>>>,
}

struct Registration {
    id: String,
    secret: Option<String>,
    authorize: &'static str,
    token: &'static str,
    scope: &'static str,
    callback_port: u16,
    pkce: bool,
}

impl Registration {
    fn get(tool: Tool) -> Option<Self> {
        let (env_name, authorize, token, scope, callback_port, pkce) = match tool {
            Tool::Slack => (
                "SLACK",
                "https://slack.com/oauth/v2/authorize",
                "https://slack.com/api/oauth.v2.access",
                "channels:read,channels:history,groups:read,groups:history",
                48171,
                true,
            ),
            Tool::Jira => (
                "ATLASSIAN",
                "https://auth.atlassian.com/authorize",
                "https://auth.atlassian.com/oauth/token",
                "read:jira-work read:jira-user offline_access",
                48172,
                false,
            ),
            Tool::Gmail => (
                "GOOGLE",
                "https://accounts.google.com/o/oauth2/v2/auth",
                "https://oauth2.googleapis.com/token",
                "https://www.googleapis.com/auth/gmail.readonly",
                0,
                true,
            ),
            Tool::Calendar => (
                "GOOGLE",
                "https://accounts.google.com/o/oauth2/v2/auth",
                "https://oauth2.googleapis.com/token",
                "https://www.googleapis.com/auth/calendar.events.readonly",
                0,
                true,
            ),
            Tool::Linear => (
                "LINEAR",
                "https://linear.app/oauth/authorize",
                "https://api.linear.app/oauth/token",
                "read",
                48173,
                true,
            ),
            Tool::GitHub => (
                "GITHUB",
                "https://github.com/login/oauth/authorize",
                "https://github.com/login/oauth/access_token",
                "",
                48174,
                true,
            ),
        };
        let id = env::var(format!("TILLER_{env_name}_CLIENT_ID"))
            .ok()
            .filter(|id| !id.trim().is_empty())?;
        let secret = env::var(format!("TILLER_{env_name}_CLIENT_SECRET"))
            .ok()
            .filter(|secret| !secret.trim().is_empty());
        if matches!(tool, Tool::Jira | Tool::GitHub) && secret.is_none() {
            return None;
        }
        Some(Self {
            id,
            secret,
            authorize,
            token,
            scope,
            callback_port,
            pkce,
        })
    }

    fn authorization_url(&self, tool: Tool, redirect: &str, state: &str, verifier: &str) -> Url {
        let mut url = Url::parse(self.authorize).expect("static OAuth authorization URL");
        let mut query = url.query_pairs_mut();
        query
            .append_pair("client_id", &self.id)
            .append_pair("redirect_uri", redirect)
            .append_pair("state", state)
            .append_pair("response_type", "code")
            .append_pair("scope", if tool == Tool::Slack { "" } else { self.scope });
        if self.pkce {
            query
                .append_pair("code_challenge_method", "S256")
                .append_pair("code_challenge", &challenge(verifier));
        }
        match tool {
            Tool::Slack => {
                query.append_pair("user_scope", self.scope);
            }
            Tool::Jira => {
                query
                    .append_pair("audience", "api.atlassian.com")
                    .append_pair("prompt", "consent");
            }
            Tool::Gmail | Tool::Calendar => {
                query
                    .append_pair("access_type", "offline")
                    .append_pair("prompt", "consent");
            }
            Tool::Linear | Tool::GitHub => {}
        }
        drop(query);
        url
    }

    async fn exchange(
        &self,
        client: &Client,
        tool: Tool,
        mut options: Vec<(&str, &str)>,
    ) -> Result<Credentials, String> {
        options.push(("client_id", &self.id));
        if let Some(secret) = &self.secret
            && tool != Tool::Slack
        {
            options.push(("client_secret", secret));
        }
        let request = client.post(self.token);
        let request = if tool == Tool::Jira {
            request.json(&options.into_iter().collect::<HashMap<_, _>>())
        } else {
            request.form(&options)
        };
        Credentials::from_value(tool, &json(request).await?)
    }
}

impl Credentials {
    fn from_value(tool: Tool, result: &Value) -> Result<Self, String> {
        let credential = if tool == Tool::Slack && result["authed_user"]["access_token"].is_string()
        {
            &result["authed_user"]
        } else {
            result
        };
        let access = credential["access_token"].as_str().filter(|token| !token.is_empty())
            .ok_or("The provider did not grant account access. Check the app registration and permissions.")?;
        Ok(Self {
            access: access.into(),
            refresh: credential["refresh_token"].as_str().map(str::to_owned),
            expires: credential["expires_in"].as_u64().map(|seconds| {
                Instant::now() + Duration::from_secs(seconds.min(31_536_000).saturating_sub(45))
            }),
        })
    }
}

impl OAuth {
    pub fn available(tool: Tool) -> bool {
        Registration::get(tool).is_some()
    }

    pub fn new(client: Client) -> Self {
        Self {
            client,
            sessions: Arc::default(),
        }
    }

    pub async fn status(&self, tool: Tool) -> Status {
        let mut status = self
            .sessions
            .lock()
            .await
            .get(&tool)
            .map(|session| session.status.clone())
            .unwrap_or_default();
        status.available = Registration::get(tool).is_some();
        status
    }

    pub async fn start(&self, tool: Tool) -> Result<Status, String> {
        let registration = Registration::get(tool).ok_or(
            "Browser sign-in for this service hasn’t been configured by the Tiller distributor.",
        )?;
        let mut sessions = self.sessions.lock().await;
        let session = sessions.entry(tool).or_default();
        if session.status.pending {
            return Ok(session.status.clone());
        }
        let listener = TcpListener::bind(("127.0.0.1", registration.callback_port)).await
            .map_err(|_| "Could not open the local sign-in callback. Close any other Tiller sign-in and retry.")?;
        let port = listener
            .local_addr()
            .map_err(|_| "Could not resolve the local sign-in callback.")?
            .port();
        let host = if registration.callback_port == 0 {
            "127.0.0.1"
        } else {
            "localhost"
        };
        let redirect = format!("http://{host}:{port}/oauth/callback");
        let state = nonce();
        let verifier = nonce();
        let url = registration
            .authorization_url(tool, &redirect, &state, &verifier)
            .into();
        session.status = Status {
            available: true,
            connected: session.credentials.is_some(),
            pending: true,
            url: Some(url),
            error: None,
        };
        let this = self.clone();
        let login = tokio::spawn(async move {
            let outcome = match receive_code(listener, state, Duration::from_secs(180)).await {
                Ok(code) => {
                    let mut options = vec![
                        ("grant_type", "authorization_code"),
                        ("code", code.as_str()),
                        ("redirect_uri", redirect.as_str()),
                    ];
                    if registration.pkce {
                        options.push(("code_verifier", &verifier));
                    }
                    registration.exchange(&this.client, tool, options).await
                }
                Err(error) => Err(error),
            };
            let mut sessions = this.sessions.lock().await;
            if let Some(session) = sessions.get_mut(&tool) {
                session.status.pending = false;
                session.status.url = None;
                session.login = None;
                match outcome {
                    Ok(credentials) => {
                        session.credentials = Some(credentials);
                        session.status.connected = true;
                    }
                    Err(error) => session.status.error = Some(error),
                }
            }
        });
        session.login = Some(login.abort_handle());
        Ok(session.status.clone())
    }

    pub async fn disconnect(&self, tool: Tool) {
        if let Some(session) = self.sessions.lock().await.remove(&tool)
            && let Some(login) = session.login
        {
            login.abort();
        }
    }

    pub async fn access(&self, tool: Tool) -> Result<String, String> {
        let mut sessions = self.sessions.lock().await;
        let session = sessions
            .get_mut(&tool)
            .ok_or("Sign in to this service first.")?;
        let credentials = session
            .credentials
            .as_mut()
            .ok_or("Sign in to this service first.")?;
        if credentials
            .expires
            .is_some_and(|expiry| Instant::now() >= expiry)
        {
            let refresh = credentials
                .refresh
                .as_deref()
                .ok_or("This session expired. Sign in again.")?;
            let registration =
                Registration::get(tool).ok_or("Sign-in configuration is unavailable.")?;
            let renewed = registration
                .exchange(
                    &self.client,
                    tool,
                    vec![("grant_type", "refresh_token"), ("refresh_token", refresh)],
                )
                .await?;
            credentials.access = renewed.access;
            credentials.refresh = renewed.refresh.or_else(|| credentials.refresh.take());
            credentials.expires = renewed.expires;
        }
        Ok(credentials.access.clone())
    }
}

#[derive(Deserialize)]
struct CallbackQuery {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
}

type Code = Result<String, String>;

struct Callback {
    state: String,
    sender: SyncMutex<Option<oneshot::Sender<Code>>>,
}

async fn callback(
    State(callback): State<Arc<Callback>>,
    Query(query): Query<CallbackQuery>,
) -> impl IntoResponse {
    if query.state.as_deref() != Some(&callback.state) {
        return (
            StatusCode::BAD_REQUEST,
            [(header::CACHE_CONTROL, "no-store")],
            "This request does not match an active Tiller sign-in.",
        )
            .into_response();
    }
    let code = if query.error.is_some() {
        Err("Authorization was declined or canceled.".into())
    } else {
        query
            .code
            .filter(|code| !code.is_empty() && code.len() < 8192)
            .ok_or_else(|| "The provider did not return an authorization code.".into())
    };
    let message = if code.is_ok() {
        "Authorization received. You can return to Tiller."
    } else {
        "Authorization did not finish. Return to Tiller to retry."
    };
    if let Some(sender) = callback.sender.lock().expect("callback sender").take() {
        let _ = sender.send(code);
    }
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        message,
    )
        .into_response()
}

async fn receive_code(listener: TcpListener, state: String, limit: Duration) -> Code {
    let (sender, receiver) = oneshot::channel();
    let (stop, stopped) = oneshot::channel::<()>();
    let routes = Router::new()
        .route("/oauth/callback", get(callback))
        .with_state(Arc::new(Callback {
            state,
            sender: SyncMutex::new(Some(sender)),
        }));
    let server = axum::serve(listener, routes).with_graceful_shutdown(async {
        let _ = stopped.await;
    });
    let collect = async {
        let result = tokio::time::timeout(limit, receiver).await;
        let _ = stop.send(());
        result
    };
    let (_, result) = tokio::join!(std::future::IntoFuture::into_future(server), collect);
    result
        .map_err(|_| "Sign-in timed out. Try again.")?
        .map_err(|_| "The sign-in callback closed.")?
}

fn random_bytes() -> [u8; 32] {
    let mut bytes = [0; 32];
    bytes[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(Uuid::new_v4().as_bytes());
    bytes
}
fn nonce() -> String {
    URL_SAFE_NO_PAD.encode(random_bytes())
}
fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn callback_rejects_wrong_state_and_delivers_code_once() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let redirect = format!("http://{}/oauth/callback", listener.local_addr().unwrap());
        let state = nonce();
        let server = tokio::spawn(receive_code(
            listener,
            state.clone(),
            Duration::from_secs(3),
        ));
        let client = Client::new();
        assert_eq!(
            client
                .get(&redirect)
                .query(&[("state", "wrong"), ("code", "ignored")])
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert!(
            client
                .get(&redirect)
                .query(&[("state", state.as_str()), ("code", "test-code")])
                .send()
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(server.await.unwrap().unwrap(), "test-code");
    }
    #[test]
    fn pkce_matches_rfc() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }
}

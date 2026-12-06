use crate::{Tool, json, keyring::Keyring};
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
    path::Path,
    sync::{Arc, Mutex as SyncMutex},
    time::{Duration, Instant, SystemTime},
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub restoring: bool,
    pub url: Option<String>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub storage_warning: Option<&'static str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub forget_pending: bool,
}

#[derive(Default)]
struct Session {
    status: Status,
    credentials: Option<Credentials>,
    login: Option<AbortHandle>,
    restore_complete: bool,
    restore_attempted: Option<Instant>,
}

#[derive(Deserialize, Serialize)]
struct Credentials {
    access: String,
    refresh: Option<String>,
    expires: Option<SystemTime>,
}

#[derive(Clone)]
pub struct OAuth {
    client: Client,
    sessions: Arc<HashMap<Tool, Mutex<Session>>>,
    keyring: Arc<Keyring>,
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
                "channels:read,channels:history,groups:read,groups:history,chat:write,reactions:write,search:read",
                48171,
                true,
            ),
            Tool::Jira => (
                "ATLASSIAN",
                "https://auth.atlassian.com/authorize",
                "https://auth.atlassian.com/oauth/token",
                "read:jira-work read:jira-user write:jira-work offline_access",
                48172,
                false,
            ),
            Tool::Gmail => (
                "GOOGLE",
                "https://accounts.google.com/o/oauth2/v2/auth",
                "https://oauth2.googleapis.com/token",
                "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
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
            Tool::Bitbucket => (
                "BITBUCKET",
                "https://bitbucket.org/site/oauth2/authorize",
                "https://bitbucket.org/site/oauth2/access_token",
                "",
                48177,
                false,
            ),
            Tool::Confluence => (
                "ATLASSIAN",
                "https://auth.atlassian.com/authorize",
                "https://auth.atlassian.com/oauth/token",
                "read:page:confluence read:space:confluence write:page:confluence offline_access",
                48176,
                false,
            ),
            Tool::Figma => (
                "FIGMA",
                "https://www.figma.com/oauth",
                "https://api.figma.com/v1/oauth/token",
                "file_content:read",
                48175,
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
        if matches!(
            tool,
            Tool::Jira | Tool::GitHub | Tool::Figma | Tool::Confluence | Tool::Bitbucket
        ) && secret.is_none()
        {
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

    fn fingerprint(&self) -> String {
        let mut digest = Sha256::new();
        digest.update(self.id.as_bytes());
        digest.update([0]);
        digest.update(self.scope.as_bytes());
        URL_SAFE_NO_PAD.encode(digest.finalize())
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
            Tool::Jira | Tool::Confluence => {
                query
                    .append_pair("audience", "api.atlassian.com")
                    .append_pair("prompt", "consent");
            }
            Tool::Gmail | Tool::Calendar => {
                query
                    .append_pair("access_type", "offline")
                    .append_pair("prompt", "consent");
            }
            Tool::Linear | Tool::GitHub | Tool::Figma | Tool::Bitbucket => {}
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
        if tool == Tool::Bitbucket {
            let response = json(
                client
                    .post(self.token)
                    .basic_auth(&self.id, self.secret.as_ref())
                    .form(&options),
            )
            .await?;
            return Credentials::from_value(tool, &response);
        }
        if tool == Tool::Figma {
            let refresh = options
                .iter()
                .any(|(k, v)| *k == "grant_type" && *v == "refresh_token");
            let url = if refresh {
                options.retain(|(k, _)| *k == "refresh_token");
                "https://api.figma.com/v1/oauth/refresh"
            } else {
                self.token
            };
            let response = json(
                client
                    .post(url)
                    .basic_auth(&self.id, self.secret.as_ref())
                    .form(&options),
            )
            .await?;
            return Credentials::from_value(tool, &response);
        }
        options.push(("client_id", &self.id));
        if let Some(secret) = &self.secret
            && tool != Tool::Slack
        {
            options.push(("client_secret", secret));
        }
        let request = client.post(self.token);
        let request = if matches!(tool, Tool::Jira | Tool::Confluence) {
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
                SystemTime::now() + Duration::from_secs(seconds.min(31_536_000).saturating_sub(45))
            }),
        })
    }
}

impl OAuth {
    pub fn available(tool: Tool) -> bool {
        Registration::get(tool).is_some()
    }

    pub fn new(client: Client, runtime: &Path) -> Self {
        Self {
            client,
            sessions: Arc::new(
                Tool::ALL
                    .into_iter()
                    .map(|tool| (tool, Mutex::default()))
                    .collect(),
            ),
            keyring: Arc::new(Keyring::new(runtime)),
        }
    }

    async fn restore(&self, tool: Tool, registration: &Registration, session: &mut Session) {
        if session.restore_complete
            || session.status.pending
            || session
                .restore_attempted
                .is_some_and(|attempt| attempt.elapsed() < Duration::from_secs(10))
        {
            return;
        }
        session.restore_attempted = Some(Instant::now());
        let fingerprint = registration.fingerprint();
        match self.keyring.forget_queued(tool, &fingerprint) {
            Ok(true) => {
                self.finish_forget(tool, &fingerprint, session, true).await;
                session.restore_complete = !session.status.forget_pending;
                return;
            }
            Err(_) => {
                session.status.storage_warning =
                    Some("Tiller couldn’t check the saved sign-in state.");
                return;
            }
            Ok(false) => {}
        }
        let credentials = self
            .keyring
            .load(tool, &fingerprint)
            .await
            .and_then(|stored| {
                stored
                    .map(|bytes| serde_json::from_slice::<Credentials>(&bytes))
                    .transpose()
                    .map_err(|_| ())
            });
        match credentials {
            Ok(credentials) => {
                session.restore_complete = true;
                session.credentials = credentials.filter(|credentials| {
                    !credentials.access.is_empty()
                        && (credentials.refresh.is_some()
                            || credentials
                                .expires
                                .is_none_or(|expiry| expiry > SystemTime::now()))
                });
                session.status.connected = session.credentials.is_some();
                session.status.storage_warning = None;
            }
            Err(()) => {
                session.status.storage_warning = Some(
                    "Saved sign-ins are unavailable. Unlock your system keyring to restore them.",
                );
            }
        }
    }

    async fn record(
        &self,
        tool: Tool,
        registration: &Registration,
        session: &mut Session,
        credentials: Credentials,
    ) {
        let fingerprint = registration.fingerprint();
        let saved = match serde_json::to_vec(&credentials) {
            Ok(secret) => {
                self.keyring.save(tool, &fingerprint, &secret).await.is_ok()
                    && self.keyring.clear_forget(tool, &fingerprint).is_ok()
            }
            Err(_) => false,
        };
        if !saved {
            // A successful browser sign-in supersedes any older saved account.
            let _ = self.keyring.queue_forget(tool, &fingerprint);
        }
        session.restore_complete = true;
        session.credentials = Some(credentials);
        session.status.connected = true;
        session.status.forget_pending = false;
        session.status.storage_warning = (!saved).then_some(
            "Signed in for this session. Unlock your system keyring and sign in again to save it.",
        );
    }

    pub async fn status(&self, tool: Tool) -> Status {
        let Some(registration) = Registration::get(tool) else {
            return Status::default();
        };
        let mut session = self.sessions[&tool].lock().await;
        self.restore(tool, &registration, &mut session).await;
        session.status.available = true;
        session.status.clone()
    }

    pub async fn start(&self, tool: Tool) -> Result<Status, String> {
        let registration = Registration::get(tool).ok_or(
            "Browser sign-in for this service hasn’t been configured by the Tiller distributor.",
        )?;
        self.start_registered(tool, registration).await
    }

    async fn start_registered(
        &self,
        tool: Tool,
        registration: Registration,
    ) -> Result<Status, String> {
        let mut session = self.sessions[&tool].lock().await;
        self.restore(tool, &registration, &mut session).await;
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
        session.status.available = true;
        session.status.pending = true;
        session.status.url = Some(url);
        session.status.error = None;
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
            let mut session = this.sessions[&tool].lock().await;
            session.status.pending = false;
            session.status.url = None;
            session.login = None;
            match outcome {
                Ok(credentials) => {
                    this.record(tool, &registration, &mut session, credentials)
                        .await
                }
                Err(error) => session.status.error = Some(error),
            }
        });
        session.login = Some(login.abort_handle());
        Ok(session.status.clone())
    }

    fn cancel_login(session: &mut Session) {
        if let Some(login) = session.login.take() {
            login.abort();
        }
        session.status.pending = false;
        session.status.url = None;
        session.status.error = None;
    }

    pub async fn cancel(&self, tool: Tool) {
        Self::cancel_login(&mut *self.sessions[&tool].lock().await);
    }

    async fn finish_forget(
        &self,
        tool: Tool,
        fingerprint: &str,
        session: &mut Session,
        marked: bool,
    ) {
        let forgotten = self.keyring.forget(tool, fingerprint).await.is_ok()
            && self.keyring.clear_forget(tool, fingerprint).is_ok();
        session.status.forget_pending = !forgotten;
        session.status.storage_warning = if forgotten {
            None
        } else if marked {
            Some("Signed out. Unlock your system keyring to remove the saved sign-in.")
        } else {
            Some(
                "Signed out of this session. Tiller couldn’t remove the saved sign-in. Unlock your system keyring and try again.",
            )
        };
    }

    pub async fn disconnect(&self, tool: Tool) {
        let mut session = self.sessions[&tool].lock().await;
        Self::cancel_login(&mut session);
        session.credentials = None;
        session.restore_complete = true;
        session.status.connected = false;
        if let Some(registration) = Registration::get(tool) {
            let fingerprint = registration.fingerprint();
            let marked = self.keyring.queue_forget(tool, &fingerprint).is_ok();
            self.finish_forget(tool, &fingerprint, &mut session, marked)
                .await;
            if marked && session.status.forget_pending {
                session.restore_complete = false;
                session.restore_attempted = Some(Instant::now());
            }
        }
    }

    pub async fn access(&self, tool: Tool) -> Result<String, String> {
        let registration =
            Registration::get(tool).ok_or("Sign-in configuration is unavailable.")?;
        self.access_registered(tool, &registration).await
    }

    async fn access_registered(
        &self,
        tool: Tool,
        registration: &Registration,
    ) -> Result<String, String> {
        let mut session = self.sessions[&tool].lock().await;
        self.restore(tool, registration, &mut session).await;
        let credentials = session
            .credentials
            .as_ref()
            .ok_or("Sign in to this service first.")?;
        if credentials
            .expires
            .is_none_or(|expiry| expiry > SystemTime::now())
        {
            return Ok(credentials.access.clone());
        }
        let refresh = credentials
            .refresh
            .as_deref()
            .ok_or("This session expired. Sign in again.")?;
        let mut renewed = registration
            .exchange(
                &self.client,
                tool,
                vec![("grant_type", "refresh_token"), ("refresh_token", refresh)],
            )
            .await?;
        if renewed.refresh.is_none() {
            renewed.refresh.clone_from(&credentials.refresh);
        }
        let access = renewed.access.clone();
        self.record(tool, registration, &mut session, renewed).await;
        Ok(access)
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
    #[tokio::test]
    #[ignore = "requires an isolated Secret Service session"]
    async fn restored_browser_credentials_are_removed_by_disconnect() {
        let runtime =
            std::path::PathBuf::from(std::env::var_os("TILLER_ISOLATED_KEYRING_TEST").unwrap())
                .join("integration-state");
        let client = Client::new();
        let mut registration = Registration::get(Tool::Gmail).unwrap();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        registration.token =
            Box::leak(format!("http://{}/token", listener.local_addr().unwrap()).into_boxed_str());
        let token_routes = Router::new().route(
            "/token",
            axum::routing::post(
                |axum::Form(params): axum::Form<HashMap<String, String>>| async move {
                    assert_eq!(params["client_id"], "fixture-desktop");
                    match params["grant_type"].as_str() {
                        "authorization_code" => {
                            assert_eq!(params["code"], "fixture-code");
                            assert!(params.contains_key("code_verifier"));
                            axum::Json(serde_json::json!({
                                "access_token": "fixture-access",
                                "refresh_token": "fixture-refresh",
                                "expires_in": 0
                            }))
                        }
                        "refresh_token" => {
                            assert_eq!(params["refresh_token"], "fixture-refresh");
                            axum::Json(serde_json::json!({
                                "access_token": "fixture-rotated",
                                "refresh_token": "fixture-refresh-rotated",
                                "expires_in": 300
                            }))
                        }
                        _ => panic!("unexpected token grant"),
                    }
                },
            ),
        );
        let token_server =
            tokio::spawn(async move { axum::serve(listener, token_routes).await.unwrap() });
        let signed_in = OAuth::new(client.clone(), &runtime);
        let callback_registration = Registration {
            token: registration.token,
            ..Registration::get(Tool::Gmail).unwrap()
        };
        let status = signed_in
            .start_registered(Tool::Gmail, callback_registration)
            .await
            .unwrap();
        let url = Url::parse(&status.url.unwrap()).unwrap();
        let fields: HashMap<_, _> = url.query_pairs().collect();
        let callback = client
            .get(fields["redirect_uri"].as_ref())
            .query(&[
                ("state", fields["state"].as_ref()),
                ("code", "fixture-code"),
            ])
            .send()
            .await
            .unwrap();
        assert!(callback.status().is_success());
        tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                let status = signed_in.status(Tool::Gmail).await;
                if !status.pending {
                    assert!(status.connected && status.storage_warning.is_none());
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        drop(signed_in);

        let restarted = OAuth::new(client.clone(), &runtime);
        assert!(restarted.status(Tool::Gmail).await.connected);
        assert_eq!(
            restarted
                .access_registered(Tool::Gmail, &registration)
                .await
                .unwrap(),
            "fixture-rotated"
        );
        token_server.abort();
        let restarted = OAuth::new(client.clone(), &runtime);
        assert_eq!(
            restarted.access(Tool::Gmail).await.unwrap(),
            "fixture-rotated"
        );
        assert!(!restarted.status(Tool::Calendar).await.connected);
        let other = OAuth::new(client.clone(), &runtime.join("other-profile"));
        assert!(!other.status(Tool::Gmail).await.connected);
        restarted.cancel(Tool::Gmail).await;
        assert!(restarted.status(Tool::Gmail).await.connected);

        let service = secret_service::SecretService::connect(secret_service::EncryptionType::Dh)
            .await
            .unwrap();
        let collection = service.get_default_collection().await.unwrap();
        collection.lock().await.unwrap();
        restarted.disconnect(Tool::Gmail).await;
        assert!(restarted.status(Tool::Gmail).await.forget_pending);
        assert!(
            !restarted.sessions[&Tool::Gmail]
                .lock()
                .await
                .restore_complete
        );
        let disconnected = OAuth::new(client.clone(), &runtime);
        assert!(!disconnected.status(Tool::Gmail).await.connected);
    }

    #[tokio::test]
    #[ignore = "requires the second isolated Secret Service session"]
    async fn locked_sign_out_stays_disconnected_after_restart() {
        let runtime =
            std::path::PathBuf::from(std::env::var_os("TILLER_ISOLATED_KEYRING_TEST").unwrap())
                .join("integration-state");
        let client = Client::new();
        let registration = Registration::get(Tool::Gmail).unwrap();
        assert!(
            Keyring::new(&runtime)
                .load(Tool::Gmail, &registration.fingerprint())
                .await
                .unwrap()
                .is_some(),
            "the first session must leave a locked saved credential"
        );
        let disconnected = OAuth::new(client, &runtime);
        let status = disconnected.status(Tool::Gmail).await;
        assert!(
            !status.connected,
            "sign-out must survive restarting with a locked keyring"
        );
        assert!(!status.forget_pending);
        assert!(
            disconnected
                .keyring
                .load(Tool::Gmail, &registration.fingerprint())
                .await
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn pkce_matches_rfc() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }
}

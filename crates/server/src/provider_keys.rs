//! Saved provider API keys: read from the system keyring into the engine, which hands them to each Pi launch.
use super::*;
use axum::extract;
use tiller_integrations::named_keys::{NamedKeys, UNLOCK};

/// What still stands between the saved keys and Pi. `None` once every saved key has been handed to the engine.
pub(super) struct State(Mutex<Option<String>>);
impl Default for State {
    fn default() -> Self {
        Self(Mutex::new(Some(
            "Saved provider keys have not been read yet.".into(),
        )))
    }
}

/// Reads the saved keys unless that already succeeded. A keyring that was locked is tried again on the next call.
/// One unreadable key does not hold back the others; the returned problem names it, never its value.
pub(super) async fn ensure(app: &App) -> Option<String> {
    if !app.engine.has_native_runtime() {
        return None;
    }
    let mut problem = app.provider_keys.0.lock().await;
    if problem.is_some() {
        *problem = read(app).await.err();
    }
    problem.clone()
}

async fn read(app: &App) -> Result<(), String> {
    let store = NamedKeys::providers(&app.runtime);
    let mut found = vec![];
    for provider in store.list().await? {
        let key = store.load(&provider).await;
        found.push((provider, key));
    }
    hand_over(app, found)
}

/// Gives the engine exactly the keys that could be read.
fn hand_over(app: &App, found: Vec<(String, Result<String, String>)>) -> Result<(), String> {
    let (mut keys, mut unread) = (BTreeMap::new(), vec![]);
    for (provider, key) in found {
        match key {
            Ok(key) => {
                keys.insert(provider, key);
            }
            Err(_) => unread.push(provider),
        }
    }
    // An empty set is handed over too, or keys that are gone would stay in use.
    if !(keys.is_empty() && app.engine.keyed_providers().is_empty()) {
        app.engine.set_provider_keys(keys)?;
    }
    if unread.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "The saved key could not be read for: {}.",
            unread.join(", ")
        ))
    }
}

/// The providers whose saved key the keyring keeps locked, asked anew each time. Keys already handed to the engine stay
/// in use. Recording the problem makes the next call read the keys again, so an unlock needs no restart.
async fn locked(app: &App) -> Vec<String> {
    if !app.engine.has_native_runtime() {
        return vec![];
    }
    let mut problem = app.provider_keys.0.lock().await;
    match NamedKeys::providers(&app.runtime).saved().await {
        Ok(saved) => {
            let locked: Vec<String> = saved
                .into_iter()
                .filter(|(_, locked)| *locked)
                .map(|(name, _)| name)
                .collect();
            if !locked.is_empty() {
                *problem = Some(UNLOCK.into());
            }
            locked
        }
        Err(message) => {
            *problem = Some(message);
            vec![]
        }
    }
}

/// Every provider Pi knows. `keyed` says a key is saved and in use, `locked` that a saved key cannot be read now; the key
/// itself is never returned.
pub(super) async fn list(extract::State(app): extract::State<Arc<App>>) -> ResultJson {
    // First the lock, then the read: a keyring unlocked in between is read by this same call.
    let locked = locked(&app).await;
    let before = app.engine.keyed_providers();
    let problem = ensure(&app).await;
    if app.engine.keyed_providers() != before {
        // The model menu must offer what an unlocked key brings, not the list from before.
        *app.model_catalog.lock().await = None;
    }
    let rows = app
        .engine
        .pi_providers()
        .await
        .map_err(|e| error(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let keyed = app.engine.keyed_providers();
    let providers: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            let saved = keyed.contains(&row.id);
            let is_locked = locked.contains(&row.id);
            let mut value = json!(row);
            value["keyed"] = json!(saved);
            value["locked"] = json!(is_locked);
            value
        })
        .collect();
    Ok(Json(json!({"providers":providers,"problem":problem})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct KeyInput {
    value: String,
}

pub(super) async fn save_key(
    extract::State(app): extract::State<Arc<App>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
    Json(input): Json<KeyInput>,
) -> ResultJson {
    origin(&app, &headers)?;
    let known = app
        .engine
        .pi_providers()
        .await
        .map_err(|e| error(StatusCode::SERVICE_UNAVAILABLE, e))?;
    if !known
        .iter()
        .any(|row| row.id == provider && row.accepts_key)
    {
        return Err(error(
            StatusCode::NOT_FOUND,
            "Pi has no provider by that name that takes an API key.",
        ));
    }
    // Held to the end, so a start-up read cannot put back older keys.
    let _keys = app.provider_keys.0.lock().await;
    // The engine checks the key first; it is taken back if the keyring then refuses it.
    let before = app
        .engine
        .replace_provider_key(&provider, Some(input.value.clone()))
        .map_err(|e| error(StatusCode::BAD_REQUEST, e))?;
    if let Err(problem) = NamedKeys::providers(&app.runtime)
        .save(&provider, &input.value)
        .await
    {
        let _ = app.engine.replace_provider_key(&provider, before);
        return Err(error(StatusCode::CONFLICT, problem));
    }
    *app.model_catalog.lock().await = None;
    Ok(Json(json!({"id":provider,"keyed":true})))
}

pub(super) async fn delete_key(
    extract::State(app): extract::State<Arc<App>>,
    Path(provider): Path<String>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    let _keys = app.provider_keys.0.lock().await;
    NamedKeys::providers(&app.runtime)
        .delete(&provider)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    app.engine
        .replace_provider_key(&provider, None)
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    *app.model_catalog.lock().await = None;
    Ok(Json(json!({"id":provider,"keyed":false})))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Reviewer, 16 Dec: a second read that finds nothing readable must not leave the first read's keys in use.
    #[test]
    fn a_key_that_can_no_longer_be_read_is_no_longer_used() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = &runner.app;
        let ok = |id: &str| (id.to_string(), Ok("fixture-key".to_string()));
        let bad = |id: &str| (id.to_string(), Err("unreadable".to_string()));
        assert!(
            hand_over(app, vec![ok("openrouter"), bad("groq")])
                .is_err_and(|problem| problem.contains("groq"))
        );
        assert_eq!(app.engine.keyed_providers(), ["openrouter"]);
        assert!(
            hand_over(app, vec![bad("openrouter"), bad("groq")])
                .is_err_and(|problem| problem.contains("openrouter"))
        );
        assert!(
            app.engine.keyed_providers().is_empty(),
            "every key is unreadable, yet an old one is still in use"
        );
        hand_over(app, vec![ok("openrouter")]).unwrap();
        hand_over(app, vec![]).unwrap();
        assert!(
            app.engine.keyed_providers().is_empty(),
            "no key is saved, yet an old one is still in use"
        );
    }

    fn bundled_pi() -> PiRuntime {
        let modules = FsPath::new(env!("CARGO_MANIFEST_DIR")).join("../desktop/pi/node_modules");
        let dist = modules.join("@earendil-works/pi-coding-agent/dist");
        PiRuntime {
            node: modules.join("node-linux-x64/bin/node"),
            cli: dist.join("bundle/cli.js"),
            sdk: dist.join("index.js"),
            claude_bridge: modules.join("absent"),
        }
    }

    #[tokio::test]
    #[ignore = "requires an unreachable system keyring"]
    async fn a_key_the_keyring_refuses_is_not_used() {
        let root = env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let runtime = PathBuf::from(root).join("profile-refused");
        let runner =
            Runner::open_with_pi(&runtime, "tiller://app".into(), Some(bundled_pi())).unwrap();
        let app = &runner.app;
        let mut headers = HeaderMap::new();
        headers.insert("origin", "tiller://app".parse().unwrap());
        app.engine
            .replace_provider_key("openrouter", Some("fixture-earlier".into()))
            .unwrap();
        let (status, Json(problem)) = save_key(
            extract::State(app.clone()),
            Path("openrouter".into()),
            headers,
            Json(KeyInput {
                value: "fixture-refused".into(),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(
            problem["error"].as_str().unwrap().contains("keyring")
                && !problem.to_string().contains("fixture-refused")
        );
        assert_eq!(
            app.engine.replace_provider_key("openrouter", None).unwrap(),
            Some("fixture-earlier".into())
        );
        assert!(
            ensure(app)
                .await
                .is_some_and(|problem| problem.contains("keyring"))
        );
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_saved_provider_key_reaches_pi_after_a_restart() {
        let root = env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let runtime = PathBuf::from(root).join("profile-restart");
        fs::create_dir_all(&runtime).unwrap();
        let store = NamedKeys::providers(&runtime);
        store.save("openrouter", "fixture-saved-key").await.unwrap();
        // A script key is never handed to Pi.
        NamedKeys::new(&runtime)
            .save("JIRA_TOKEN", "fixture-script")
            .await
            .unwrap();

        // The engine counts Pi as bundled only when its files exist and Node is a real program. Nothing here is run.
        let dist = runtime.join("pi/dist");
        fs::create_dir_all(dist.join("bundle")).unwrap();
        for file in ["index.js", "cli.js", "bundle/cli.js"] {
            fs::write(dist.join(file), "").unwrap();
        }
        let pi = PiRuntime {
            node: env::current_exe().unwrap(),
            cli: dist.join("bundle/cli.js"),
            sdk: dist.join("index.js"),
            claude_bridge: dist.join("absent"),
        };
        let runner = Runner::open_with_pi(&runtime, "tiller://app".into(), Some(pi)).unwrap();
        assert!(runner.app.engine.has_native_runtime());
        runner.start_queued().await;
        let mut launch = tokio::process::Command::new("/bin/sh");
        launch.args(["-c", "cat <&3"]);
        runner.app.engine.attach_provider_keys(&mut launch).unwrap();
        let output = launch.output().await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({"openrouter":"fixture-saved-key"})
        );
        assert_eq!(ensure(&runner.app).await, None);
        store.delete("openrouter").await.unwrap();
        NamedKeys::new(&runtime).delete("JIRA_TOKEN").await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_key_is_saved_listed_by_name_only_and_removed() {
        let root = env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let runtime = PathBuf::from(root).join("profile-routes");
        let pi = bundled_pi();
        let runner = Runner::open_with_pi(&runtime, "tiller://app".into(), Some(pi)).unwrap();
        let app = &runner.app;
        let mut headers = HeaderMap::new();
        headers.insert("origin", "tiller://app".parse().unwrap());
        let state = || extract::State(app.clone());
        let put = |id: &str, value: &str| {
            save_key(
                state(),
                Path(id.into()),
                headers.clone(),
                Json(KeyInput {
                    value: value.into(),
                }),
            )
        };
        let row = async |id: &str| {
            let Json(board) = list(state()).await.unwrap();
            assert!(
                !board.to_string().contains("sk-or-fixture"),
                "the list returned a key"
            );
            assert_eq!(board["problem"], Value::Null);
            board["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == id)
                .unwrap()
                .clone()
        };

        assert_eq!(row("openrouter").await["keyed"], false);
        assert_eq!(
            put("no-such-provider", "sk-or-fixture-1")
                .await
                .unwrap_err()
                .0,
            StatusCode::NOT_FOUND
        );
        // A subscription provider has no API key.
        assert_eq!(
            put("openai-codex", "sk-or-fixture-1").await.unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            put("openrouter", "two\nlines").await.unwrap_err().0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(row("openrouter").await["keyed"], false);
        assert!(
            save_key(
                state(),
                Path("openrouter".into()),
                HeaderMap::new(),
                Json(KeyInput {
                    value: "sk-or-fixture-1".into()
                })
            )
            .await
            .is_err(),
            "another origin saved a key"
        );

        let Json(saved) = put("openrouter", "sk-or-fixture-1").await.unwrap();
        assert_eq!(saved, json!({"id":"openrouter","keyed":true}));
        let now = row("openrouter").await;
        assert!(
            now["keyed"] == true && now["available"].as_u64().unwrap() > 0,
            "{now}"
        );
        assert_eq!(
            NamedKeys::providers(&runtime)
                .load("openrouter")
                .await
                .unwrap(),
            "sk-or-fixture-1"
        );

        let _ = delete_key(state(), Path("openrouter".into()), headers.clone())
            .await
            .unwrap();
        let now = row("openrouter").await;
        assert!(now["keyed"] == false && now["available"] == 0, "{now}");
        assert!(
            NamedKeys::providers(&runtime)
                .list()
                .await
                .unwrap()
                .is_empty()
        );
    }

    /// Locks the throwaway keyring of the isolated rig over its own session bus.
    fn lock_keyring() {
        let done = std::process::Command::new("gdbus")
            .args([
                "call",
                "--session",
                "-d",
                "org.freedesktop.secrets",
                "-o",
                "/org/freedesktop/secrets",
                "-m",
                "org.freedesktop.Secret.Service.Lock",
                "['/org/freedesktop/secrets/collection/login']",
            ])
            .output()
            .unwrap();
        assert!(done.status.success(), "the fixture keyring was not locked");
    }

    async fn provider(app: &Arc<App>, id: &str) -> (Value, Value) {
        let Json(board) = list(extract::State(app.clone())).await.unwrap();
        assert!(
            !board.to_string().contains("fixture-saved-key"),
            "the list returned a key"
        );
        let row = board["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
            .clone();
        (row, board["problem"].clone())
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_keyring_locked_while_running_is_shown_and_its_keys_stay_in_use() {
        let root = env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let runtime = PathBuf::from(root).join("profile-locked-later");
        fs::create_dir_all(&runtime).unwrap();
        NamedKeys::providers(&runtime)
            .save("openrouter", "fixture-saved-key")
            .await
            .unwrap();
        let runner =
            Runner::open_with_pi(&runtime, "tiller://app".into(), Some(bundled_pi())).unwrap();
        let (row, problem) = provider(&runner.app, "openrouter").await;
        assert_eq!(
            (&row["keyed"], &row["locked"], &problem),
            (&json!(true), &json!(false), &Value::Null),
            "control: unlocked"
        );

        lock_keyring();
        let (row, problem) = provider(&runner.app, "openrouter").await;
        assert_eq!(row["locked"], true);
        assert!(
            problem
                .as_str()
                .is_some_and(|text| text.contains("keyring"))
        );
        assert_eq!(
            runner.app.engine.keyed_providers(),
            ["openrouter"],
            "a key in memory stays in use"
        );
        let (other, _) = provider(&runner.app, "groq").await;
        assert_eq!(
            other["locked"], false,
            "a provider without a key is not called locked"
        );
    }

    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn a_keyring_already_locked_at_start_is_shown() {
        let root = env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let runtime = PathBuf::from(root).join("profile-locked-first");
        fs::create_dir_all(&runtime).unwrap();
        NamedKeys::providers(&runtime)
            .save("openrouter", "fixture-saved-key")
            .await
            .unwrap();
        lock_keyring();
        let runner =
            Runner::open_with_pi(&runtime, "tiller://app".into(), Some(bundled_pi())).unwrap();
        runner.start_queued().await;
        let (row, problem) = provider(&runner.app, "openrouter").await;
        assert_eq!(
            row["locked"], true,
            "Settings must say which provider has a key it cannot read"
        );
        assert!(
            problem
                .as_str()
                .is_some_and(|text| text.contains("keyring"))
        );
        assert!(
            runner.app.engine.keyed_providers().is_empty(),
            "no key was readable, so none may be in use"
        );
    }
}

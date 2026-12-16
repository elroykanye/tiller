//! Saved provider API keys: read from the system keyring into the engine, which hands them to each Pi launch.
use super::*;
use tiller_integrations::named_keys::NamedKeys;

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
    let (mut keys, mut unread) = (BTreeMap::new(), vec![]);
    for provider in store.list().await? {
        match store.load(&provider).await {
            Ok(key) => {
                keys.insert(provider, key);
            }
            Err(_) => unread.push(provider),
        }
    }
    if !keys.is_empty() {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}

#![cfg(windows)]

use std::{collections::BTreeMap, fs, path::PathBuf};
use tiller_providers::{Engine, PiRuntime};

#[tokio::test]
async fn provider_catalog_and_rpc_receive_framed_keys() {
    let directory = tempfile::tempdir().unwrap();
    let profile = directory.path().join("profile");
    let _profile_guard =
        tiller_native_sessions::windows_private_dir::ensure_tree(&profile).unwrap();
    let sdk_dir = directory.path().join("pi");
    fs::create_dir_all(sdk_dir.join("core")).unwrap();
    fs::write(sdk_dir.join("package.json"), r#"{"type":"module"}"#).unwrap();
    fs::write(
        sdk_dir.join("core/runtime-credentials.js"),
        r#"
      export class RuntimeCredentials {
        hasRuntimeApiKey() { return false; }
        async read() { return null; }
        async list() { return []; }
      }
    "#,
    )
    .unwrap();
    fs::write(sdk_dir.join("sdk.js"), r#"
      import {RuntimeCredentials} from './core/runtime-credentials.js';
      export class ModelRuntime {
        static async create() { return new ModelRuntime(); }
        async getAvailable() { return await new RuntimeCredentials().read('fixture') ? [{provider:'fixture'}] : []; }
        getProviders() { return [{id:'fixture',name:'Fixture',auth:{apiKey:{}}}]; }
        getModels() { return [{}]; }
      }
    "#).unwrap();
    fs::write(sdk_dir.join("cli.js"), r#"
      import {createInterface} from 'node:readline';
      import {RuntimeCredentials} from './core/runtime-credentials.js';
      for await (const line of createInterface({input:process.stdin})) {
        const request = JSON.parse(line);
        const models = [{provider:'openai-codex',id:'baseline'}];
        if (await new RuntimeCredentials().read('fixture')) models.push({provider:'fixture',id:'keyed'});
        process.stdout.write(JSON.stringify({type:'response',id:request.id,success:true,data:{models}})+'\n');
      }
    "#).unwrap();
    let node = PathBuf::from(std::env::var_os("NODE_EXE").expect("hosted Node executable"));
    let engine = Engine::new(
        profile.clone(),
        PathBuf::from("missing-claude"),
        sdk_dir.join("missing"),
    )
    .unwrap()
    .with_pi(PiRuntime {
        node: node.clone(),
        cli: sdk_dir.join("cli.js"),
        sdk: sdk_dir.join("sdk.js"),
        claude_bridge: sdk_dir.join("missing"),
    });
    let before = engine.pi_providers().await.unwrap();
    assert_eq!(before[0].available, 0);
    let mut keys = BTreeMap::from([("fixture".to_string(), "synthetic-key".to_string())]);
    for index in 0..7 {
        keys.insert(format!("other-{index}"), "x".repeat(7000));
    }
    let frame = serde_json::to_vec(&keys).unwrap();
    engine.set_provider_keys(keys).unwrap();
    let after = engine.pi_providers().await.unwrap();
    assert_eq!(after[0].available, 1);
    let models = match engine.subscription_models().await {
        Ok(models) => models,
        Err(problem) => {
            use tokio::io::AsyncWriteExt;
            let mut child = tokio::process::Command::new(node)
                .arg("--import")
                .arg(
                    url::Url::from_file_path(profile.join("provider-assets/provider-keys.mjs"))
                        .unwrap()
                        .as_str(),
                )
                .arg(sdk_dir.join("cli.js"))
                .env("WORKBENCH_PI_SDK", sdk_dir.join("sdk.js"))
                .env("TILLER_PROVIDER_KEYS_STDIN_BYTES", frame.len().to_string())
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let diagnostic = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                let mut input = child.stdin.take().unwrap();
                input.write_all(&frame).await.unwrap();
                input
                    .write_all(b"{\"type\":\"get_available_models\",\"id\":\"1\"}\n")
                    .await
                    .unwrap();
                drop(input);
                child.wait_with_output().await.unwrap()
            })
            .await
            .unwrap();
            panic!(
                "{problem}; fixture status {:?}, stderr {}",
                diagnostic.status,
                String::from_utf8_lossy(&diagnostic.stderr)
            );
        }
    };
    assert!(
        models
            .available
            .iter()
            .any(|item| item["provider"] == "fixture" && item["id"] == "keyed")
    );
}

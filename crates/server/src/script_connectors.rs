//! Desktop endpoints for script definitions and write-only system-keyring values.
use super::*;
use tiller_connectors::scripts::{Catalog, Script};
use tiller_integrations::named_keys::NamedKeys;

fn catalog(app: &App) -> Catalog {
    Catalog::at(app.connectors.root())
}
fn problem(reason: impl ToString) -> (StatusCode, Json<Value>) {
    error(StatusCode::BAD_REQUEST, reason.to_string())
}

pub(super) async fn scripts(State(app): State<Arc<App>>) -> ResultJson {
    Ok(Json(
        json!({"scripts":catalog(&app).list_all().map_err(problem)?}),
    ))
}
pub(super) async fn save_script(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(script): Json<Script>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.connector_update.lock().await;
    catalog(&app).save(script).map_err(problem)?;
    scripts(State(app.clone())).await
}
pub(super) async fn delete_script(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.connector_update.lock().await;
    if !catalog(&app).delete(&name).map_err(problem)? {
        return Err(error(StatusCode::NOT_FOUND, "Script connector not found."));
    }
    Ok(Json(json!({"name":name,"deleted":true})))
}
pub(super) async fn keys(State(app): State<Arc<App>>) -> ResultJson {
    let scripts = catalog(&app).list_all().map_err(problem)?;
    let names = NamedKeys::new(&app.runtime)
        .list()
        .await
        .map_err(|e| error(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let rows=names.into_iter().map(|name|json!({"usedBy":scripts.iter().filter(|script|script.keys.contains(&name)).map(|script|&script.name).collect::<Vec<_>>(),"name":name})).collect::<Vec<_>>();
    Ok(Json(json!({"keys":rows})))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct KeyInput {
    value: String,
}
pub(super) async fn save_key(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(input): Json<KeyInput>,
) -> ResultJson {
    origin(&app, &headers)?;
    NamedKeys::new(&app.runtime)
        .save(&name, &input.value)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    Ok(Json(json!({"name":name,"stored":true})))
}
pub(super) async fn delete_key(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> ResultJson {
    origin(&app, &headers)?;
    NamedKeys::new(&app.runtime)
        .delete(&name)
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e))?;
    Ok(Json(json!({"name":name,"deleted":true})))
}

pub(super) fn prepare(app: &App, args: &Value) -> Result<(Script, Value), String> {
    let name = args["name"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 48)
        .ok_or("Choose a script connector.")?;
    let arguments = args["arguments"]
        .as_array()
        .ok_or("Provide script arguments as a list.")?;
    if arguments.len() > 32
        || arguments.iter().any(|arg| {
            arg.as_str()
                .is_none_or(|s| s.len() > 2048 || s.contains('\0') || tiller_channel::private(s))
        })
    {
        return Err("Invalid script arguments.".into());
    }
    let script = catalog(app)
        .list_all()
        .map_err(|_| "Script catalog is unavailable.")?
        .into_iter()
        .find(|s| s.name == name)
        .ok_or("Script connector not found.")?;
    let pin = script.pin()?;
    Ok((script, json!({"pin":pin,"arguments":arguments})))
}

pub(super) fn list_for_pi(app: &App) -> Result<Value, String> {
    Ok(json!({"scripts": catalog(app).list_all().map_err(|_| "Script catalog is unavailable.")?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn script_endpoints_validate_and_persist_without_credentials() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let Json(initial) = scripts(State(app.clone())).await.unwrap();
        let built_in = initial["scripts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|script| script["name"] == "atlassian")
            .expect("the bundled Atlassian connector must be listed");
        assert_eq!(
            built_in["keys"],
            json!(["ATLASSIAN_SITE", "ATLASSIAN_EMAIL", "ATLASSIAN_API_TOKEN"])
        );
        assert_eq!(built_in["builtin"], true);
        assert!(built_in["command"].as_str().unwrap().contains(" -I "));
        let shadow = Script {
            name: "AtLaSsIaN".into(),
            command: "/usr/bin/true".into(),
            keys: vec![],
            builtin: false,
            unavailable: None,
        };
        assert!(
            save_script(State(app.clone()), headers.clone(), Json(shadow))
                .await
                .is_err()
        );
        let script = Script {
            name: "fixture".into(),
            command: "/usr/bin/true".into(),
            keys: vec!["JIRA_TOKEN".into()],
            builtin: false,
            unavailable: None,
        };
        let Json(saved) = save_script(State(app.clone()), headers.clone(), Json(script.clone()))
            .await
            .unwrap();
        assert_eq!(saved["scripts"][1]["name"], "fixture");
        assert_eq!(saved["scripts"][1]["keys"], json!(["JIRA_TOKEN"]));
        let mut bad = script;
        bad.keys = vec!["PATH".into()];
        assert!(
            save_script(State(app.clone()), headers.clone(), Json(bad))
                .await
                .is_err()
        );
        let _ = delete_script(State(app.clone()), Path("fixture".into()), headers)
            .await
            .unwrap();
        let Json(list) = scripts(State(app)).await.unwrap();
        assert_eq!(
            list["scripts"].as_array().unwrap().len(),
            1,
            "deleting a custom script must leave the immutable built-in"
        );
        assert_eq!(list["scripts"][0]["name"], "atlassian");
    }
    #[tokio::test]
    #[ignore = "requires an isolated system keyring"]
    async fn key_endpoints_return_names_and_usage_but_never_values() {
        let root = std::env::var_os("TILLER_ISOLATED_KEYRING_TEST")
            .expect("run under the isolated keyring rig");
        let profile = PathBuf::from(root).join("server-profile");
        let runner = Runner::open(&profile, "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let _ = save_script(
            State(app.clone()),
            headers.clone(),
            Json(Script {
                name: "jira".into(),
                command: "/usr/bin/true".into(),
                keys: vec!["JIRA_TOKEN".into()],
                builtin: false,
            unavailable: None,
            }),
        )
        .await
        .unwrap();
        let Json(saved) = save_key(
            State(app.clone()),
            Path("JIRA_TOKEN".into()),
            headers.clone(),
            Json(KeyInput {
                value: "fixture-value".into(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(saved, json!({"name":"JIRA_TOKEN","stored":true}));
        let Json(list) = keys(State(app.clone())).await.unwrap();
        assert_eq!(list["keys"][0]["usedBy"], json!(["jira"]));
        assert!(!list.to_string().contains("fixture-value"));
        let _ = delete_key(State(app.clone()), Path("JIRA_TOKEN".into()), headers)
            .await
            .unwrap();
        let Json(list) = keys(State(app)).await.unwrap();
        assert!(list["keys"].as_array().unwrap().is_empty());
    }
}

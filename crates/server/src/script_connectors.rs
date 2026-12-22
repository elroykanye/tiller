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
#[derive(Deserialize)]
pub(super) struct ScriptExpectation {
    current: Option<bool>,
    #[serde(rename = "default")]
    default_access: Option<bool>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum ScriptAccess {
    Default {
        enabled: bool,
        #[serde(default)]
        expected: Option<ScriptExpectation>,
    },
    Project {
        project: String,
        enabled: bool,
        #[serde(default)]
        expected: Option<ScriptExpectation>,
    },
    Inherit {
        project: String,
        #[serde(default)]
        expected: Option<ScriptExpectation>,
    },
}

pub(super) async fn script_access(
    State(app): State<Arc<App>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(action): Json<ScriptAccess>,
) -> ResultJson {
    origin(&app, &headers)?;
    let _guard = app.connector_update.lock().await;
    if !catalog(&app)
        .list_all()
        .map_err(problem)?
        .iter()
        .any(|script| script.name == name)
    {
        return Err(error(StatusCode::NOT_FOUND, "Script connector not found."));
    }
    let project = match &action {
        ScriptAccess::Project { project, .. } | ScriptAccess::Inherit { project, .. } => {
            Some(project)
        }
        _ => None,
    };
    if let Some(project) = project
        && !app
            .data
            .lock()
            .await
            .projects
            .iter()
            .any(|item| item.id == *project && !item.archived)
    {
        return Err(error(
            StatusCode::NOT_FOUND,
            "Open a project to change its script access.",
        ));
    }
    let mut settings = app.connectors.load().map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Could not read connector settings.",
        )
    })?;
    let expected = match &action {
        ScriptAccess::Default { expected, .. }
        | ScriptAccess::Project { expected, .. }
        | ScriptAccess::Inherit { expected, .. } => expected.as_ref(),
    };
    if let Some(expected) = expected {
        let current = match project {
            Some(project) => settings
                .project_scripts
                .get(project)
                .and_then(|entries| entries.get(&name)),
            None => settings.script_defaults.get(&name),
        };
        let inherited = project.and_then(|_| settings.script_defaults.get(&name));
        if current.copied() != expected.current || inherited.copied() != expected.default_access {
            return Err(error(
                StatusCode::CONFLICT,
                "Connector access changed elsewhere. Review the current setting before trying again.",
            ));
        }
    }
    match action {
        ScriptAccess::Default { enabled, .. } => {
            settings.script_defaults.insert(name, enabled);
        }
        ScriptAccess::Project {
            project, enabled, ..
        } => {
            settings
                .project_scripts
                .entry(project)
                .or_default()
                .insert(name, enabled);
        }
        ScriptAccess::Inherit { project, .. } => {
            if let Some(overrides) = settings.project_scripts.get_mut(&project) {
                overrides.remove(&name);
            }
        }
    }
    app.connectors.save(&settings).map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Could not save connector settings.",
        )
    })?;
    Ok(Json(json!({"saved":true})))
}

/// Whether an MCP server takes this saved key, as a variable or in a header.
fn names_key(server: &tiller_connectors::Server, key: &str) -> bool {
    let saved = serde_json::to_value(&server.transport).unwrap_or_default();
    let any = |field: &str, found: fn(&Value) -> Option<&str>| {
        saved[field]
            .as_object()
            .is_some_and(|refs| refs.values().any(|value| found(value) == Some(key)))
    };
    any("envKeyRefs", Value::as_str) || any("headerKeyRefs", |value| value["key"].as_str())
}
pub(super) async fn keys(State(app): State<Arc<App>>) -> ResultJson {
    let scripts = catalog(&app).list_all().map_err(problem)?;
    let names = NamedKeys::new(&app.runtime)
        .list()
        .await
        .map_err(|e| error(StatusCode::SERVICE_UNAVAILABLE, e))?;
    let servers = app.connectors.load().map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Could not read the MCP servers.",
        )
    })?;
    let rows = names
        .into_iter()
        .map(|name| {
            let mut used: Vec<&str> = scripts
                .iter()
                .filter(|script| script.keys.contains(&name))
                .map(|script| script.name.as_str())
                .collect();
            used.extend(
                servers
                    .servers
                    .values()
                    .filter(|server| names_key(server, &name))
                    .map(|server| server.name.as_str()),
            );
            json!({"usedBy":used,"name":name})
        })
        .collect::<Vec<_>>();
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
    let timeout = match args.get("timeout_seconds") {
        None => 300,
        Some(value) => value
            .as_u64()
            .filter(|seconds| (1..=600).contains(seconds))
            .ok_or("Choose a script timeout between 1 and 600 seconds.")?,
    };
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
    Ok((
        script,
        json!({"pin":pin,"arguments":arguments,"timeout_seconds":timeout}),
    ))
}

pub(super) fn list_for_pi(app: &App) -> Result<Value, String> {
    Ok(json!({"scripts": catalog(app).list_all().map_err(|_| "Script catalog is unavailable.")?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn script_access_defaults_and_project_overrides_are_persisted() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = Runner::open(runtime.path(), "tiller://app".into()).unwrap();
        let app = runner.app.clone();
        let folder = runtime.path().join("project");
        fs::create_dir(&folder).unwrap();
        app.data.lock().await.projects.push(
            serde_json::from_value(json!({"id":"p","name":"Project","root":folder})).unwrap(),
        );
        catalog(&app)
            .save(Script {
                name: "fixture".into(),
                command: "/usr/bin/true".into(),
                keys: vec![],
                builtin: false,
                unavailable: None,
            })
            .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(header::ORIGIN, "tiller://app".parse().unwrap());
        let change = |body: Value| {
            script_access(
                State(app.clone()),
                Path("fixture".into()),
                headers.clone(),
                Json(serde_json::from_value(body).unwrap()),
            )
        };
        assert!(
            change(json!({"action":"default","enabled":false}))
                .await
                .is_ok()
        );
        let stale_default = change(
            json!({"action":"default","enabled":true,"expected":{"current":null,"default":null}}),
        )
        .await;
        assert_eq!(stale_default.unwrap_err().0, StatusCode::CONFLICT);
        assert!(
            !app.connectors
                .load()
                .unwrap()
                .script_enabled("p", "fixture")
        );
        assert!(
            change(json!({"action":"project","project":"p","enabled":true}))
                .await
                .is_ok()
        );
        let stale_project = change(
            json!({"action":"inherit","project":"p","expected":{"current":true,"default":true}}),
        )
        .await;
        assert_eq!(stale_project.unwrap_err().0, StatusCode::CONFLICT);
        assert!(
            app.connectors
                .load()
                .unwrap()
                .script_enabled("p", "fixture")
        );
        assert!(
            app.connectors
                .load()
                .unwrap()
                .script_enabled("p", "fixture")
        );
        assert!(
            !app.connectors
                .load()
                .unwrap()
                .script_enabled("other", "fixture")
        );
        assert!(
            change(json!({"action":"inherit","project":"p"}))
                .await
                .is_ok()
        );
        assert!(
            !app.connectors
                .load()
                .unwrap()
                .script_enabled("p", "fixture")
        );
        assert!(
            change(json!({"action":"project","project":"missing","enabled":true}))
                .await
                .is_err()
        );
    }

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

    // Walk of 17 Dec: the Bitbucket server's own token read "Not used by any script", which invites removing it.
    #[test]
    fn a_key_an_mcp_server_takes_counts_as_used() {
        let server =
            |value: Value| serde_json::from_value::<tiller_connectors::Server>(value).unwrap();
        let local = server(
            json!({"name":"bitbucket","type":"stdio","command":"node","args":[],"envKeyRefs":{"ATLASSIAN_API_TOKEN":"BITBUCKET_API_TOKEN"}}),
        );
        assert!(
            names_key(&local, "BITBUCKET_API_TOKEN") && !names_key(&local, "ATLASSIAN_API_TOKEN")
        );
        let remote = server(
            json!({"name":"github","type":"http","url":"https://example.test/mcp","headerKeyRefs":{"Authorization":{"key":"GITHUB_TOKEN","prefix":"Bearer "}}}),
        );
        assert!(names_key(&remote, "GITHUB_TOKEN") && !names_key(&remote, "Bearer "));
    }
}

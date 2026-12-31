use serde_json::json;
use tiller_connectors::Server;

#[test]
fn mcp_key_references_round_trip_without_values() {
    let input = json!({"name":"fixture","type":"http","url":"https://example.invalid/mcp",
        "headerKeyRefs":{"Authorization":{"key":"ATLASSIAN_TOKEN","prefix":"Bearer "}}});
    let server: Server = serde_json::from_value(input.clone()).unwrap();
    server.validate().unwrap();
    assert_eq!(serde_json::to_value(server).unwrap(), input);
    let input = json!({"name":"fixture","type":"stdio","command":"/usr/bin/true","args":[],
        "envKeyRefs":{"JIRA_API_TOKEN":"ATLASSIAN_TOKEN"}});
    let server: Server = serde_json::from_value(input.clone()).unwrap();
    server.validate().unwrap();
    assert_eq!(serde_json::to_value(server).unwrap(), input);
}

#[test]
fn key_references_cannot_override_runtime_or_embed_a_literal_secret() {
    for input in [
        json!({"name":"bad","type":"http","url":"https://example.invalid/mcp",
            "headerKeyRefs":{"Authorization":{"key":"TOKEN","prefix":"literal-secret"}}}),
        json!({"name":"bad","type":"stdio","command":"/usr/bin/true","args":[],
            "envKeyRefs":{"PATH":"TOKEN"}}),
        json!({"name":"bad","type":"http","url":"https://example.invalid/mcp",
            "headerKeyRefs":{"Bad\nHeader":{"key":"TOKEN","prefix":""}}}),
    ] {
        let server: Server = serde_json::from_value(input).unwrap();
        assert!(server.validate().is_err());
    }
}

fn pi(name: &str, scope: &str) -> tiller_connectors::Server {
    serde_json::from_value(json!({"name":name,"type":"pi","project":"project-1","piName":name,"scope":scope,"kind":"http",
        "binding":"ab".repeat(32)})).unwrap()
}

#[test]
fn an_adopted_pi_server_is_a_bound_reference_and_stays_in_its_scope() {
    let mut catalog = tiller_connectors::Catalog::default();
    for server in [pi("local", "project"), pi("shared", "global")] {
        server.validate().unwrap();
        catalog.add(server).unwrap();
    }
    for project in ["project-1", "other"] {
        let grants = catalog.projects.entry(project.into()).or_default();
        for name in ["local", "shared"] {
            grants.insert(name.into(), vec!["read".into()]);
        }
    }
    let names = |project: &str| {
        catalog
            .session_config(project)
            .iter()
            .map(|s| s["name"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(names("project-1"), ["local", "shared"]);
    assert_eq!(names("other"), ["shared"]);
    let mut unbound = serde_json::to_value(pi("local", "project")).unwrap();
    unbound["binding"] = json!("");
    assert!(
        serde_json::from_value::<Server>(unbound)
            .unwrap()
            .validate()
            .is_err()
    );
}

#[test]
fn taking_trust_back_refuses_a_waiting_request_and_marks_only_that_projects_sessions() {
    let temp = tempfile::tempdir().unwrap();
    let store = tiller_connectors::Store::open(temp.path().join("connectors")).unwrap();
    let mut catalog = tiller_connectors::Catalog::default();
    catalog.add(pi("local", "project")).unwrap();
    catalog.add(pi("shared", "global")).unwrap();
    catalog
        .projects
        .entry("project-1".into())
        .or_default()
        .insert("local".into(), vec!["read".into()]);
    catalog
        .projects
        .entry("other".into())
        .or_default()
        .insert("shared".into(), vec!["read".into()]);
    store.save(&catalog).unwrap();
    let open = |project: &str| {
        let lease = store
            .session(
                &store.load().unwrap().session_config(project),
                project,
                "chat",
                "chat",
            )
            .unwrap();
        std::fs::write(
            lease.path().join("request.json"),
            json!({"nonce":"n","tool":"mcp__x","input":{}}).to_string(),
        )
        .unwrap();
        lease
    };
    let (ours, other) = (open("project-1"), open("other"));
    let id = |lease: &tempfile::TempDir| {
        lease
            .path()
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned()
    };
    store.revoke_project("project-1").unwrap();
    assert!(
        !store.decide(&id(&ours), "n", true).unwrap(),
        "approved after trust was taken back"
    );
    assert!(ours.path().join("revoked").exists());
    assert!(!other.path().join("revoked").exists());
    assert!(store.decide(&id(&other), "n", true).unwrap());
    // Trusting again starts clean: a new session can be approved, the old one still cannot.
    let fresh = open("project-1");
    assert!(store.decide(&id(&fresh), "n", true).unwrap());
    assert!(!store.decide(&id(&ours), "n", true).unwrap());
}

#[test]
fn the_adoption_key_is_private_random_and_kept() {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().unwrap();
    let store = tiller_connectors::Store::open(temp.path().join("connectors")).unwrap();
    store.ensure_adoption_key().unwrap();
    let path = store.root().join("pi-adoption.key");
    let key = std::fs::read_to_string(&path).unwrap();
    assert_eq!(key.len(), 64);
    #[cfg(unix)]
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    #[cfg(windows)]
    tiller_native_sessions::windows_private_dir::verify_private_file(&path).unwrap();
    store.ensure_adoption_key().unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), key);
}

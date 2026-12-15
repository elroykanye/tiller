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

#[test]
fn adopted_pi_server_stores_only_a_project_scoped_reference() {
    let input = json!({"name":"fixture","type":"pi","project":"project-1","piName":"fixture","scope":"global","kind":"http"});
    let server: Server = serde_json::from_value(input.clone()).unwrap();
    server.validate().unwrap();
    assert_eq!(serde_json::to_value(server).unwrap(), input);
    let mut catalog = tiller_connectors::Catalog::default();
    catalog.add(serde_json::from_value(input).unwrap()).unwrap();
    catalog.projects.entry("other".into()).or_default().insert("fixture".into(),vec!["read".into()]);
    assert!(catalog.session_config("other").is_empty());
}

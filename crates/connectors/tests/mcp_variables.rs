use serde_json::{Value, json};
use tiller_connectors::{Catalog, Server, variable_problem};

fn local(variables: Value) -> Server {
    serde_json::from_value(json!({"name":"fixture","type":"stdio","command":"/usr/bin/true","args":[],"variables":variables})).unwrap()
}

#[test]
fn variable_names_follow_the_shared_table() {
    let table: Value = serde_json::from_str(include_str!(
        "../../../tests/fixtures/mcp-variable-names.json"
    ))
    .unwrap();
    for name in table["allowed"].as_array().unwrap() {
        let name = name.as_str().unwrap();
        assert_eq!(variable_problem(name), None, "{name}");
        local(json!({name:null})).validate().unwrap();
    }
    for (name, reason) in table["refused"].as_object().unwrap() {
        assert_eq!(variable_problem(name), reason.as_str(), "{name:?}");
        assert!(local(json!({name:null})).validate().is_err(), "{name:?}");
    }
}

#[test]
fn a_secret_is_saved_by_name_only_and_a_plain_value_as_text() {
    let server = local(json!({"API_TOKEN":null,"PORT":"3000"}));
    server.validate().unwrap();
    assert_eq!(server.secret_variables(), ["API_TOKEN"]);
    let saved = serde_json::to_value(&server).unwrap();
    assert_eq!(saved["variables"], json!({"API_TOKEN":null,"PORT":"3000"}));
    let before = local(json!({}));
    assert!(
        serde_json::to_value(&before)
            .unwrap()
            .get("variables")
            .is_none(),
        "servers without variables keep their saved form"
    );
}

#[test]
fn plain_values_are_one_line_and_limited_and_a_name_is_declared_once() {
    for value in ["", "two\nlines", "nul\0", &"v".repeat(8193)] {
        assert!(
            local(json!({"PORT":value})).validate().is_err(),
            "{value:?}"
        );
    }
    let many: serde_json::Map<_, _> = (0..33).map(|n| (format!("V{n}"), Value::Null)).collect();
    assert!(local(Value::Object(many)).validate().is_err());
    let twice: Server = serde_json::from_value(
        json!({"name":"fixture","type":"stdio","command":"/usr/bin/true","args":[],
        "envKeyRefs":{"TOKEN":"SAVED"},"variables":{"TOKEN":null}}),
    )
    .unwrap();
    assert!(twice.validate().is_err());
}

// Declaring another variable changes what an approval is checked against; a new secret value does not.
#[test]
fn the_names_are_part_of_what_an_approval_is_checked_against() {
    let config = |variables: Value| {
        let mut catalog = Catalog::default();
        catalog.add(local(variables)).unwrap();
        catalog
            .projects
            .entry("p".into())
            .or_default()
            .insert("fixture".into(), vec!["read".into()]);
        catalog.session_config("p")
    };
    assert_ne!(
        config(json!({"A":null})),
        config(json!({"A":null,"B":null}))
    );
    assert_eq!(config(json!({"A":null})), config(json!({"A":null})));
}

use std::collections::BTreeMap;
use tiller_teams::{Action, Authority, Rules};

#[test]
fn fixed_boundaries_hold_even_for_manager_defaults() {
    for action in [Action::Live, Action::Msg, Action::Secret] {
        let mut supplied = BTreeMap::new();
        supplied.insert(action, Authority::Manager);
        assert!(Rules::new(supplied).is_err());
    }
    assert_eq!(Rules::default().authority(Action::Secret), Authority::Never);
    assert_eq!(Rules::default().authority(Action::Next), Authority::Manager);
    assert_eq!(Rules::default().authority(Action::Merge), Authority::Ask);
}

#[test]
fn operator_can_narrow_live_permissions_but_cannot_approve_secret_reads() {
    let rules = Rules::new([(Action::Live, Authority::Never)].into()).unwrap();
    assert_eq!(rules.authority(Action::Live), Authority::Never);
    assert!(Rules::new([(Action::Secret, Authority::Ask)].into()).is_err());
}

#[test]
fn docker_lane_requires_a_content_addressed_local_image() {
    let base = serde_json::json!({"name":"container","scope":"","model":{"provider":"openai-codex","id":"m"},
        "environment":"docker","mode":"ask_edits","dailyTokens":2000,"deadline":null,"showStatus":true});
    for image in [
        None,
        Some("ubuntu:latest".to_string()),
        Some(format!("sha256:{}", "z".repeat(64))),
    ] {
        let mut spec = base.clone();
        spec["dockerImage"] = serde_json::json!(image);
        assert!(
            serde_json::from_value::<tiller_teams::LaneSpec>(spec)
                .unwrap()
                .validate()
                .is_err()
        );
    }
    let mut valid = base;
    valid["dockerImage"] = serde_json::json!(format!("sha256:{}", "a".repeat(64)));
    assert!(
        serde_json::from_value::<tiller_teams::LaneSpec>(valid)
            .unwrap()
            .validate()
            .is_ok()
    );
}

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

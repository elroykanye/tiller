use tiller_integrations::Tool;

#[test]
fn catalog_includes_github_and_grows_beyond_original_services() {
    assert!(Tool::ALL.contains(&Tool::GitHub));
    assert!(Tool::ALL.contains(&Tool::Calendar));
    assert!(Tool::ALL.contains(&Tool::Linear));
    assert_eq!(Tool::ALL.len(), 6);
}

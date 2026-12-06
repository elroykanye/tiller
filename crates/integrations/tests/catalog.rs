use tiller_integrations::Tool;

#[test]
fn catalog_includes_github_and_grows_beyond_original_services() {
    assert!(Tool::ALL.contains(&Tool::GitHub));
    assert!(Tool::ALL.contains(&Tool::Calendar));
    assert!(Tool::ALL.contains(&Tool::Linear));
    for service in [
        Tool::Figma,
        Tool::Confluence,
        Tool::Bitbucket,
        Tool::Gmail,
        Tool::Slack,
        Tool::Jira,
    ] {
        assert!(Tool::ALL.contains(&service));
    }
}

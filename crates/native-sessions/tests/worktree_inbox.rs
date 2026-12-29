use tempfile::tempdir;
use tiller_native_sessions::Registry;

#[test]
fn worktree_inboxes_only_include_direct_relationships() {
    let profile = tempdir().unwrap();
    let project = tempdir().unwrap();
    let other = tempdir().unwrap();
    let third = tempdir().unwrap();
    let registry = Registry::at(&profile.path().join("tiller-profile"));
    let manager = registry.create(project.path()).unwrap();
    let child = registry.create(other.path()).unwrap();
    let sibling = registry.create(third.path()).unwrap();
    let unrelated = registry.create(third.path()).unwrap();
    registry.link_worktree(&child.id, &manager.id).unwrap();
    registry.link_worktree(&sibling.id, &manager.id).unwrap();
    let members = |cwd| {
        registry
            .inbox_sessions(cwd)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect::<Vec<_>>()
    };
    assert_eq!(members(project.path()).len(), 3);
    assert!(!members(project.path()).contains(&unrelated.id));
    assert_eq!(members(other.path()).len(), 2);
    assert!(!members(other.path()).contains(&sibling.id));
}

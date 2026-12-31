use serde_json::json;
use std::fs;
use tempfile::tempdir;
use tiller_native_sessions::Registry;

#[test]
fn cross_project_inheritance_requires_an_exact_grant_without_tool_access() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let target = tempdir().unwrap();
    let registry = Registry::at(&profile.path().join("tiller-profile"));
    let parent = registry.create(source.path()).unwrap();
    let child = registry.create(target.path()).unwrap();
    let source_dir = registry.directory(&parent.id).unwrap();
    fs::write(source_dir.join(format!("fixture_{}.jsonl",parent.id)),format!("{}\n{}\n",
        json!({"type":"session","id":parent.id,"cwd":parent.cwd}),
        json!({"type":"message","id":"entry-one","parentId":null,"message":{"role":"user","content":"hello"}}))).unwrap();
    let child_dir = registry.directory(&child.id).unwrap();
    fs::write(
        child_dir.join("session.json"),
        json!({"version":1,"id":child.id,"cwd":child.cwd,
        "origin":{"session":parent.id,"entry":"entry-one"}})
        .to_string(),
    )
    .unwrap();
    assert!(registry.inherited_entries(&child.id).is_err());
    registry
        .grant_cross_project_origin(&child.id, &parent.id)
        .unwrap();
    assert_eq!(
        registry
            .inherited_entries(&child.id)
            .unwrap()
            .get("entry-one"),
        Some(&parent.id)
    );
    assert!(!registry.worktree_peers(&child.id, &parent.id));
    assert!(
        !registry
            .inbox_sessions(target.path())
            .unwrap()
            .iter()
            .any(|session| session.id == parent.id)
    );
    let grant = child_dir.join("cross-project-origin.json");
    fs::write(&grant,json!({"version":1,"parent":parent.id,"entry":"other","source":parent.cwd,"target":child.cwd}).to_string()).unwrap();
    assert!(registry.inherited_entries(&child.id).is_err());
}

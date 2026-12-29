//! Match a native session owner to the process authenticated by its transport.
use serde_json::Value;

pub(super) fn matches(owner: &Value, pid: i32, epoch: &str, start: Option<&str>) -> bool {
    owner["pid"] == pid
        && owner["epoch"] == epoch
        && start.is_none_or(|expected| owner["process_start"].as_str() == Some(expected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn refuses_stale_processes_and_writer_epochs() {
        let owner = json!({"pid":42,"epoch":"current","process_start":"windows:100"});
        assert!(matches(&owner, 42, "current", Some("windows:100")));
        assert!(!matches(&owner, 42, "current", Some("windows:101")));
        assert!(!matches(&owner, 43, "current", Some("windows:100")));
        assert!(!matches(&owner, 42, "older", Some("windows:100")));
        assert!(!matches(
            &json!({"pid":42,"epoch":"current"}),
            42,
            "current",
            Some("windows:100")
        ));
        assert!(matches(&owner, 42, "current", None));
    }
}

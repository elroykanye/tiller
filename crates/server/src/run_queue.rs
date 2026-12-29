use std::collections::{HashMap, HashSet};
use tiller_core::Workbench;

pub const MAX_WORKERS: usize = 4;
pub const MAX_QUEUED: usize = 64;

pub fn working(status: &str) -> bool {
    matches!(status, "Running" | "Checking" | "Delivering")
}

pub fn order(data: &Workbench, project: Option<&str>) -> Result<u64, &'static str> {
    if project.is_some_and(|id| {
        !data
            .projects
            .iter()
            .any(|entry| entry.id == id && !entry.archived)
    }) {
        return Err("Open an active project before queuing a run.");
    }
    if data
        .runs
        .iter()
        .filter(|run| run.status == "Queued")
        .count()
        >= MAX_QUEUED
    {
        return Err(
            "The workspace run queue is full. Wait for a run to start or cancel a queued run.",
        );
    }
    data.runs
        .iter()
        .filter_map(|run| run.queue_order)
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .ok_or("Could not assign a place in the run queue.")
}

pub fn dispatchable<'a>(
    data: &Workbench,
    running: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
) -> Vec<String> {
    dispatchable_if(data, running, |_| true)
}

pub fn dispatchable_if<'a>(
    data: &Workbench,
    running: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
    eligible: impl Fn(&tiller_core::Run) -> bool,
) -> Vec<String> {
    let mut occupied = HashMap::new();
    let mut active = HashSet::new();
    for (id, project) in running {
        active.insert(id);
        *occupied.entry(project).or_insert(0usize) += 1;
    }
    let mut occupied_chats: HashSet<&str> = data
        .runs
        .iter()
        .filter(|run| working(&run.status) || active.contains(run.id.as_str()))
        .map(|run| run.chat_id.as_str())
        .collect();
    let available = MAX_WORKERS.saturating_sub(active.len());
    if available == 0 {
        return Vec::new();
    }
    let capacities: HashMap<_, _> = data
        .projects
        .iter()
        .filter(|project| !project.archived)
        .map(|project| (project.id.as_str(), project.run_limit.clamp(1, MAX_WORKERS)))
        .collect();
    let mut queued: Vec<_> = data
        .runs
        .iter()
        .filter(|run| {
            run.status == "Queued"
                && !active.contains(run.id.as_str())
                && eligible(run)
                && !data
                    .runs
                    .iter()
                    .any(|other| other.chat_id == run.chat_id && other.cleanup_unknown)
                && !data.chats.iter().any(|chat| {
                    chat.id == run.chat_id && (chat.busy || chat.pending_attempt.is_some())
                })
        })
        .collect();
    queued.sort_by_key(|run| run.queue_order.unwrap_or(u64::MAX));
    let mut result = Vec::new();
    for run in queued {
        if occupied_chats.contains(run.chat_id.as_str()) {
            continue;
        }
        let project = run.project_id.as_deref();
        let limit = match project {
            None => 1,
            Some(id) => {
                let Some(limit) = capacities.get(id) else {
                    continue;
                };
                *limit
            }
        };
        let count = occupied.entry(project).or_default();
        if *count < limit {
            result.push(run.id.clone());
            occupied_chats.insert(run.chat_id.as_str());
            *count += 1;
            if result.len() == available {
                break;
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiller_core::{Project, Run, Workbench};

    #[test]
    fn cancelled_worker_holds_a_workspace_slot_until_joined() {
        let data = Workbench {
            runs: vec![Run {
                id: "waiting".into(),
                status: "Queued".into(),
                queue_order: Some(1),
                ..Run::default()
            }],
            ..Workbench::default()
        };
        let occupied = [
            ("a", Some("first")),
            ("b", Some("first")),
            ("c", Some("second")),
            ("cancelling", None),
        ];
        assert!(dispatchable(&data, occupied).is_empty());
        assert_eq!(
            dispatchable(&data, occupied.into_iter().take(3)),
            ["waiting"]
        );
    }

    #[test]
    fn queued_admission_is_bounded_and_orders_survive_completed_runs() {
        let mut data = Workbench {
            runs: (1..=MAX_QUEUED as u64)
                .map(|queue_order| Run {
                    status: "Queued".into(),
                    queue_order: Some(queue_order),
                    ..Run::default()
                })
                .collect(),
            ..Workbench::default()
        };
        assert!(order(&data, None).is_err());
        data.runs.last_mut().unwrap().status = "Completed".into();
        assert_eq!(order(&data, None).unwrap(), MAX_QUEUED as u64 + 1);
        assert!(order(&data, Some("missing")).is_err());
    }

    #[test]
    fn dispatch_is_fifo_without_blocking_other_projects() {
        let project = |id: &str, run_limit| Project {
            extra_roots: Vec::new(),
            version_reservations: Vec::new(),
            id: id.into(),
            name: id.into(),
            root: format!("/tmp/{id}"),
            check: String::new(),
            backup_folder: None,
            verification_setup: String::new(),
            verification_runtimes: Default::default(),
            routing: Default::default(),
            archived: false,
            run_limit,
        };
        let queued = |id: &str, project: &str, order| Run {
            id: id.into(),
            chat_id: id.into(),
            project_id: Some(project.into()),
            status: "Queued".into(),
            queue_order: Some(order),
            ..Run::default()
        };
        let data = Workbench {
            projects: vec![project("a", 1), project("b", 2), project("c", 2)],
            runs: vec![
                queued("last", "b", 4),
                queued("blocked", "a", 1),
                queued("first", "b", 2),
                queued("other", "c", 3),
            ],
            ..Workbench::default()
        };
        assert_eq!(
            dispatchable(&data, [("active", Some("a"))]),
            ["first", "other", "last"]
        );
        assert_eq!(
            dispatchable(
                &data,
                [
                    ("blocked", Some("a")),
                    ("first", Some("b")),
                    ("other", Some("c")),
                    ("last", Some("b"))
                ]
            ),
            Vec::<String>::new()
        );
        assert_eq!(
            dispatchable(&data, std::iter::empty()),
            ["blocked", "first", "other", "last"]
        );
        let mut same_chat = data.clone();
        same_chat
            .runs
            .iter_mut()
            .find(|run| run.id == "last")
            .unwrap()
            .chat_id = "first".into();
        assert_eq!(
            dispatchable(&same_chat, std::iter::empty()),
            ["blocked", "first", "other"]
        );
    }
}

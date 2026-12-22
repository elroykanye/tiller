use super::{App, ResultJson, origin};
use axum::{Json, extract::State, http::HeaderMap};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::watch;
use uuid::Uuid;

const MAX_REVISIONS: usize = 64;
const MAX_BYTES: usize = 3 * 1024 * 1024;
const COLLECTIONS: [&str; 3] = ["projects", "chats", "runs"];

#[derive(Clone, Deserialize, Serialize)]
struct Cursor {
    epoch: String,
    revision: u64,
}

#[derive(Default, Serialize)]
struct EntityEdit {
    id: String,
    #[serde(skip_serializing_if = "Map::is_empty")]
    set: Map<String, Value>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    splice: BTreeMap<String, ArrayChange>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    remove: Vec<String>,
}

#[derive(Serialize)]
struct ArrayChange {
    offset: usize,
    delete_count: usize,
    items: Vec<Value>,
}

#[derive(Default, Serialize)]
struct CollectionChange {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    create: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    edit: Vec<EntityEdit>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    remove: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<Vec<String>>,
}

fn ids(values: &[Value]) -> Vec<&str> {
    values
        .iter()
        .map(|value| value["id"].as_str().expect("workspace entity ID"))
        .collect()
}

fn differences(previous: &Value, current: &Value) -> BTreeMap<&'static str, CollectionChange> {
    let mut changes = BTreeMap::new();
    for name in COLLECTIONS {
        let previous = previous[name].as_array().expect("workspace collection");
        let current = current[name].as_array().expect("workspace collection");
        let before = ids(previous);
        let after = ids(current);
        let old: HashMap<_, _> = before.iter().copied().zip(previous).collect();
        let new: HashMap<_, _> = after.iter().copied().zip(current).collect();
        let mut change = CollectionChange::default();
        for (id, row) in after.iter().copied().zip(current) {
            if let Some(prior) = old.get(id) {
                if let Some(edit) = edit_entity(id, prior, row) {
                    change.edit.push(edit);
                }
            } else {
                change.create.push(row.clone());
            }
        }
        for id in before.iter().copied().filter(|id| !new.contains_key(id)) {
            change.remove.push(id.into());
        }
        if before != after {
            change.order = Some(after.into_iter().map(str::to_owned).collect());
        }
        if !change.create.is_empty()
            || !change.edit.is_empty()
            || !change.remove.is_empty()
            || change.order.is_some()
        {
            changes.insert(name, change);
        }
    }
    changes
}

fn edit_entity(id: &str, previous: &Value, current: &Value) -> Option<EntityEdit> {
    let previous = previous.as_object().expect("workspace entity");
    let current = current.as_object().expect("workspace entity");
    let mut edit = EntityEdit {
        id: id.into(),
        ..EntityEdit::default()
    };
    for (key, value) in current {
        let prior = previous.get(key);
        if let (Some(before), Some(after)) = (prior.and_then(Value::as_array), value.as_array()) {
            if let Some(change) = array_change(before, after) {
                edit.splice.insert(key.clone(), change);
            }
        } else if prior != Some(value) {
            edit.set.insert(key.clone(), value.clone());
        }
    }
    for key in previous.keys().filter(|key| !current.contains_key(*key)) {
        edit.remove.push(key.clone());
    }
    (!edit.set.is_empty() || !edit.splice.is_empty() || !edit.remove.is_empty()).then_some(edit)
}

fn array_change(before: &[Value], after: &[Value]) -> Option<ArrayChange> {
    let offset = before
        .iter()
        .zip(after)
        .take_while(|(old, new)| old == new)
        .count();
    if offset == before.len() && offset == after.len() {
        return None;
    }
    let suffix = before[offset..]
        .iter()
        .rev()
        .zip(after[offset..].iter().rev())
        .take_while(|(old, new)| old == new)
        .count();
    Some(ArrayChange {
        offset,
        delete_count: before.len() - offset - suffix,
        items: after[offset..after.len() - suffix].to_vec(),
    })
}

struct Journal {
    latest: Value,
    cursor: Cursor,
    patches: VecDeque<(u64, Value, usize)>,
    bytes: usize,
}

impl Journal {
    fn reply(&self, cursor: Option<&Cursor>) -> Value {
        if let Some(cursor) = cursor
            && cursor.epoch == self.cursor.epoch
            && cursor.revision <= self.cursor.revision
            && cursor.revision
                >= self
                    .patches
                    .front()
                    .map_or(self.cursor.revision, |(first, _, _)| first - 1)
        {
            let changes = self
                .patches
                .iter()
                .filter(|(revision, _, _)| *revision > cursor.revision)
                .map(|(_, patch, _)| patch)
                .collect::<Vec<_>>();
            return json!({"cursor": self.cursor,"changes": changes});
        }
        json!({"cursor":self.cursor,"snapshot":self.latest})
    }
}

pub(super) struct WorkspaceSync {
    ledger: Option<std::path::PathBuf>,
    journal: Mutex<Journal>,
    changes: watch::Sender<u64>,
}

impl WorkspaceSync {
    pub(super) fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }
    pub fn new(initial: Value) -> Self {
        let (changes, _) = watch::channel(0);
        Self {
            ledger: None,
            journal: Mutex::new(Journal {
                latest: initial,
                cursor: Cursor {
                    epoch: Uuid::new_v4().to_string(),
                    revision: 0,
                },
                patches: VecDeque::new(),
                bytes: 0,
            }),
            changes,
        }
    }

    pub fn with_ledger(mut self, root: std::path::PathBuf) -> Self {
        self.ledger = Some(root);
        self
    }

    pub fn record(&self, snapshot: Value) {
        let mut journal = self
            .journal
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let patch = differences(&journal.latest, &snapshot);
        if patch.is_empty() {
            return;
        }
        if let Some(root) = self.ledger.as_deref() {
            let at = super::evidence_now();
            let mut rows = Vec::new();
            for (entity, changes) in &patch {
                for row in &changes.create {
                    rows.push(json!({"at":at,"entity":entity,"id":row["id"],"action":"created"}));
                }
                for edit in &changes.edit {
                    let fields: Vec<_> = edit
                        .set
                        .keys()
                        .chain(edit.splice.keys())
                        .chain(&edit.remove)
                        .collect();
                    rows.push(json!({"at":at,"entity":entity,"id":edit.id,"action":"updated","fields":fields}));
                }
                for id in &changes.remove {
                    rows.push(json!({"at":at,"entity":entity,"id":id,"action":"removed"}));
                }
            }
            for row in &mut rows {
                let collection = row["entity"].as_str().unwrap_or("");
                let id = row["id"].as_str().unwrap_or("");
                let source = if row["action"] == "removed" {
                    &journal.latest
                } else {
                    &snapshot
                };
                if let Some(item) = source[collection]
                    .as_array()
                    .and_then(|items| items.iter().find(|i| i["id"] == id))
                {
                    let project = if collection == "projects" {
                        item["id"].clone()
                    } else {
                        item["project_id"].clone()
                    };
                    let chat = if collection == "chats" {
                        item["id"].clone()
                    } else {
                        item["chat_id"].clone()
                    };
                    row["project"] = project;
                    row["chat"] = chat;
                }
            }
            if let Err(e) = super::ledger::append(root, &rows) {
                eprintln!("Tiller could not append workspace activity: {e}");
            }
        }
        journal.latest = snapshot;
        journal.cursor.revision += 1;
        let revision = journal.cursor.revision;
        let patch = json!(patch);
        let bytes = serde_json::to_vec(&patch)
            .expect("workspace patch is JSON")
            .len();
        journal.patches.push_back((revision, patch, bytes));
        journal.bytes += bytes;
        while journal.patches.len() > MAX_REVISIONS || journal.bytes > MAX_BYTES {
            let (_, _, removed) = journal
                .patches
                .pop_front()
                .expect("retained patches have weight");
            journal.bytes -= removed;
        }
        self.changes.send_replace(revision);
    }

    async fn next(&self, cursor: Option<&Cursor>, wait: Duration) -> Value {
        let mut changes = self.changes.subscribe();
        if !wait.is_zero() {
            let current = {
                let journal = self
                    .journal
                    .lock()
                    .unwrap_or_else(|error| error.into_inner());
                cursor.is_some_and(|cursor| {
                    cursor.epoch == journal.cursor.epoch
                        && cursor.revision == journal.cursor.revision
                })
            };
            if current {
                let _ = tokio::time::timeout(wait, changes.changed()).await;
            }
        }
        let journal = self
            .journal
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        journal.reply(cursor)
    }
}

#[derive(Deserialize)]
pub(super) struct ChangeRequest {
    cursor: Option<Cursor>,
    #[serde(default)]
    wait_ms: u64,
}

pub(super) async fn feed(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<ChangeRequest>,
) -> ResultJson {
    origin(&app, &headers)?;
    Ok(Json(
        app.workspace_sync
            .next(
                input.cursor.as_ref(),
                Duration::from_millis(input.wait_ms.min(12_000)),
            )
            .await,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(title: &str, messages: &[&str], busy: bool) -> Value {
        let mut chat = json!({"id":"chat","title":title,"messages":messages});
        if busy {
            chat["retry_message"] = json!(0);
        }
        json!({"chats":[chat,{"id":"another","messages":["unrelated history"]}],"projects":[],"runs":[]})
    }

    #[tokio::test]
    async fn waits_without_resending_and_wakes_with_only_changed_fields() {
        let source = sample("Before", &["old", "keep", "tail"], true);
        let sync = WorkspaceSync::new(source.clone());
        let initial = sync.next(None, Duration::ZERO).await;
        assert_eq!(initial["snapshot"], source);
        let cursor: Cursor = serde_json::from_value(initial["cursor"].clone()).unwrap();
        let idle = sync.next(Some(&cursor), Duration::from_millis(5)).await;
        assert_eq!(idle["changes"], json!([]));
        assert!(idle.get("snapshot").is_none());

        let waiter = sync.next(Some(&cursor), Duration::from_secs(2));
        let mutation = async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            sync.record(sample("After", &["old", "replace", "tail"], false));
        };
        let (reply, _) = tokio::join!(waiter, mutation);
        assert_eq!(reply["cursor"]["revision"], 1);
        assert_eq!(
            reply["changes"][0]["chats"]["edit"],
            json!([{
                "id":"chat","set":{"title":"After"},"remove":["retry_message"],
                "splice":{"messages":{"offset":1,"delete_count":1,"items":["replace"]}},
            }])
        );
        assert!(!reply.to_string().contains("unrelated history"));
    }

    #[tokio::test]
    async fn resets_expired_and_foreign_cursors_and_keeps_project_order() {
        let initial = json!({"chats":[],"runs":[],"projects":[{"id":"a"},{"id":"b"}]});
        let sync = WorkspaceSync::new(initial);
        let first = sync.next(None, Duration::ZERO).await;
        let old: Cursor = serde_json::from_value(first["cursor"].clone()).unwrap();
        sync.record(json!({"chats":[],"runs":[],"projects":[{"id":"b"},{"id":"a"}]}));
        let change = sync.next(Some(&old), Duration::ZERO).await;
        assert_eq!(change["changes"][0]["projects"], json!({"order":["b","a"]}));
        for value in 0..=MAX_REVISIONS {
            sync.record(sample(&value.to_string(), &[], false));
        }
        let reset = sync.next(Some(&old), Duration::ZERO).await;
        assert_eq!(
            reset["snapshot"]["chats"][0]["title"],
            MAX_REVISIONS.to_string()
        );
        let foreign = Cursor {
            epoch: "different-process".into(),
            revision: 0,
        };
        assert_eq!(sync.next(Some(&foreign), Duration::ZERO).await, reset);
    }

    #[tokio::test]
    async fn a_failed_state_write_is_never_advertised() {
        use crate::{Runner, new_chat, persist};
        let workspace = tempfile::tempdir().unwrap();
        let runner = Runner::open(workspace.path(), "http://127.0.0.1:8790".into()).unwrap();
        let sync = &runner.app.workspace_sync;
        let initial = sync.next(None, Duration::ZERO).await;
        let cursor: Cursor = serde_json::from_value(initial["cursor"].clone()).unwrap();
        std::fs::remove_file(&runner.app.file).unwrap();
        std::fs::create_dir(&runner.app.file).unwrap();
        let mut data = runner.app.data.lock().await;
        data.chats.push(new_chat("unwritten".into(), None));
        assert!(persist(&runner.app, &mut data).is_err());
        drop(data);
        let unchanged = sync.next(Some(&cursor), Duration::ZERO).await;
        assert_eq!(initial["cursor"], unchanged["cursor"]);
        assert_eq!(unchanged["changes"], json!([]));
    }
}

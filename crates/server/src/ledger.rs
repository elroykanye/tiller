//! Local, content-free activity history. No prompts, tool input, or command output are copied.
use super::*;
use std::io::{BufRead, BufReader, Seek, SeekFrom, Write};
use std::os::unix::fs::OpenOptionsExt;

pub(super) fn append(root: &FsPath, records: &[Value]) -> io::Result<()> {
    if records.is_empty() {
        return Ok(());
    }
    let mut file = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .open(root.join("activity.jsonl"))?;
    file.lock()?;
    let mut batch = Vec::new();
    for record in records {
        serde_json::to_writer(&mut batch, record)?;
        batch.push(b'\n');
    }
    file.write_all(&batch)?;
    file.sync_data()
}

/// Export only events bound to the selected project or one of its Pi chats.
pub(super) fn project_records(
    root: &FsPath,
    project: &str,
    chats: &HashSet<String>,
) -> io::Result<Vec<Value>> {
    let file = match fs::File::open(root.join("activity.jsonl")) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    file.lock_shared()?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    let mut rows = Vec::new();
    let mut bytes = 0usize;
    loop {
        line.clear();
        let count = reader.read_line(&mut line)?;
        if count == 0 {
            break;
        }
        if !line.ends_with('\n') {
            return Err(io::Error::other("Activity ledger has an incomplete entry"));
        }
        let row: Value = serde_json::from_str(&line)?;
        let belongs = match row["project"].as_str() {
            Some(id) => id == project,
            None => row["chat"].as_str().is_some_and(|id| chats.contains(id)),
        };
        if belongs {
            bytes = bytes.saturating_add(count);
            if bytes > 50 * 1024 * 1024 {
                return Err(io::Error::other(
                    "Project activity exceeds the sync size limit",
                ));
            }
            rows.push(row);
        }
    }
    Ok(rows)
}

#[derive(Deserialize)]
pub(super) struct Page {
    before: Option<u64>,
    q: Option<String>,
    entity: Option<String>,
    project: Option<String>,
    chat: Option<String>,
}

fn indexed_page(
    root: &FsPath,
    page: Page,
    chat_ids: &[&String],
    matching_runs: &[String],
    matching_chats: &[String],
) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
    use rusqlite::{Connection, TransactionBehavior, params};
    let mut file = match fs::File::open(root.join("activity.jsonl")) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({"entries":[],"before":null}));
        }
        Err(e) => return Err(e.into()),
    };
    file.lock_shared()?;
    let mut db = Connection::open(root.join("activity-index.sqlite3"))?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS activity(offset INTEGER PRIMARY KEY,entity TEXT,project TEXT,chat TEXT,record TEXT NOT NULL); CREATE INDEX IF NOT EXISTS activity_by_project ON activity(project,offset); CREATE INDEX IF NOT EXISTS activity_by_chat ON activity(chat,offset); CREATE INDEX IF NOT EXISTS activity_by_entity ON activity(entity,offset); CREATE TABLE IF NOT EXISTS progress(id INTEGER PRIMARY KEY,offset INTEGER NOT NULL);")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut offset: u64 =
        tx.query_row("SELECT COALESCE(MAX(offset),0) FROM progress", [], |r| {
            r.get(0)
        })?;
    if file.metadata()?.len() < offset {
        tx.execute("DELETE FROM activity", [])?;
        offset = 0;
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    {
        let mut insert = tx.prepare("INSERT OR REPLACE INTO activity VALUES (?1,?2,?3,?4,?5)")?;
        loop {
            line.clear();
            let bytes = reader.read_line(&mut line)?;
            if bytes == 0 || !line.ends_with('\n') {
                break;
            }
            if let Ok(row) = serde_json::from_str::<Value>(&line) {
                insert.execute(params![
                    offset,
                    row["entity"].as_str(),
                    row["project"].as_str(),
                    row["chat"].as_str(),
                    line.trim_end()
                ])?;
            }
            offset += bytes as u64;
        }
    }
    tx.execute("INSERT OR REPLACE INTO progress VALUES (1,?1)", [offset])?;
    tx.commit()?;
    drop(reader);
    let mut query=db.prepare("SELECT offset,record FROM activity WHERE offset < ?1 AND (?2 IS NULL OR entity=?2) AND (?3 IS NULL OR project=?3 OR (project IS NULL AND chat IN (SELECT value FROM json_each(?6)))) AND (?4 IS NULL OR chat=?4) AND (?5 IS NULL OR instr(lower(record), lower(?5))>0 OR (entity='runs' AND json_extract(record,'$.id') IN (SELECT value FROM json_each(?7))) OR chat IN (SELECT value FROM json_each(?8))) ORDER BY offset DESC LIMIT 101")?;
    let mut rows = query.query(params![
        page.before.unwrap_or(i64::MAX as u64).min(i64::MAX as u64),
        page.entity,
        page.project,
        page.chat,
        page.q,
        serde_json::to_string(chat_ids)?,
        serde_json::to_string(matching_runs)?,
        serde_json::to_string(matching_chats)?
    ])?;
    let mut entries = Vec::new();
    let mut before = None;
    let mut more = false;
    while let Some(row) = rows.next()? {
        if entries.len() == 100 {
            more = true;
            break;
        }
        before = Some(row.get::<_, u64>(0)?);
        let mut record = serde_json::from_str::<Value>(&row.get::<_, String>(1)?)?;
        record["offset"] = json!(before);
        entries.push(record);
    }
    if !more {
        before = None;
    }
    Ok(json!({"entries":entries,"before":before}))
}
pub(super) async fn page(State(app): State<Arc<App>>, Query(page): Query<Page>) -> ResultJson {
    let root = app.runtime.clone();
    let data = app.data.lock().await;
    let chats = data
        .chats
        .iter()
        .filter(|c| {
            page.project
                .as_ref()
                .is_none_or(|id| c.project_id.as_ref() == Some(id))
        })
        .map(|c| (c.id.clone(), super::chat_titles::shown(&c.title)))
        .collect::<BTreeMap<_, _>>();
    let projects = data
        .projects
        .iter()
        .filter(|p| page.project.as_ref().is_none_or(|id| &p.id == id))
        .map(|p| (p.id.clone(), p.name.clone()))
        .collect::<Vec<_>>();
    let mut matching_runs = Vec::new();
    let mut matching_chats = Vec::new();
    if let Some(search) = page.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        let needle = search.to_lowercase();
        matching_runs.extend(
            data.runs
                .iter()
                .filter(|r| {
                    super::chat_titles::shown(&r.goal)
                        .to_lowercase()
                        .contains(&needle)
                })
                .map(|r| r.id.clone()),
        );
        matching_chats.extend(
            chats
                .iter()
                .filter(|(_, title)| title.to_lowercase().contains(&needle))
                .map(|(id, _)| id.clone()),
        );
    }
    drop(data);
    tokio::task::spawn_blocking(
        move || -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
            let mut result = indexed_page(
                &root,
                page,
                &chats.keys().collect::<Vec<_>>(),
                &matching_runs,
                &matching_chats,
            )?;
            result["pending"] = json!(super::decisions::pending_for_ledger(&app, &chats)?);
            let mut deadlines = Vec::new();
            for (id, name) in projects {
                for w in super::external_mail::ledger_deadlines(&root, &id)? {
                    deadlines.push(json!({"project":name,"worker":w}));
                }
            }
            result["deadlines"] = json!(deadlines);
            Ok(result)
        },
    )
    .await
    .map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Ledger reader interrupted.",
        )
    })?
    .map(Json)
    .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))
}

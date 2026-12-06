//! Read-only inspection of project API descriptions and exported SQLite databases.
use super::*;
use rusqlite::{Connection, OpenFlags, types::ValueRef};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Inspect {
    pub path: String,
    pub table: Option<String>,
}

fn inspect(project: &FsPath, input: Inspect) -> Result<Value, String> {
    let bytes = project::read_file(
        project,
        &input.path,
        16 * 1024 * 1024,
        "Choose a project file under 16 MiB.",
    )?;
    if !bytes.starts_with(b"SQLite format 3\0") {
        let spec: Value = serde_json::from_slice(&bytes)
            .map_err(|_| "Choose an OpenAPI JSON file or SQLite database export.")?;
        if spec
            .get("openapi")
            .or_else(|| spec.get("swagger"))
            .and_then(Value::as_str)
            .is_none()
        {
            return Err("The JSON document has no OpenAPI version.".into());
        }
        let paths = spec["paths"]
            .as_object()
            .ok_or("The API description has no paths.")?;
        let mut routes = Vec::new();
        for (path, methods) in paths {
            for method in [
                "get", "head", "options", "post", "put", "patch", "delete", "trace",
            ] {
                if let Some(operation) = methods.get(method) {
                    let summary = operation["summary"].as_str().unwrap_or("");
                    if !tiller_channel::private(path) && !tiller_channel::private(summary) {
                        routes.push(
                            json!({"path":path,"method":method.to_uppercase(),"summary":summary}),
                        );
                    }
                }
            }
        }
        return Ok(json!({"kind":"api","routes":routes}));
    }
    // A copy of only the main file cannot establish the current state of a WAL database.
    if bytes.get(18..20) != Some(&[1, 1][..]) {
        return Err("Export a SQLite snapshot first. A WAL database can have changes in a separate journal.".into());
    }
    let mut copy = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut copy, &bytes).map_err(|e| e.to_string())?;
    let db = Connection::open_with_flags(copy.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")
        .map_err(|e| e.to_string())?;
    let mut statement=db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").map_err(|e|e.to_string())?;
    let tables = statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let Some(table) = input.table.as_ref() else {
        return Ok(json!({"kind":"database","tables":tables}));
    };
    if !tables.contains(table) {
        return Err("Choose a table in this database.".into());
    }
    let mut fields = db
        .prepare("SELECT name FROM pragma_table_xinfo(?1) WHERE hidden=0 ORDER BY cid LIMIT 64")
        .map_err(|e| e.to_string())?;
    let columns = fields
        .query_map([table], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    if columns.is_empty() {
        return Err("This table has no stored columns.".into());
    }
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\"\""));
    let query = format!(
        "SELECT {} FROM {} LIMIT 50",
        columns
            .iter()
            .map(|c| quote(c))
            .collect::<Vec<_>>()
            .join(","),
        quote(table)
    );
    let mut stmt = db.prepare(&query).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            (0..columns.len())
                .map(|i| {
                    Ok(match row.get_ref(i)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Integer(v) => json!(v),
                        ValueRef::Real(v) => json!(v),
                        ValueRef::Blob(v) => json!(format!("Binary · {} bytes", v.len())),
                        ValueRef::Text(v) => {
                            let value = String::from_utf8_lossy(v);
                            if tiller_channel::private(&value) {
                                json!("[redacted]")
                            } else {
                                json!(value.chars().take(240).collect::<String>())
                            }
                        }
                    })
                })
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(json!({"kind":"database","tables":tables,"columns":columns,"rows":rows}))
}

pub(super) async fn handle(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Inspect>,
) -> ResultJson {
    origin(&app, &headers)?;
    let root = active_working_folder(&app, &id, &input.path).await?;
    tokio::task::spawn_blocking(move || inspect(&root, input))
        .await
        .map_err(|e| error(StatusCode::CONFLICT, e.to_string()))?
        .map(Json)
        .map_err(|e| error(StatusCode::BAD_REQUEST, e))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_snapshot_and_api_description_are_read_without_modifying_sources() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("example.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE \"a b\" (label TEXT); INSERT INTO \"a b\" VALUES ('a sample');",
        )
        .unwrap();
        drop(db);
        let before = fs::read(&path).unwrap();
        let inspect_table = |name: &str| {
            inspect(
                dir.path(),
                Inspect {
                    path: "example.db".into(),
                    table: Some(name.into()),
                },
            )
        };
        assert_eq!(inspect_table("a b").unwrap()["rows"][0][0], "a sample");
        assert!(inspect_table("missing").is_err());
        assert_eq!(fs::read(path).unwrap(), before);
        fs::write(dir.path().join("api.json"),br#"{"openapi":"3.1.0","paths":{"/sample":{"get":{"summary":"Read sample"},"post":{}}}}"#).unwrap();
        assert_eq!(
            inspect(
                dir.path(),
                Inspect {
                    path: "api.json".into(),
                    table: None
                }
            )
            .unwrap()["routes"][0]["summary"],
            "Read sample"
        );
    }
}

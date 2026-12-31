//! Evidence supplied by a fresh reviewer. Automated gate verdicts are stored separately.
use super::*;
use sha2::{Digest, Sha256};

fn directory(app: &App, project: &str, ticket: &str, head: &str) -> PathBuf {
    let key = serde_json::to_vec(&(project, ticket, head)).expect("string tuple serializes");
    app.runtime
        .join("review-evidence")
        .join(format!("{:x}", Sha256::digest(key)))
}

pub(super) fn list(
    app: &App,
    project: &str,
    ticket: &str,
    head: &str,
) -> Result<Vec<Value>, String> {
    let entries = match fs::read_dir(directory(app, project, ticket, head)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut rows = vec![];
    for file in entries {
        let path = file.map_err(|e| e.to_string())?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let bytes = fs::read(path).map_err(|e| e.to_string())?;
        rows.push(serde_json::from_slice::<Value>(&bytes).map_err(|e| e.to_string())?);
    }
    rows.sort_by_key(|v| v["at"].as_u64());
    Ok(rows)
}

fn required(args: &Value, key: &str) -> Result<String, String> {
    args[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 4000 && !tiller_channel::private(s))
        .map(str::to_owned)
        .ok_or_else(|| format!("Missing or invalid {key}."))
}

pub(super) async fn record(
    app: &App,
    session: &str,
    entry: &str,
    args: &Value,
) -> Result<Value, String> {
    let ticket = required(args, "ticket")?;
    if ticket.len() > 160 || ticket.chars().any(char::is_control) {
        return Err("Invalid ticket.".into());
    }
    let registry = app.engine.native_registry();
    let scope_path = registry
        .directory(session)
        .map_err(|e| e.to_string())?
        .join("team-review.json");
    let scope = match fs::read(scope_path) {
        Ok(bytes) => {
            let scope: chat_workflow::TeamReviewScope =
                serde_json::from_slice(&bytes).map_err(|_| "Invalid team review scope")?;
            if scope.reviewer != session || scope.ticket != ticket || args["head"] != scope.head {
                return Err("The review does not match its assigned task and commit.".into());
            }
            teams::validate_team_review_scope(app, &scope)?;
            Some(scope)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let (project, cwd) = {
        let data = app.data.lock().await;
        let reviewer = data
            .chats
            .iter()
            .find(|c| c.id == session && c.agent_kind.as_deref() == Some("reviewer") && !c.archived)
            .ok_or("Only a fresh reviewer lane can record review evidence.")?;
        let parent = data
            .chats
            .iter()
            .find(|c| Some(&c.id) == reviewer.agent_parent.as_ref())
            .ok_or("Reviewer parent is unavailable.")?;
        if scope.as_ref().is_some_and(|scope| {
            scope.manager != parent.id
                || reviewer.project_id.as_deref() != Some(&scope.target_project)
        }) {
            return Err("The review session no longer belongs to its assigned project.".into());
        }
        let cwd = data
            .projects
            .iter()
            .find(|p| Some(&p.id) == reviewer.project_id.as_ref())
            .ok_or("Review project is unavailable.")?
            .root
            .clone();
        (
            scope
                .as_ref()
                .map(|scope| scope.target_project.clone())
                .or_else(|| parent.project_id.clone())
                .ok_or("No parent project.")?,
            PathBuf::from(cwd),
        )
    };
    let _verification = app.release_push.lock().await;
    let head = project::revision(&cwd, "HEAD").await?;
    if args["head"] != head {
        return Err("Reviewed commit changed. Reopen the exact revision.".into());
    }
    let folder = directory(app, &project, &ticket, &head);
    if args["stage"] == "probe" {
        let frozen: Value = serde_json::from_slice(
            &fs::read(folder.join(format!("{session}-inventory.json")))
                .map_err(|_| "Freeze review coverage first.")?,
        )
        .map_err(|e| e.to_string())?;
        if frozen["entry"] == entry {
            return Err("Freeze review coverage before requesting a probe.".into());
        }
        let proof_path = folder.join(format!("{session}-evidence.probe"));
        let request_key = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(
                    args["path"].as_str(),
                    args["before"].as_str(),
                    args["after"].as_str()
                ))
                .map_err(|e| e.to_string())?
            )
        );
        if proof_path.exists() {
            let saved: Value =
                serde_json::from_slice(&fs::read(proof_path).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            if saved["request_key"] == request_key {
                return Ok(saved);
            }
            return Err(
                "This review already tested a different mutation. Start a fresh review pass."
                    .into(),
            );
        }
        let plan = {
            let data = app.data.lock().await;
            verification_settings(&data, Some(&project), "Build")
                .filter(|p| !p.test.trim().is_empty())
                .ok_or("Configure a project verification command first.")?
        };
        let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
        let baseline = temp.path().join("baseline");
        let mutated = temp.path().join("mutated");
        project::prepare(&cwd, &baseline, Some(&head)).await?;
        let (baseline_passed, baseline_output) =
            compute::verify(app, Some(&project), &baseline, &plan)
                .await
                .map_err(|e| e.to_string())?;
        if !baseline_passed {
            return Err(format!(
                "The unmodified commit failed verification: {baseline_output}"
            ));
        }
        if let Some(reason) = operations::held(app) {
            return Err(reason);
        }
        project::prepare(&cwd, &mutated, Some(&head)).await?;
        let path = required(args, "path")?;
        apply_probe(&mutated, &path, args)?;
        let (mutated_passed, mutation_output) =
            compute::verify(app, Some(&project), &mutated, &plan)
                .await
                .map_err(|e| e.to_string())?;
        let proof = json!({"stage":"probe","request_key":request_key,"ticket":ticket,"session":session,"entry":entry,"head":head,"at":evidence_now(),
            "path":path,"command":plan.test,"baseline_passed":true,"baseline_output":baseline_output,"mutation_detected":!mutated_passed,"mutation_output":mutation_output});
        continuity::atomic(
            &proof_path,
            &serde_json::to_vec(&proof).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        audit(app, &project, &proof)?;
        return Ok(proof);
    }
    let (receipt, created) = save(&folder, session, entry, &head, &ticket, args)?;
    if created {
        audit(app, &project, &receipt)?;
    }
    Ok(receipt)
}

fn audit(app: &App, project: &str, receipt: &Value) -> Result<(), String> {
    ledger::append(&app.runtime,&[json!({"entity":"independent review","project":project,"chat":receipt["session"],"entry":receipt["entry"],"id":receipt["ticket"],"head":receipt["head"],"action":receipt["stage"],"at":receipt["at"],"verdict":receipt["verdict"]})]).map_err(|e|e.to_string())
}

fn apply_probe(root: &FsPath, path: &str, args: &Value) -> Result<(), String> {
    let before = args["before"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4000)
        .ok_or("Specify the exact text to change.")?;
    let after = args["after"]
        .as_str()
        .filter(|s| s.len() <= 4000 && *s != before)
        .ok_or("Specify different replacement text.")?;
    let bytes = project::read_file(
        root,
        path,
        1024 * 1024,
        "Choose a project text file under 1 MiB.",
    )?;
    let text = std::str::from_utf8(&bytes).map_err(|_| "Choose a UTF-8 source file.")?;
    if text.match_indices(before).count() != 1 {
        return Err("The original text must match exactly once.".into());
    }
    fs::write(root.join(path), text.replacen(before, after, 1)).map_err(|e| e.to_string())
}

fn save(
    folder: &FsPath,
    session: &str,
    entry: &str,
    head: &str,
    ticket: &str,
    args: &Value,
) -> Result<(Value, bool), String> {
    fs::create_dir_all(folder).map_err(|e| e.to_string())?;
    let inventory = folder.join(format!("{session}-inventory.json"));
    let mut receipt = json!({"session":session,"entry":entry,"head":head,"ticket":ticket,"at":evidence_now(),"stage":args["stage"]});
    let destination = match args["stage"].as_str() {
        Some("inventory") => {
            receipt["sources"] = required(args, "sources")?.into();
            receipt["coverage"] = required(args, "coverage")?.into();
            inventory
        }
        Some("result") => {
            let prior: Value = serde_json::from_slice(
                &fs::read(inventory).map_err(|_| "Freeze the coverage inventory first.")?,
            )
            .map_err(|e| e.to_string())?;
            if prior["entry"] == entry {
                return Err("Freeze the inventory before the evidence turn.".into());
            }
            receipt["inventory_entry"] = prior["entry"].clone();
            receipt["findings"] = required(args, "findings")?.into();
            let passed = args["verdict"] == "PASS";
            if passed {
                let proof: Value = serde_json::from_slice(
                    &fs::read(folder.join(format!("{session}-evidence.probe")))
                        .map_err(|_| "Run the independent probe before recording PASS.")?,
                )
                .map_err(|e| e.to_string())?;
                if proof["head"] != head
                    || proof["baseline_passed"] != true
                    || proof["mutation_detected"] != true
                {
                    return Err("PASS requires a passing baseline and a detected mutation.".into());
                }
                receipt["proof"] = proof;
            }
            for key in ["rerun", "mutation"] {
                receipt[key] = if passed {
                    required(args, key)?.into()
                } else {
                    args[key]
                        .as_str()
                        .map(|_| required(args, key))
                        .transpose()?
                        .into()
                };
            }
            receipt["verdict"] = if passed { "PASS" } else { "FAIL" }.into();
            folder.join(format!("{session}-result.json"))
        }
        _ => return Err("Choose inventory or result.".into()),
    };
    let bytes = serde_json::to_vec(&receipt).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    std::io::Write::write_all(&mut file, &bytes).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    match file.persist_noclobber(&destination) {
        Ok(_) => fs::File::open(folder)
            .and_then(|d| d.sync_all())
            .map_err(|e| e.to_string())?,
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
            let prior: Value =
                serde_json::from_slice(&fs::read(destination).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            receipt["at"] = prior["at"].clone();
            if prior == receipt {
                return Ok((prior, false));
            }
            return Err("This review stage was already recorded.".into());
        }
        Err(e) => return Err(e.to_string()),
    }
    Ok((receipt, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frozen_inventory_and_evidence_are_immutable_and_default_to_fail() {
        let dir = tempfile::tempdir().unwrap();
        let save_entry = |session, entry, args: Value| {
            save(dir.path(), session, entry, "head", "SD-1", &args).map(|(receipt, _)| receipt)
        };
        let inventory =
            json!({"stage":"inventory","sources":"Original contract","coverage":"Permission gate"});
        let mut result = json!({"stage":"result","findings":"Denied action left the file intact."});
        assert!(save_entry("reviewer", "first", result.clone()).is_err());
        let first = save_entry("reviewer", "first", inventory.clone()).unwrap();
        assert_eq!(
            save_entry("reviewer", "first", inventory.clone()).unwrap(),
            first
        );
        assert!(save_entry("reviewer", "changed", inventory.clone()).is_err());
        assert!(save_entry("reviewer", "first", result.clone()).is_err());
        result["verdict"] = "PASS".into();
        assert!(save_entry("reviewer", "second", result.clone()).is_err());
        result["rerun"] = "Replayed the denied write.".into();
        result["mutation"] = "Removed gate in disposable copy and observed failure.".into();
        assert!(save_entry("reviewer", "second", result.clone()).is_err());
        fs::write(
            dir.path().join("reviewer-evidence.probe"),
            br#"{"head":"head","baseline_passed":true,"mutation_detected":true}"#,
        )
        .unwrap();
        assert_eq!(
            save_entry("reviewer", "second", result).unwrap()["verdict"],
            "PASS"
        );
        save_entry("another", "first", inventory).unwrap();
        assert_eq!(
            save_entry(
                "another",
                "second",
                json!({"stage":"result","findings":"Missing evidence."})
            )
            .unwrap()["verdict"],
            "FAIL"
        );
    }
}

#[cfg(all(test, target_os = "linux"))]
mod verification_tests {
    use super::*;

    #[tokio::test]
    async fn probe_runs_the_same_check_in_two_disposable_copies_and_preserves_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("source");
        fs::create_dir(&root).unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.name", "Test"],
            vec!["config", "user.email", "fixture@example.invalid"],
        ] {
            assert!(
                std::process::Command::new("git")
                    .current_dir(&root)
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        fs::write(root.join("value.txt"), "accepted\n").unwrap();
        for args in [vec!["add", "value.txt"], vec!["commit", "-qm", "fixture"]] {
            assert!(
                std::process::Command::new("git")
                    .current_dir(&root)
                    .args(args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        let head = project::revision(&root, "HEAD").await.unwrap();
        let plan = VerificationPlan {
            setup: String::new(),
            test: "grep -qx accepted value.txt".into(),
            runtimes: Default::default(),
        };
        for mutate in [false, true] {
            let copy = dir
                .path()
                .join(if mutate { "mutation" } else { "baseline" });
            project::prepare(&root, &copy, Some(&head)).await.unwrap();
            if mutate {
                apply_probe(
                    &copy,
                    "value.txt",
                    &json!({"before":"accepted","after":"unexpected"}),
                )
                .unwrap();
            }
            let command = project::verification_sandbox(&copy, &plan, None, true).unwrap();
            let (passed, output) =
                project::verification_output(command, &plan, std::time::Duration::from_secs(20))
                    .await
                    .unwrap();
            assert_eq!(passed, !mutate, "{output}");
        }
        assert_eq!(fs::read(root.join("value.txt")).unwrap(), b"accepted\n");
    }
}

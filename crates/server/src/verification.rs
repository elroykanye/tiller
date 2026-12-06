use super::{App, ResultJson, error, origin, project};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc, time::Duration};

const NODE: &str = "node --test";
const NPM: &str = "npm test";
const PYTHON: &str = "python3 -B -m unittest discover";
const PYTHON_TESTS: &str = "python3 -B -m unittest discover -s tests";
const RUST: &str = "cargo test --locked --offline";

#[derive(Deserialize)]
pub(super) struct Input {
    path: String,
    revision: Option<String>,
    command: Option<String>,
}

pub(super) async fn preflight(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    let path = input.path.trim();
    let reference = input
        .revision
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("HEAD");
    let command = input.command.as_deref().unwrap_or_default().trim();
    if path.len() > 4096
        || reference.len() > 256
        || reference.chars().any(char::is_control)
        || command.len() > 1024
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose a valid project folder, revision, and test command.",
        ));
    }
    let folder =
        project::open_folder(path).map_err(|message| error(StatusCode::BAD_REQUEST, message))?;
    if folder.starts_with(&app.runtime) {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Choose a working folder outside Tiller’s private runtime.",
        ));
    }
    let problem = |message| error(StatusCode::BAD_REQUEST, message);
    let (revision, files, package) = match project::register(path).await {
        Ok(root) if root == folder => {
            let revision = project::revision(&root, reference).await.map_err(problem)?;
            let files = project::committed_files(&root, &revision)
                .await
                .map_err(problem)?;
            let package = project::committed_package(&root, &revision).await;
            (Some(revision), files, package)
        }
        _ if input
            .revision
            .as_ref()
            .is_none_or(|value| value.trim().is_empty()) =>
        {
            let files = project::files(&folder).await.map_err(problem)?;
            let package = project::preview(&folder, "package.json")
                .ok()
                .and_then(|text| serde_json::from_str(&text).ok());
            (None, files, package)
        }
        _ => {
            return Err(problem(
                "This folder has no Git revision to inspect.".into(),
            ));
        }
    };
    // Run fixed tool version probes in an empty directory. Never evaluate a project command here.
    let sandbox = tempfile::tempdir_in(&app.runtime).map_err(|_| {
        error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not prepare a test sandbox.",
        )
    })?;
    let probe = project::command(
        sandbox.path(),
        r#"
        for tool in node npm python3 cargo rustc; do
            if version=$("$tool" --version 2>/dev/null); then
                printf '%s\t%s\n' "$tool" "$version"
            fi
        done
    "#,
        Duration::from_secs(8),
        app.engine.bundled_node(),
    )
    .await;
    let (available, versions) = match probe {
        Ok((true, output)) => {
            let versions = output
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .filter(|(tool, _)| known_runtime(tool))
                .map(|(tool, version)| (tool.to_owned(), version.chars().take(120).collect()))
                .collect::<BTreeMap<String, String>>();
            (true, versions)
        }
        _ => (false, BTreeMap::new()),
    };
    let suggestions = presets(&files, package.as_ref(), &versions);
    let missing: Vec<_> = tools_for(command)
        .iter()
        .filter(|tool| !versions.contains_key(**tool))
        .collect();
    Ok(Json(json!({
        "revision": revision,
        "sandbox_ready": available,
        "runtimes": versions,
        "presets": suggestions,
        "missing": missing,
        "recognized": !tools_for(command).is_empty(),
    })))
}

pub(super) fn known_runtime(tool: &str) -> bool {
    matches!(tool, "node" | "npm" | "python3" | "cargo" | "rustc")
}

fn tools_for(command: &str) -> &'static [&'static str] {
    match command {
        NODE => &["node"],
        NPM => &["node", "npm"],
        PYTHON | PYTHON_TESTS => &["python3"],
        RUST => &["cargo", "rustc"],
        _ => &[],
    }
}

fn presets(
    files: &[String],
    package: Option<&Value>,
    versions: &BTreeMap<String, String>,
) -> Vec<Value> {
    let mut presets = Vec::new();
    let mut add = |label, command, note| {
        presets.push(json!({"label":label,"command":command,"note":note,
            "missing":tools_for(command).iter().filter(|tool| !versions.contains_key(**tool)).collect::<Vec<_>>()}));
    };
    let node_supports_ts = versions
        .get("node")
        .and_then(|version| version.trim_start_matches('v').split('.').next())
        .and_then(|number| number.parse::<u32>().ok())
        .is_some_and(|major| major >= 24);
    let has_node_tests = files.iter().any(|path| {
        let (directories, file) = path.rsplit_once('/').unwrap_or(("", path));
        let (name, extension) = file.rsplit_once('.').unwrap_or_default();
        (matches!(extension, "js" | "mjs" | "cjs")
            || node_supports_ts && matches!(extension, "ts" | "mts" | "cts"))
            && !directories.split('/').any(|part| part == "node_modules")
            && (name == "test"
                || name.starts_with("test-")
                || name.ends_with(".test")
                || name.ends_with("_test")
                || name.ends_with("-test")
                || directories.split('/').any(|part| part == "test"))
    });
    if has_node_tests {
        add(
            "Node test runner",
            NODE,
            "Uses Node’s built-in test runner. Commit any test fixtures.",
        );
    }
    if package
        .and_then(|value| value["scripts"]["test"].as_str())
        .is_some_and(|script| {
            !script.trim().is_empty() && !script.contains("Error: no test specified")
        })
    {
        add(
            "npm test script",
            NPM,
            "Runs the committed package test script. The sandbox has no network or working-folder node_modules.",
        );
    }
    let python_test =
        |name: &str| name.starts_with("test") && name.ends_with(".py") && !name.contains('/');
    if files
        .iter()
        .any(|path| path.strip_prefix("tests/").is_some_and(python_test))
    {
        add(
            "Python unittest",
            PYTHON_TESTS,
            "Use for unittest suites in the tests folder.",
        );
    } else if files.iter().any(|path| python_test(path)) {
        add(
            "Python unittest",
            PYTHON,
            "Use for unittest suites at the project root.",
        );
    }
    if files.iter().any(|path| path == "Cargo.toml")
        && files.iter().any(|path| path == "Cargo.lock")
    {
        add(
            "Cargo tests",
            RUST,
            "Uses the committed lockfile and an offline Cargo environment. Dependencies must be available offline.",
        );
    }
    presets
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_presets_from_files_and_committed_test_script() {
        let paths = [
            "lib/service.test.cjs",
            "package.json",
            "tests/test_service.py",
            "Cargo.toml",
            "Cargo.lock",
        ]
        .map(str::to_owned);
        let package = json!({"scripts":{"test":"node --test"}});
        let versions = BTreeMap::from([
            ("node".into(), "v24".into()),
            ("python3".into(), "Python 3.12".into()),
        ]);
        let candidates = presets(&paths, Some(&package), &versions);
        let command = |index: usize| candidates[index]["command"].as_str().unwrap();
        assert_eq!(candidates.len(), 4);
        assert_eq!(command(0), NODE);
        assert_eq!(command(1), NPM);
        assert_eq!(candidates[1]["missing"], json!(["npm"]));
        assert_eq!(command(2), PYTHON_TESTS);
        assert_eq!(command(3), RUST);
        assert_eq!(candidates[3]["missing"], json!(["cargo", "rustc"]));
    }

    #[test]
    fn recognizes_node_default_filenames_and_nested_test_directories() {
        for path in ["test.js", "src/test-api.js", "pkg/test/deep/example.mjs"] {
            let candidates = presets(&[path.into()], None, &BTreeMap::new());
            assert_eq!(candidates[0]["command"], NODE, "{path}");
        }
        assert!(presets(&["node_modules/lib/test.js".into()], None, &BTreeMap::new()).is_empty());
    }

    #[test]
    fn offers_typescript_tests_for_the_bundled_node_generation() {
        let paths = ["src/store.test.mts".into()];
        let versions = |version: &str| BTreeMap::from([("node".into(), version.into())]);
        assert!(presets(&paths, None, &versions("v20.19.0")).is_empty());
        assert_eq!(
            presets(&paths, None, &versions("v24.21.0"))[0]["command"],
            NODE
        );
    }

    #[test]
    fn skips_unconfigured_npm_and_unlocked_cargo() {
        let paths = ["package.json", "Cargo.toml", "src/index.js"].map(str::to_owned);
        let package = json!({"scripts":{"test":"echo 'Error: no test specified' && exit 1"}});
        assert!(presets(&paths, Some(&package), &BTreeMap::new()).is_empty());
        assert!(tools_for("npm test && touch /tmp/untrusted").is_empty());
    }
}

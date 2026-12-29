//! User-configured project completion gate.
use super::*;

use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;

#[cfg(windows)]
#[path = "gate_process_windows.rs"]
mod gate_process_windows;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Gate {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
}
fn default_timeout() -> u64 {
    120
}
#[derive(Debug, Serialize)]
pub(super) struct GateResult {
    pub passed: bool,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub output: String,
}
impl GateResult {
    pub fn reason(&self) -> String {
        let first = if self.timed_out {
            "timed out"
        } else {
            self.output
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .unwrap_or("no output")
        };
        format!(
            "gate failed: {}",
            first.chars().take(300).collect::<String>()
        )
    }
}
fn valid(gate: &Gate) -> bool {
    !gate.command.trim().is_empty()
        && gate.command.len() <= 4096
        && !gate.command.chars().any(char::is_control)
        && !tiller_channel::private(&gate.command)
        && (1..=3600).contains(&gate.timeout_seconds)
        && gate.args.len() <= 64
        && gate
            .args
            .iter()
            .all(|arg| arg.len() <= 4096 && !arg.contains('\0') && !tiller_channel::private(arg))
}
fn path(app: &App, project: &str) -> PathBuf {
    app.runtime
        .join("project-gates")
        .join(format!("{:x}.json", Sha256::digest(project.as_bytes())))
}
pub(super) fn read(app: &App, project: &str) -> Result<Option<Gate>, String> {
    match fs::read(path(app, project)) {
        Ok(bytes) if bytes.len() <= 1024 * 1024 => {
            let gate: Gate = serde_json::from_slice(&bytes)
                .map_err(|_| "The project gate configuration is invalid.")?;
            if valid(&gate) {
                Ok(Some(gate))
            } else {
                Err("The project gate configuration is invalid.".into())
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        _ => Err("Could not read the project gate configuration.".into()),
    }
}
pub(super) async fn get(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    super::pi_runtime::project_root(&app, &id).await?;
    Ok(Json(
        json!({"gate":read(&app,&id).map_err(|reason|error(StatusCode::CONFLICT,reason))?}),
    ))
}
pub(super) async fn set(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(gate): Json<Option<Gate>>,
) -> ResultJson {
    origin(&app, &headers)?;
    super::pi_runtime::project_root(&app, &id).await?;
    let _guard = app.connector_update.lock().await;
    let file = path(&app, &id);
    match &gate {
        Some(gate) if valid(gate) => super::continuity::atomic(
            &file,
            &serde_json::to_vec(gate).map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not encode the project gate.",
                )
            })?,
        )
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not save the project gate.",
            )
        })?,
        Some(_) => {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Enter a command and arguments without protected content.",
            ));
        }
        None => match fs::remove_file(&file) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(_) => {
                return Err(error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not remove the project gate.",
                ));
            }
        },
    }
    Ok(Json(json!({"gate":gate})))
}
async fn capture(mut input: impl tokio::io::AsyncRead + Unpin) -> io::Result<(Vec<u8>, bool)> {
    let mut bytes = Vec::new();
    let mut buf = [0u8; 4096];
    let mut truncated = false;
    loop {
        let n = input.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        let remaining = 16384usize.saturating_sub(bytes.len());
        bytes.extend_from_slice(&buf[..n.min(remaining)]);
        truncated |= n > remaining;
    }
    Ok((bytes, truncated))
}
pub(super) async fn execute(
    gate: &Gate,
    cwd: &FsPath,
    limit: Duration,
) -> Result<GateResult, String> {
    if !valid(gate) {
        return Err("Invalid project gate configuration.".into());
    }
    let cwd = cwd
        .canonicalize()
        .map_err(|_| "The lane working folder is unavailable.")?;
    let mut command = tokio::process::Command::new(&gate.command);
    command
        .args(&gate.args)
        .current_dir(cwd)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    command
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("HOME", "/tmp")
        .env("LANG", "C.UTF-8")
        .process_group(0);
    #[cfg(windows)]
    {
        let system = env::var_os("SystemRoot").ok_or("Windows system directory is unavailable.")?;
        let path = env::var_os("PATH").ok_or("Windows executable search path is unavailable.")?;
        command.env("SystemRoot", system).env("PATH", path);
        for name in ["TEMP", "TMP"] {
            if let Some(value) = env::var_os(name) {
                command.env(name, value);
            }
        }
    }
    #[cfg(unix)]
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => {
            return Ok(GateResult {
                passed: false,
                exit_code: None,
                timed_out: false,
                output: "Could not start the configured gate.".into(),
            });
        }
    };
    #[cfg(windows)]
    let (mut child, job) = match gate_process_windows::spawn(command) {
        Ok(process) => process,
        Err(_) => {
            return Ok(GateResult {
                passed: false,
                exit_code: None,
                timed_out: false,
                output: "Could not safely start the configured gate.".into(),
            });
        }
    };
    #[cfg(unix)]
    let pid = child.id().ok_or("Could not identify the gate process.")? as i32;
    let out = tokio::spawn(capture(
        child.stdout.take().ok_or("Gate stdout is unavailable.")?,
    ));
    let err = tokio::spawn(capture(
        child.stderr.take().ok_or("Gate stderr is unavailable.")?,
    ));
    let (status, timed_out) = match tokio::time::timeout(limit, child.wait()).await {
        Ok(Ok(status)) => (Some(status), false),
        Ok(Err(_)) => (None, false),
        Err(_) => (None, true),
    };
    #[cfg(unix)]
    unsafe {
        // The PID belongs to a process group created only for this invocation.
        libc::kill(-pid, libc::SIGKILL);
    }
    #[cfg(windows)]
    {
        gate_process_windows::terminate(&job)
            .await
            .map_err(|_| "Could not confirm that the gate's processes stopped.")?;
    }
    if status.is_none() {
        let _ = child.wait().await;
    }
    let (stdout, stderr) = tokio::time::timeout(Duration::from_secs(2), async {
        let stdout = out
            .await
            .map_err(|_| "Gate output was interrupted.")?
            .map_err(|_| "Gate output could not be read.")?;
        let stderr = err
            .await
            .map_err(|_| "Gate output was interrupted.")?
            .map_err(|_| "Gate output could not be read.")?;
        Ok::<_, &str>((stdout, stderr))
    })
    .await
    .map_err(|_| "Gate output did not close.")??;
    let output = if stdout.1 || stderr.1 {
        "[gate output exceeded the limit]".into()
    } else {
        let mut output = String::from_utf8_lossy(&stdout.0).into_owned();
        if !stderr.0.is_empty() {
            if !output.is_empty() && !output.ends_with('\n') {
                output.push('\n');
            }
            output.push_str(&String::from_utf8_lossy(&stderr.0));
        }
        if tiller_channel::private(&output) {
            "[protected gate output hidden]".into()
        } else {
            output
        }
    };
    Ok(GateResult {
        passed: status.as_ref().is_some_and(|s| s.success()) && !timed_out,
        exit_code: status.and_then(|s| s.code()),
        timed_out,
        output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn gate(root: &FsPath, script: &str) -> Gate {
        let path = root.join("gate.sh");
        fs::write(&path, script).unwrap();
        Gate {
            command: "/bin/sh".into(),
            args: vec![path.to_string_lossy().into()],
            timeout_seconds: 120,
        }
    }
    #[tokio::test]
    async fn gate_success_runs_in_lane_worktree() {
        let root = tempfile::tempdir().unwrap();
        let input = gate(
            root.path(),
            "printf 'gate passed\\n'; printf done > gate-marker\n",
        );
        let result = execute(&input, root.path(), std::time::Duration::from_secs(2))
            .await
            .unwrap();
        assert!(result.passed);
        assert_eq!(result.exit_code, Some(0));
        assert!(result.output.contains("gate passed"));
        assert!(root.path().join("gate-marker").exists());
    }
    #[tokio::test]
    async fn gate_failure_preserves_the_first_line() {
        let root = tempfile::tempdir().unwrap();
        let input = gate(root.path(), "printf 'fixture failure\\n'; exit 1\n");
        let result = execute(&input, root.path(), std::time::Duration::from_secs(2))
            .await
            .unwrap();
        assert!(!result.passed);
        assert_eq!(result.exit_code, Some(1));
        assert_eq!(result.reason(), "gate failed: fixture failure");
    }
    #[tokio::test]
    async fn gate_timeout_is_a_failed_result() {
        let root = tempfile::tempdir().unwrap();
        let input = gate(root.path(), "sleep 10 & wait\n");
        let result = execute(&input, root.path(), std::time::Duration::from_millis(100))
            .await
            .unwrap();
        assert!(!result.passed);
        assert!(result.timed_out);
        assert_eq!(result.reason(), "gate failed: timed out");
    }
}

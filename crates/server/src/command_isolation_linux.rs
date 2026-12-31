//! Linux Bubblewrap command construction.
use std::{
    env, io,
    path::{Path, PathBuf},
};
use tokio::process::Command;

pub(crate) fn linux_project_sandbox(dir: &Path, bundled_node: Option<&Path>) -> Command {
    let node = bundled_node
        .map(Path::to_path_buf)
        .or_else(|| {
            env::var_os("WORKBENCH_NODE")
                .map(PathBuf::from)
                .or_else(|| {
                    env::split_paths(&env::var_os("PATH")?)
                        .map(|p| p.join("node"))
                        .find(|p| p.is_file())
                })
        })
        .and_then(|p| p.canonicalize().ok());
    let mut sandbox = Command::new("/usr/bin/python3");
    sandbox
        .args(["-I", "-S", "-c", tiller_providers::PROJECT_MOUNTS])
        .arg(dir);
    sandbox.env_clear().kill_on_drop(true).args([
        "--die-with-parent",
        "--new-session",
        "--unshare-all",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--symlink",
        "usr/bin",
        "/bin",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--dir",
        "/run",
        "--setenv",
        "HOME",
        "/tmp",
        "--setenv",
        "PATH",
        "/run:/usr/bin:/bin",
        "--setenv",
        "CARGO_TARGET_DIR",
        "/tmp/target",
    ]);
    if let Some(node) = node {
        sandbox.arg("--ro-bind").arg(node).arg("/run/node");
    }
    sandbox.arg("--tiller-project");
    sandbox
}

pub(crate) fn verification_sandbox(
    dir: &Path,
    plan: &tiller_core::VerificationPlan,
    bundled_node: Option<&Path>,
    markers: bool,
) -> io::Result<Command> {
    let mut sandbox = linux_project_sandbox(dir, bundled_node);
    sandbox.args([
        "/usr/bin/timeout",
        "--kill-after=2",
        if plan.setup.is_empty() { "90" } else { "180" },
    ]);
    sandbox
        .args([
            "/usr/bin/sh",
            "-c",
            r#"markers=$3
                [ "$markers" = on ] && printf 'TILLER_SANDBOX_STARTED\n'
                test_command=$1
                setup_command=$2
                shift 3
                check_versions() {
                    while [ "$#" -ge 2 ]; do
                        case "$1" in node|npm|python3|cargo|rustc) ;; *) return 1 ;; esac
                        actual=$("$1" --version 2>/dev/null) || actual=unavailable
                        if [ "$actual" != "$2" ]; then
                            printf '%s requires %s (found %s).\n' "$1" "$2" "$actual" >&2
                            return 1
                        fi
                        shift 2
                    done
                }
                check_versions "$@" || exit 1
                [ "$markers" = on ] && printf 'TILLER_RUNTIMES_READY\n'
                if [ -n "$setup_command" ]; then
                    export TILLER_DEPS=/tmp/tiller-deps
                    export PATH="$TILLER_DEPS/bin:$PATH"
                    export PYTHONPATH="$TILLER_DEPS/python"
                    export CARGO_HOME="$TILLER_DEPS/cargo"
                    mkdir -p "$TILLER_DEPS" || exit 1
                    /usr/bin/sh -c "$setup_command" >&2 || exit 1
                    check_versions "$@" || exit 1
                fi
                [ "$markers" = on ] && printf 'TILLER_TEST_STARTED\n'
                exec /usr/bin/sh -c "$test_command""#,
            "tiller-verification",
            plan.test.as_str(),
            plan.setup.as_str(),
            if markers { "on" } else { "off" },
        ])
        .args(
            plan.runtimes
                .iter()
                .flat_map(|(tool, version)| [tool, version]),
        );
    Ok(sandbox)
}

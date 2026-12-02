use std::{
    env, io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

pub async fn verify(dir: &Path, bundled_node: Option<&Path>) -> io::Result<(bool, String)> {
    let node = bundled_node
        .map(Path::to_path_buf)
        .or_else(|| {
            env::var_os("WORKBENCH_NODE")
                .map(PathBuf::from)
                .or_else(|| {
                    env::split_paths(&env::var_os("PATH")?)
                        .map(|path| path.join("node"))
                        .find(|path| path.is_file())
                })
        })
        .ok_or_else(|| io::Error::other("Node executable unavailable"))?;
    let node = node.canonicalize()?;
    // Test code may execute the generated JavaScript. Expose only the checkout and system runtime.
    let output = tokio::time::timeout(
        Duration::from_secs(12),
        Command::new("bwrap")
            .env_clear()
            .kill_on_drop(true)
            .args([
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
                "--proc",
                "/proc",
                "--dev",
                "/dev",
                "--tmpfs",
                "/tmp",
                "--dir",
                "/run",
                "--ro-bind",
            ])
            .arg(node)
            .arg("/run/node")
            .arg("--ro-bind")
            .arg(dir)
            .arg("/work")
            .args([
                "--chdir",
                "/work",
                "/run/node",
                "--test",
                "calendar.test.mjs",
            ])
            .output(),
    )
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Isolated checks timed out"))??;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    Ok((output.status.success(), text.chars().take(8_000).collect()))
}

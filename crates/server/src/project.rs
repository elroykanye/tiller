use std::{
    env, fs,
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

fn git_command() -> Command {
    let mut command = Command::new("git");
    command.env_clear().kill_on_drop(true);
    if let Some(path) = env::var_os("PATH") {
        command.env("PATH", path);
    }
    command
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .args(["--no-pager", "-c", "core.hooksPath=/dev/null"]);
    command
}

async fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(90),
        git_command().current_dir(dir).args(args).output(),
    )
    .await
    .map_err(|_| "Git operation timed out.")?
    .map_err(|_| "Could not start Git.")?;
    if !output.status.success() {
        return Err(
            "Git could not read or copy this repository. Make sure it has a committed HEAD.".into(),
        );
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn register(path: &str) -> Result<PathBuf, String> {
    let requested = Path::new(path);
    if !requested.is_absolute() {
        return Err("Enter an absolute path to a local Git checkout.".into());
    }
    let path = requested
        .canonicalize()
        .map_err(|_| "The project folder could not be opened.")?;
    let root = git(&path, &["rev-parse", "--show-toplevel"]).await?;
    let root = PathBuf::from(root.trim_end())
        .canonicalize()
        .map_err(|_| "Could not resolve the Git root.")?;
    git(&root, &["rev-parse", "--verify", "HEAD^{commit}"]).await?;
    Ok(root)
}

pub async fn prepare(source: &Path, dest: &Path) -> Result<(), String> {
    if dest.join(".git").is_dir() {
        return Ok(());
    }
    let parent = dest.parent().ok_or("Invalid run directory.")?;
    fs::create_dir_all(parent).map_err(|_| "Could not create the run directory.")?;
    let staged = dest.with_extension("clone");
    // A cancelled clone may leave its temporary copy. Remove only the run-owned incomplete copy.
    if staged.exists() {
        fs::remove_dir_all(&staged).map_err(|_| "Could not recover an incomplete run checkout.")?;
    }
    let source = source.to_str().ok_or("Project path must be UTF-8.")?;
    let target = staged.to_str().ok_or("Run path must be UTF-8.")?;
    git(
        parent,
        &[
            "clone",
            "--quiet",
            "--no-hardlinks",
            "--no-recurse-submodules",
            "--",
            source,
            target,
        ],
    )
    .await?;
    // Keep an independent checkout and remove the remote before exposing it to a run.
    git(&staged, &["remote", "remove", "origin"]).await?;
    fs::rename(staged, dest).map_err(|_| "Could not activate the run checkout.")?;
    Ok(())
}

fn safe_name(path: &Path) -> bool {
    !path.as_os_str().is_empty()
        && path.components().all(|part| match part {
            Component::Normal(value) => {
                let name = value.to_string_lossy().to_ascii_lowercase();
                !matches!(
                    name.as_str(),
                    ".git"
                        | ".secrets"
                        | ".ssh"
                        | ".aws"
                        | ".gnupg"
                        | ".npmrc"
                        | ".netrc"
                        | "node_modules"
                        | ".env"
                ) && !name.starts_with(".env.")
                    && ![".key", ".pem", ".pfx", ".p12"]
                        .iter()
                        .any(|ext| name.ends_with(ext))
            }
            _ => false,
        })
}

pub async fn files(dir: &Path) -> Result<Vec<String>, String> {
    let paths = git(
        dir,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
    )
    .await?;
    let mut result: Vec<String> = paths
        .split('\0')
        .filter(|name| safe_name(Path::new(name)))
        .map(str::to_owned)
        .collect();
    result.sort();
    result.dedup();
    result.truncate(4_000);
    Ok(result)
}

pub fn preview(dir: &Path, requested: &str) -> Result<String, String> {
    let bytes = read_file(dir, requested, 128_000, "Select a text file under 128 KB.")?;
    String::from_utf8(bytes).map_err(|_| "This file could not be opened as text.".into())
}

pub fn image(dir: &Path, requested: &str) -> Result<(&'static str, Vec<u8>), String> {
    let extension = Path::new(requested)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mime = match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return Err("This image format is not supported.".into()),
    };
    let bytes = read_file(
        dir,
        requested,
        12 * 1024 * 1024,
        "Select an image under 12 MiB.",
    )?;
    Ok((mime, bytes))
}

fn read_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<Vec<u8>, String> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, open, openat2};
    let relative = Path::new(requested);
    if !safe_name(relative) {
        return Err("This file is outside the project browser.".into());
    }
    let root = open(
        dir,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|_| "The project folder could not be opened.")?;
    let opened = openat2(
        root,
        relative,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map_err(|_| "File not found or outside the project browser.")?;
    let file = fs::File::from(opened);
    let metadata = file.metadata().map_err(|_| "File not found.")?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > limit {
        return Err(description.into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The file could not be read.")?;
    if bytes.len() as u64 > limit {
        return Err(description.into());
    }
    Ok(bytes)
}

pub async fn diff(dir: &Path) -> Result<String, String> {
    let mut patch = git(
        dir,
        &["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"],
    )
    .await?;
    let untracked = git(dir, &["ls-files", "-z", "--others", "--exclude-standard"]).await?;
    for name in untracked
        .split('\0')
        .filter(|name| safe_name(Path::new(name)))
        .take(200)
    {
        if let Ok(text) = preview(dir, name) {
            patch.push_str(&format!("diff --git a/{name} b/{name}\nnew file\n--- /dev/null\n+++ b/{name}\n@@ -0,0 +1,{} @@\n", text.lines().count()));
            for line in text.lines() {
                patch.push('+');
                patch.push_str(line);
                patch.push('\n');
            }
        }
        if patch.len() > 175_000 {
            break;
        }
    }
    Ok(patch.chars().take(175_000).collect())
}

pub async fn command(
    dir: &Path,
    script: &str,
    timeout: Duration,
    bundled_node: Option<&Path>,
) -> io::Result<(bool, String)> {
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
    let mut sandbox = Command::new("bwrap");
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
    let output = tokio::time::timeout(
        timeout,
        sandbox
            .arg("--ro-bind")
            .arg(dir)
            .arg("/work")
            .args(["--chdir", "/work", "/usr/bin/sh", "-c", script])
            .output(),
    )
    .await
    .map_err(|_| io::Error::other("Isolated command timed out"))??;
    let mut text: String = String::from_utf8_lossy(&output.stdout)
        .chars()
        .take(12000)
        .collect();
    text.extend(String::from_utf8_lossy(&output.stderr).chars().take(6000));
    Ok((output.status.success(), text))
}

#[cfg(test)]
mod tests {
    use super::safe_name;
    use std::path::Path;

    #[test]
    fn file_browser_requires_relative_non_secret_paths() {
        assert!(safe_name(Path::new("src/lib.rs")));
        for name in [
            ".env.production",
            "sub/.git/config",
            "../private",
            "/etc/hosts",
            "app.pem",
            ".secrets/tokens",
        ] {
            assert!(!safe_name(Path::new(name)), "{name}");
        }
    }
}

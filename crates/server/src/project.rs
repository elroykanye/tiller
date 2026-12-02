use std::{
    env, fs,
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::AsyncWriteExt;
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

pub async fn revision(dir: &Path, reference: &str) -> Result<String, String> {
    let revision = format!("{reference}^{{commit}}");
    git(
        dir,
        &["rev-parse", "--verify", "--end-of-options", &revision],
    )
    .await
    .map(|commit| commit.trim().into())
    .map_err(|_| "Enter a branch, tag, or commit from this repository.".into())
}

pub async fn context(root: &Path) -> Result<serde_json::Value, String> {
    let (revision, branch, status, branches) = tokio::try_join!(
        revision(root, "HEAD"),
        git(root, &["rev-parse", "--abbrev-ref", "HEAD"]),
        git(
            root,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all"
            ]
        ),
        git(
            root,
            &[
                "for-each-ref",
                "--count=200",
                "--format=%(refname:short)",
                "refs/heads"
            ]
        ),
    )?;
    let dirty: Vec<&str> = status
        .split_terminator('\0')
        .filter_map(|entry| entry.get(3..))
        .filter(|path| safe_name(Path::new(path)))
        .collect();
    Ok(serde_json::json!({
        "revision": revision, "branch": branch.trim(), "dirty_count": dirty.len(),
        "dirty": dirty.into_iter().take(50).collect::<Vec<_>>(),
        "branches": branches.lines().collect::<Vec<_>>(),
    }))
}

pub async fn prepare(source: &Path, dest: &Path, base: Option<&str>) -> Result<String, String> {
    if dest.join(".git").is_dir() {
        return revision(dest, "HEAD").await;
    }
    let base = revision(source, base.unwrap_or("HEAD")).await?;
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
            "--no-checkout",
            "--no-hardlinks",
            "--no-recurse-submodules",
            "--",
            source,
            target,
        ],
    )
    .await?;
    git(&staged, &["checkout", "--quiet", "--detach", &base]).await?;
    // Keep an independent checkout and remove the remote before exposing it to a run.
    git(&staged, &["remote", "remove", "origin"]).await?;
    fs::rename(staged, dest).map_err(|_| "Could not activate the run checkout.")?;
    Ok(base)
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

async fn all_files(dir: &Path) -> Result<Vec<String>, String> {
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
    Ok(result)
}

pub async fn files(dir: &Path) -> Result<Vec<String>, String> {
    let mut paths = all_files(dir).await?;
    paths.truncate(4_000);
    Ok(paths)
}

pub fn preview(dir: &Path, requested: &str) -> Result<String, String> {
    let bytes = read_file(dir, requested, 128_000, "Select a text file under 128 KB.")?;
    String::from_utf8(bytes).map_err(|_| "This file could not be opened as text.".into())
}

pub async fn search(
    dir: &Path,
    query: String,
    filter: String,
) -> Result<serde_json::Value, String> {
    let paths = all_files(dir).await?;
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut hits = Vec::new();
        for path in paths
            .into_iter()
            .filter(|path| path.to_lowercase().contains(&filter))
        {
            let Ok(text) = preview(&dir, &path) else {
                continue;
            };
            if text.contains('\0') {
                continue;
            }
            for (index, line) in text.lines().enumerate() {
                if let Some(offset) = line.to_lowercase().find(&query) {
                    let excerpt: String = if line.len() <= 260 {
                        line.into()
                    } else {
                        let start = offset.saturating_sub(55).min(line.len());
                        let start = (0..=start)
                            .rev()
                            .find(|&index| line.is_char_boundary(index))
                            .unwrap_or(0);
                        line[start..].chars().take(220).collect()
                    };
                    if hits.len() == 200 {
                        return serde_json::json!({"hits":hits,"limited":true});
                    }
                    hits.push(serde_json::json!({"path":path,"line":index+1,"excerpt":excerpt}));
                }
            }
        }
        serde_json::json!({"hits":hits,"limited":false})
    })
    .await
    .map_err(|_| "Could not search project files.".into())
}

pub fn image(dir: &Path, requested: &str) -> Result<(&'static str, Vec<u8>), String> {
    let mime = image_mime(requested).ok_or("This image format is not supported.")?;
    let bytes = read_file(
        dir,
        requested,
        12 * 1024 * 1024,
        "Select an image under 12 MiB.",
    )?;
    Ok((mime, bytes))
}

fn image_mime(requested: &str) -> Option<&'static str> {
    let extension = Path::new(requested)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

fn read_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<Vec<u8>, String> {
    let file = open_readable_file(dir, requested, limit, description)?;
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The file could not be read.")?;
    if bytes.len() as u64 > limit {
        return Err(description.into());
    }
    Ok(bytes)
}

fn open_readable_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<fs::File, String> {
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
    Ok(file)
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

pub async fn change_paths(dir: &Path) -> Result<Vec<String>, String> {
    let (tracked, untracked) = tokio::try_join!(
        git(
            dir,
            &["diff", "--name-only", "-z", "--no-renames", "HEAD", "--"]
        ),
        git(dir, &["ls-files", "-z", "--others", "--exclude-standard"]),
    )?;
    let mut paths: Vec<String> = tracked
        .split_terminator('\0')
        .chain(untracked.split_terminator('\0'))
        .filter(|path| safe_name(Path::new(path)))
        .map(str::to_owned)
        .collect();
    paths.sort();
    paths.dedup();
    Ok(paths)
}

pub fn output_state(checkout: &Path, working: Option<&Path>, path: &str) -> (bool, bool) {
    let read = |dir: &Path| read_file(dir, path, 128_000, "Output exceeds the inspection limit.");
    let bytes = read(checkout).ok();
    let readable = if image_mime(path).is_some() {
        open_readable_file(
            checkout,
            path,
            12 * 1024 * 1024,
            "Image preview unavailable.",
        )
        .is_ok()
    } else {
        bytes
            .as_ref()
            .is_some_and(|bytes| std::str::from_utf8(bytes).is_ok() && !bytes.contains(&0))
    };
    let same = bytes
        .zip(working.and_then(|dir| read(dir).ok()))
        .is_some_and(|(run, project)| run == project);
    (readable, same)
}

pub async fn file_patch(dir: &Path, path: &str) -> Result<String, String> {
    if !safe_name(Path::new(path)) {
        return Err("Choose a file from this run's changes.".into());
    }
    let tracked = git(dir, &["--literal-pathspecs", "ls-files", "-z", "--", path]).await?;
    if !tracked.is_empty() {
        return git(
            dir,
            &[
                "--literal-pathspecs",
                "diff",
                "--binary",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "HEAD",
                "--",
                path,
            ],
        )
        .await;
    }
    // Reuse the same symlink, hardlink and size checks as the project file viewer.
    let _ = read_file(
        dir,
        path,
        128_000,
        "New files over 128 KB cannot be applied from this view.",
    )?;
    let output = tokio::time::timeout(
        Duration::from_secs(15),
        git_command()
            .current_dir(dir)
            .args([
                "diff",
                "--binary",
                "--no-ext-diff",
                "--no-textconv",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                "--no-index",
                "--",
                "/dev/null",
                path,
            ])
            .output(),
    )
    .await
    .map_err(|_| "Generating the patch timed out.")?
    .map_err(|_| "Could not start Git.")?;
    if output.status.code() != Some(1) {
        return Err("Git could not generate a patch for this file.".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "Git returned an unreadable patch.".into())
}

pub async fn apply_patch(root: &Path, patch: String) -> Result<(), String> {
    run_apply(root, &patch, false).await
}

pub async fn verify_applied(root: &Path, patch: &str) -> bool {
    run_apply(root, patch, true).await.is_ok()
}

async fn run_apply(root: &Path, patch: &str, verify: bool) -> Result<(), String> {
    if patch.is_empty() || patch.len() > 2_000_000 {
        return Err("Select changes totaling at most 2 MB.".into());
    }
    let mut command = git_command();
    command
        .current_dir(root)
        .args(["apply", "--binary", "--whitespace=nowarn"]);
    if verify {
        command.args(["--reverse", "--check"]);
    }
    let mut child = command
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start Git.")?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or("Git patch input was unavailable.")?;
    let (written, output) = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(
            async {
                let result = stdin.write_all(patch.as_bytes()).await;
                drop(stdin);
                result
            },
            child.wait_with_output()
        )
    })
    .await
    .map_err(|_| "Git did not finish applying the patch.")?;
    let output = output.map_err(|_| "Could not apply the selected changes.")?;
    if !output.status.success() {
        let problem: String = String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(1000)
            .collect();
        return Err(format!(
            "Git could not apply the selection. Check for overlapping edits or changes already applied. {problem}"
        ));
    }
    written.map_err(|_| "Git did not read the complete patch.".into())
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
    use super::{
        apply_patch, change_paths, file_patch, git, output_state, prepare, revision, safe_name,
    };
    use std::{fs, path::Path};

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

    #[test]
    fn output_metadata_distinguishes_preview_support_from_content_match() {
        let checkout = tempfile::tempdir().unwrap();
        let project = tempfile::tempdir().unwrap();
        let source = checkout.path();
        let target = Some(project.path());
        fs::write(source.join("index.html"), "<h1>Hello</h1>").unwrap();
        assert_eq!(output_state(source, target, "index.html"), (true, false));
        fs::copy(source.join("index.html"), project.path().join("index.html")).unwrap();
        assert_eq!(output_state(source, target, "index.html"), (true, true));
        fs::write(source.join("archive.zip"), [0, 255]).unwrap();
        fs::copy(
            source.join("archive.zip"),
            project.path().join("archive.zip"),
        )
        .unwrap();
        assert_eq!(output_state(source, target, "archive.zip"), (false, true));
        fs::write(
            source.join("large.svg"),
            format!(
                "<svg xmlns=\"http://www.w3.org/2000/svg\">{}</svg>",
                " ".repeat(129_000)
            ),
        )
        .unwrap();
        assert_eq!(output_state(source, target, "large.svg"), (true, false));
    }

    #[tokio::test]
    async fn selected_patches_apply_without_overwriting_local_edits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q"]).await.unwrap();
        fs::write(root.join("one.txt"), "one\n").unwrap();
        fs::write(root.join("two.txt"), "two\n").unwrap();
        git(&root, &["add", "."]).await.unwrap();
        git(
            &root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "base",
            ],
        )
        .await
        .unwrap();
        let base = revision(&root, "HEAD").await.unwrap();
        let run = temp.path().join("run");
        assert_eq!(prepare(&root, &run, Some(&base)).await.unwrap(), base);
        fs::write(run.join("one.txt"), "run one\n").unwrap();
        fs::write(run.join("two.txt"), "run two\n").unwrap();
        fs::write(run.join("new file.txt"), "new file without a newline").unwrap();
        assert_eq!(
            change_paths(&run).await.unwrap(),
            ["new file.txt", "one.txt", "two.txt"]
        );

        fs::write(root.join("two.txt"), "local change\n").unwrap();
        let conflicting = file_patch(&run, "two.txt").await.unwrap();
        let new_file = file_patch(&run, "new file.txt").await.unwrap();
        assert!(
            apply_patch(&root, new_file.clone() + &conflicting)
                .await
                .is_err()
        );
        assert!(!root.join("new file.txt").exists());
        assert_eq!(fs::read_to_string(root.join("one.txt")).unwrap(), "one\n");
        assert_eq!(
            fs::read_to_string(root.join("two.txt")).unwrap(),
            "local change\n"
        );

        let one_file = file_patch(&run, "one.txt").await.unwrap();
        apply_patch(&root, new_file + &one_file).await.unwrap();
        assert_eq!(
            fs::read_to_string(root.join("new file.txt")).unwrap(),
            "new file without a newline"
        );
        assert_eq!(
            fs::read_to_string(root.join("one.txt")).unwrap(),
            "run one\n"
        );
        assert_eq!(
            fs::read_to_string(root.join("two.txt")).unwrap(),
            "local change\n"
        );
        assert!(git(&root, &["diff", "--cached"]).await.unwrap().is_empty());
    }
}

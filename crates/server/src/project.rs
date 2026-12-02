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

pub async fn github_origin(root: &Path) -> Result<tiller_integrations::GitHubRepository, String> {
    const MISSING: &str = "Set this project's origin to a GitHub.com repository to view its issues and pull requests.";
    if !root.canonicalize().is_ok_and(|path| path == root) {
        return Err("The project folder is unavailable.".into());
    }
    let top = git(root, &["rev-parse", "--show-toplevel"])
        .await
        .map_err(|_| MISSING)?;
    if Path::new(top.strip_suffix('\n').unwrap_or(&top)) != root {
        return Err("The project folder is no longer the Git root.".into());
    }
    let remote = git(
        root,
        &[
            "config",
            "--local",
            "--null",
            "--get-all",
            "remote.origin.url",
        ],
    )
    .await
    .map_err(|_| MISSING)?;
    let origin = remote.split('\0').next().unwrap_or_default();
    tiller_integrations::GitHubRepository::from_origin(origin).ok_or_else(|| MISSING.into())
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
                        | ".pi"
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
    Ok(normalize_paths(&paths))
}

pub async fn committed_files(dir: &Path, revision: &str) -> Result<Vec<String>, String> {
    let paths = git(dir, &["ls-tree", "-r", "--name-only", "-z", revision]).await?;
    Ok(normalize_paths(&paths))
}

pub async fn committed_package(dir: &Path, revision: &str) -> Option<serde_json::Value> {
    let path = format!("{revision}:package.json");
    let size = git(dir, &["cat-file", "-s", &path])
        .await
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()?;
    if size > 128_000 {
        return None;
    }
    let text = git(dir, &["cat-file", "blob", &path]).await.ok()?;
    serde_json::from_str(&text).ok()
}

fn normalize_paths(paths: &str) -> Vec<String> {
    let mut result: Vec<String> = paths
        .split('\0')
        .filter(|name| safe_name(Path::new(name)))
        .map(str::to_owned)
        .collect();
    result.sort();
    result.dedup();
    result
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

const EDITOR_LIMIT: u64 = 128_000;
const EDITOR_LIMIT_NOTICE: &str = "Choose a UTF-8 text file under 128 KB.";

#[derive(Debug)]
pub enum EditorError {
    Conflict,
    Unavailable(&'static str),
}

#[derive(serde::Serialize)]
pub struct EditorFile {
    pub text: String,
    pub version: String,
    pub line_ending: &'static str,
}

fn open_project_root(dir: &Path) -> rustix::io::Result<rustix::fd::OwnedFd> {
    use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
    openat2(
        CWD,
        dir,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )
}

fn editor_parent<'a>(
    dir: &Path,
    requested: &'a str,
) -> Result<(rustix::fd::OwnedFd, &'a std::ffi::OsStr), EditorError> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let path = Path::new(requested);
    let outside = EditorError::Unavailable("Choose a file inside the working project.");
    if !safe_name(path) || image_mime(requested).is_some() {
        return Err(outside);
    }
    let root = open_project_root(dir)
        .map_err(|_| EditorError::Unavailable("The working project could not be opened."))?;
    let folder = path
        .parent()
        .filter(|part| !part.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = openat2(
        root,
        folder,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map_err(|_| EditorError::Unavailable("The file folder could not be opened."))?;
    Ok((parent, path.file_name().ok_or(outside)?))
}

fn editor_contents(
    parent: &rustix::fd::OwnedFd,
    name: &std::ffi::OsStr,
    writable: bool,
) -> Result<(EditorFile, fs::Metadata), EditorError> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    use sha2::{Digest, Sha256};
    let unavailable = || EditorError::Unavailable(EDITOR_LIMIT_NOTICE);
    let file = openat2(
        parent,
        name,
        (if writable {
            OFlags::RDWR
        } else {
            OFlags::RDONLY
        }) | OFlags::NONBLOCK
            | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map(fs::File::from)
    .map_err(|_| EditorError::Unavailable("The file no longer exists or is linked."))?;
    let metadata = file.metadata().map_err(|_| unavailable())?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > EDITOR_LIMIT {
        return Err(unavailable());
    }
    if writable && metadata.mode() & 0o222 == 0 {
        return Err(EditorError::Unavailable("This file is read-only."));
    }
    let mut text = String::new();
    file.take(EDITOR_LIMIT + 1)
        .read_to_string(&mut text)
        .map_err(|_| unavailable())?;
    if text.len() as u64 > EDITOR_LIMIT || text.contains('\0') {
        return Err(unavailable());
    }
    let line_ending = editor_line_ending(&text)?;
    let version = format!("{:x}", Sha256::digest(text.as_bytes()));
    Ok((
        EditorFile {
            text,
            version,
            line_ending,
        },
        metadata,
    ))
}

fn editor_line_ending(text: &str) -> Result<&'static str, EditorError> {
    if !text.contains('\r') {
        return Ok("\n");
    }
    if text.replace("\r\n", "").contains(['\r', '\n']) {
        return Err(EditorError::Unavailable(
            "This file uses mixed or unsupported line endings.",
        ));
    }
    Ok("\r\n")
}

pub fn editor_file(dir: &Path, requested: &str) -> Result<EditorFile, EditorError> {
    let (parent, name) = editor_parent(dir, requested)?;
    editor_contents(&parent, name, false).map(|(file, _)| file)
}

pub fn save_editor_file(
    dir: &Path,
    requested: &str,
    version: &str,
    text: &str,
) -> Result<EditorFile, EditorError> {
    use rustix::fs::{AtFlags, Mode, OFlags, fstat, openat, renameat, statat, unlinkat};
    use sha2::{Digest, Sha256};
    use std::{io::Write, os::unix::fs::PermissionsExt};
    let failed = || {
        EditorError::Unavailable("Could not save this file. The editor still holds your changes.")
    };
    if text.len() as u64 > EDITOR_LIMIT || text.contains('\0') {
        return Err(EditorError::Unavailable(EDITOR_LIMIT_NOTICE));
    }
    let (parent, name) = editor_parent(dir, requested)?;
    let (current, metadata) = editor_contents(&parent, name, true)?;
    if current.version != version {
        return Err(EditorError::Conflict);
    }
    let detected = editor_line_ending(text)?;
    let line_ending = if text.contains('\n') {
        detected
    } else {
        current.line_ending
    };
    if text.contains('\n') && current.text.contains('\n') && line_ending != current.line_ending {
        return Err(EditorError::Unavailable(
            "Save with the file’s original line endings.",
        ));
    }
    if text == current.text {
        return Ok(current);
    }
    let temporary = format!(".tiller-edit-{}", uuid::Uuid::new_v4());
    let fd = openat(
        &parent,
        temporary.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )
    .map_err(|_| failed())?;
    let result = (|| {
        let mut staged = fs::File::from(fd);
        staged.write_all(text.as_bytes()).map_err(|_| failed())?;
        staged
            .set_permissions(fs::Permissions::from_mode(metadata.mode() & 0o777))
            .map_err(|_| failed())?;
        staged.sync_all().map_err(|_| failed())?;
        let (reopened, _) = editor_parent(dir, requested).map_err(|_| EditorError::Conflict)?;
        let old_parent = fstat(&parent).map_err(|_| failed())?;
        let new_parent = fstat(&reopened).map_err(|_| EditorError::Conflict)?;
        let actual =
            statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| EditorError::Conflict)?;
        if (old_parent.st_dev, old_parent.st_ino) != (new_parent.st_dev, new_parent.st_ino)
            || actual.st_dev != metadata.dev()
            || actual.st_ino != metadata.ino()
            || actual.st_nlink != 1
            || actual.st_ctime != metadata.ctime()
            || i128::from(actual.st_ctime_nsec) != i128::from(metadata.ctime_nsec())
        {
            return Err(EditorError::Conflict);
        }
        renameat(&parent, temporary.as_str(), &parent, name).map_err(|_| failed())?;
        let _ = rustix::fs::fsync(&parent);
        Ok(EditorFile {
            text: text.to_owned(),
            version: format!("{:x}", Sha256::digest(text.as_bytes())),
            line_ending,
        })
    })();
    if result.is_err() {
        let _ = unlinkat(&parent, temporary.as_str(), AtFlags::empty());
    }
    result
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

pub(super) fn read_file(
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
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let relative = Path::new(requested);
    if !safe_name(relative) {
        return Err("This file is outside the project browser.".into());
    }
    let root = open_project_root(dir).map_err(|_| "The project folder could not be opened.")?;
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
    sandbox_command(
        dir,
        &tiller_core::VerificationPlan {
            test: script.into(),
            setup: String::new(),
            runtimes: Default::default(),
        },
        timeout,
        bundled_node,
    )
    .await
}

pub async fn verification_command(
    dir: &Path,
    plan: &tiller_core::VerificationPlan,
    bundled_node: Option<&Path>,
) -> io::Result<(bool, String)> {
    let timeout = if plan.setup.is_empty() { 90 } else { 180 };
    sandbox_command(dir, plan, Duration::from_secs(timeout), bundled_node).await
}

async fn sandbox_command(
    dir: &Path,
    plan: &tiller_core::VerificationPlan,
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
    const STARTED: &str = "TILLER_SANDBOX_STARTED\n";
    const RUNTIMES_READY: &str = "TILLER_RUNTIMES_READY\n";
    const READY: &str = "TILLER_TEST_STARTED\n";
    let output = tokio::time::timeout(
        timeout,
        sandbox
            .arg("--ro-bind")
            .arg(dir)
            .arg("/work")
            .args([
                "--chdir",
                "/work",
                "/usr/bin/sh",
                "-c",
                r#"printf 'TILLER_SANDBOX_STARTED\n'
                test_command=$1
                setup_command=$2
                shift 2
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
                printf 'TILLER_RUNTIMES_READY\n'
                if [ -n "$setup_command" ]; then
                    export TILLER_DEPS=/tmp/tiller-deps
                    export PATH="$TILLER_DEPS/bin:$PATH"
                    export PYTHONPATH="$TILLER_DEPS/python"
                    export CARGO_HOME="$TILLER_DEPS/cargo"
                    mkdir -p "$TILLER_DEPS" || exit 1
                    /usr/bin/sh -c "$setup_command" >&2 || exit 1
                    check_versions "$@" || exit 1
                fi
                printf 'TILLER_TEST_STARTED\n'
                exec /usr/bin/sh -c "$test_command""#,
                "tiller-verification",
                plan.test.as_str(),
                plan.setup.as_str(),
            ])
            .args(
                plan.runtimes
                    .iter()
                    .flat_map(|(tool, version)| [tool, version]),
            )
            .output(),
    )
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Isolated command timed out"))??;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let Some(stdout) = stdout.strip_prefix(STARTED) else {
        return Err(io::Error::other(
            "The isolated environment could not start. Check Bubblewrap in Connections.",
        ));
    };
    let Some(stdout) = stdout.strip_prefix(RUNTIMES_READY) else {
        let details: String = String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(1000)
            .collect();
        return Err(io::Error::other(format!(
            "Pinned runtime check failed. {details}"
        )));
    };
    let Some(stdout) = stdout.strip_prefix(READY) else {
        let details: String = String::from_utf8_lossy(&output.stderr)
            .chars()
            .take(4000)
            .collect();
        return Err(io::Error::other(format!(
            "Dependency setup failed. {details}"
        )));
    };
    let mut text = if plan.setup.is_empty() {
        String::new()
    } else {
        "Dependency setup completed.\n".into()
    };
    text.extend(stdout.chars().take(12000));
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
    fn file_reads_reject_a_symlink_in_the_project_root() {
        use std::os::unix::fs::symlink;
        let folder = tempfile::tempdir().unwrap();
        let actual = folder.path().join("real/project");
        fs::create_dir_all(&actual).unwrap();
        fs::write(actual.join("readme.md"), "text").unwrap();
        symlink(folder.path().join("real"), folder.path().join("alias")).unwrap();

        assert_eq!(super::preview(&actual, "readme.md").unwrap(), "text");
        assert!(super::preview(&folder.path().join("alias/project"), "readme.md").is_err());
    }

    #[test]
    fn editor_preserves_file_mode_and_rejects_stale_or_linked_saves() {
        use super::{EditorError, editor_file, save_editor_file};
        use std::os::unix::fs::{PermissionsExt, symlink};
        let project = tempfile::tempdir().unwrap();
        let file = project.path().join("script.txt");
        fs::write(&file, "first\r\nsecond\r\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o751)).unwrap();
        let opened = editor_file(project.path(), "script.txt").unwrap();
        assert_eq!(opened.line_ending, "\r\n");
        fs::write(&file, "external edit\r\n").unwrap();
        assert!(matches!(
            save_editor_file(
                project.path(),
                "script.txt",
                &opened.version,
                "overwritten\r\n"
            ),
            Err(EditorError::Conflict)
        ));
        assert_eq!(fs::read_to_string(&file).unwrap(), "external edit\r\n");

        let newer = editor_file(project.path(), "script.txt").unwrap();
        let newer =
            save_editor_file(project.path(), "script.txt", &newer.version, "saved\r\n").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "saved\r\n");
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o751
        );
        let no_newline =
            save_editor_file(project.path(), "script.txt", &newer.version, "single").unwrap();
        assert_eq!(no_newline.line_ending, "\r\n");
        save_editor_file(
            project.path(),
            "script.txt",
            &no_newline.version,
            "single\r\nmore",
        )
        .unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "single\r\nmore");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        let protected = editor_file(project.path(), "script.txt").unwrap();
        assert!(
            save_editor_file(project.path(), "script.txt", &protected.version, "changed").is_err()
        );
        symlink(&file, project.path().join("linked.txt")).unwrap();
        assert!(editor_file(project.path(), "linked.txt").is_err());
        assert!(
            save_editor_file(project.path(), "linked.txt", &newer.version, "injected").is_err()
        );
    }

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
    async fn github_origin_uses_the_registered_root_and_local_fetch_url() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        git(root, &["init", "-q"]).await.unwrap();
        let subfolder = root.join("previous-project");
        fs::create_dir(&subfolder).unwrap();
        git(
            root,
            &[
                "config",
                "--local",
                "--add",
                "remote.origin.url",
                "git@github.com:Acme/source.git",
            ],
        )
        .await
        .unwrap();
        git(
            root,
            &[
                "config",
                "--local",
                "--add",
                "remote.origin.url",
                "https://github.com/Acme/push-mirror.git",
            ],
        )
        .await
        .unwrap();
        assert_eq!(
            super::github_origin(root).await.unwrap().slug(),
            "Acme/source"
        );
        assert_eq!(
            super::github_origin(&subfolder).await.err().as_deref(),
            Some("The project folder is no longer the Git root.")
        );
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

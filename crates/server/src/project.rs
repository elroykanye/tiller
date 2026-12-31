#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::{
    collections::BTreeMap,
    env, fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[cfg(windows)]
#[path = "project_editor_windows.rs"]
mod editor_windows;
#[cfg(windows)]
pub(super) use editor_windows::{editor_file, save_editor_file};
#[cfg(windows)]
#[path = "project_tree_windows.rs"]
mod tree_windows;
#[cfg(windows)]
pub(super) use tree_windows::{tree, tree_create, tree_delete, tree_rename};

fn git_std_command() -> std::process::Command {
    let mut command = std::process::Command::new("git");
    command.env_clear();
    if let Some(path) = env::var_os("PATH") {
        command.env("PATH", path);
    }
    #[cfg(windows)]
    for name in ["SystemRoot", "TEMP", "TMP"] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
    command
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .args([
            "--no-pager",
            "-c",
            if cfg!(windows) { "core.hooksPath=NUL" } else { "core.hooksPath=/dev/null" },
        ]);
    command
}

fn git_command() -> Command {
    let mut command = Command::from(git_std_command());
    command.kill_on_drop(true);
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

pub(super) struct PendingWorktree {
    /// The selected project folder inside the checkout.
    pub path: PathBuf,
    checkout_root: PathBuf,
    root: PathBuf,
    published: bool,
}

impl PendingWorktree {
    pub fn publish(&mut self) {
        self.published = true;
    }
}
impl Drop for PendingWorktree {
    fn drop(&mut self) {
        if !self.published {
            // Git refuses a dirty worktree. Never force removal after a failed launch.
            let result = git_std_command()
                .args([
                    "-c",
                    "core.fsmonitor=false",
                    "worktree",
                    "remove",
                ])
                .arg(&self.checkout_root)
                .current_dir(&self.root)
                .output();
            if !result.is_ok_and(|out| out.status.success()) {
                eprintln!(
                    "Retained an unpublished agent worktree at {}",
                    self.checkout_root.display()
                );
            }
        }
    }
}

/// Create a private detached checkout of the committed tree. Never modify the source worktree.
pub(super) async fn agent_worktree(root: &Path, runtime: &Path) -> Result<PendingWorktree, String> {
    create_worktree(root, runtime, None).await
}

/// A stable, collision-resistant branch for the lane. Git refuses to overwrite
/// a branch that was created by another session or retained after an interruption.
pub(super) async fn lane_worktree(
    root: &Path,
    runtime: &Path,
    lane: uuid::Uuid,
) -> Result<PendingWorktree, String> {
    let branch = format!("tiller/lane-{lane}");
    create_worktree(root, runtime, Some(&branch)).await
}
async fn create_worktree(
    root: &Path,
    runtime: &Path,
    branch: Option<&str>,
) -> Result<PendingWorktree, String> {
    let relative = worktree_scope(root).await?;
    // The private profile is deliberately inaccessible to project tools. Keep the
    // checkout beside the profile, outside both it and the user's working tree.
    let parent = runtime
        .parent()
        .filter(|path| !path.starts_with(root))
        .or_else(|| root.parent())
        .ok_or("No directory is available for an independent worktree.")?;
    let staging = tempfile::Builder::new()
        .prefix("tiller-worktree-")
        .tempdir_in(parent)
        .map_err(|e| format!("Cannot create the isolated worktree: {e}"))?;
    let destination = staging
        .path()
        .to_str()
        .ok_or("The worktree path must be UTF-8.")?;
    let mut args = vec!["-c", "core.fsmonitor=false", "worktree", "add"];
    if let Some(branch) = branch {
        args.extend(["-b", branch]);
    } else {
        args.push("--detach");
    }
    args.extend([destination, "HEAD"]);
    git(root, &args).await?;
    let checkout_root = staging.keep();
    // Create the cleanup owner before inspecting the checkout so any failed
    // scope check removes the unpublished worktree through Git.
    let mut pending = PendingWorktree {
        path: checkout_root.clone(),
        checkout_root,
        root: root.into(),
        published: false,
    };
    pending.path = scoped_worktree_path(&pending.checkout_root, &relative)?;
    Ok(pending)
}

fn scoped_worktree_path(checkout_root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let message = "The selected project folder is not a real directory in the committed worktree. Choose This folder or commit the folder first.";
    if relative
        .components()
        .any(|part| !matches!(part, std::path::Component::Normal(_)))
    {
        return Err(message.into());
    }
    let root = checkout_root
        .canonicalize()
        .map_err(|_| message.to_owned())?;
    let expected = root.join(relative);
    if !expected.is_dir() || expected.canonicalize().ok().as_ref() != Some(&expected) {
        return Err(message.into());
    }
    Ok(expected)
}

pub fn open_folder(path: &str) -> Result<PathBuf, String> {
    let requested = Path::new(path);
    if !requested.is_absolute() {
        return Err("Enter an absolute path to a local folder.".into());
    }
    let path = requested
        .canonicalize()
        .map_err(|_| "The project folder could not be opened.")?;
    if !path.is_dir() {
        return Err("Choose a folder to open as a project.".into());
    }
    Ok(path)
}

pub async fn register(path: &str) -> Result<PathBuf, String> {
    let path = open_folder(path)?;
    let root = git(&path, &["rev-parse", "--show-toplevel"]).await?;
    let root = PathBuf::from(root.trim_end())
        .canonicalize()
        .map_err(|_| "Could not resolve the Git root.")?;
    git(&root, &["rev-parse", "--verify", "HEAD^{commit}"]).await?;
    Ok(root)
}

/// Return the selected folder's path within a committed Git checkout. A
/// nested project is usable only when HEAD contains that folder as a tree.
pub(super) async fn worktree_scope(folder: &Path) -> Result<PathBuf, String> {
    let message = "Git worktrees require a committed project folder. Commit the folder or choose This folder.";
    let canonical = folder.canonicalize().map_err(|_| message.to_owned())?;
    let path = canonical.to_str().ok_or_else(|| message.to_owned())?;
    let root = register(path).await.map_err(|_| message.to_owned())?;
    let relative = canonical
        .strip_prefix(&root)
        .map_err(|_| message.to_owned())?
        .to_path_buf();
    if !relative.as_os_str().is_empty() {
        let name = relative.to_str().ok_or_else(|| message.to_owned())?;
        #[cfg(windows)]
        let name = name.replace('\\', "/");
        let object = format!("HEAD:{name}");
        if git(&root, &["cat-file", "-t", &object])
            .await
            .map_err(|_| message.to_owned())?
            .trim()
            != "tree"
        {
            return Err(message.to_owned());
        }
    }
    Ok(relative)
}

pub async fn clean_checkout(dir: &Path) -> Result<bool, String> {
    Ok(git(
        dir,
        &[
            "status",
            "--porcelain=v1",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await?
    .is_empty())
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

pub async fn current_branch(dir: &Path) -> Option<String> {
    git(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .await
        .ok()
        .map(|branch| branch.trim_end().to_owned())
}

/// Report a branch only when it still names the run's starting commit.
pub async fn starting_branch(dir: &Path, expected: Option<&str>) -> Option<String> {
    tokio::time::timeout(Duration::from_secs(1), starting_branch_probe(dir, expected))
        .await
        .ok()
        .flatten()
}

async fn starting_branch_probe(dir: &Path, expected: Option<&str>) -> Option<String> {
    let commit = match expected {
        Some(commit) => commit.to_owned(),
        None => revision(dir, "HEAD").await.ok()?,
    };
    let branch = current_branch(dir).await?;
    let branch_commit = revision(dir, &format!("refs/heads/{branch}")).await.ok()?;
    if branch_commit != commit || current_branch(dir).await.as_deref() != Some(branch.as_str()) {
        return None;
    }
    Some(branch)
}

pub(super) async fn push_from_objects(
    root: &Path,
    head: &str,
    branch: &str,
    destination: &str,
    credential: Option<&str>,
) -> Result<(), String> {
    use base64::Engine;
    let reference = format!("refs/heads/{branch}");
    git(root, &["check-ref-format", &reference]).await?;
    let objects = git(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ],
    )
    .await?;
    let objects = objects
        .strip_suffix('\n')
        .ok_or("Invalid Git object directory.")?;
    if !Path::new(objects).is_absolute() || objects.contains(['\r', '\n']) {
        return Err("Unsupported Git object directory.".into());
    }
    let transport =
        tempfile::tempdir().map_err(|_| "Could not prepare a temporary Git repository.")?;
    git(transport.path(), &["init", "--bare", "--template=", "."]).await?;
    fs::write(
        transport.path().join("objects/info/alternates"),
        format!("{objects}\n"),
    )
    .map_err(|_| "Could not share the committed Git objects.")?;
    let mut command = git_command();
    command
        .current_dir(transport.path())
        .env("GIT_TERMINAL_PROMPT", "0");
    if let Some(token) = credential {
        let encoded =
            base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{token}"));
        command
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "http.https://github.com/.extraHeader")
            .env(
                "GIT_CONFIG_VALUE_0",
                format!("Authorization: Basic {encoded}"),
            )
            .args([
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.https.allow=always",
                "-c",
                "http.followRedirects=false",
            ]);
    }
    let output = tokio::time::timeout(
        Duration::from_secs(90),
        command
            .args([
                "push",
                "--porcelain",
                "--no-follow-tags",
                "--",
                destination,
                &format!("{head}:{reference}"),
            ])
            .output(),
    )
    .await
    .map_err(|_| "Push timed out. Check the remote branch before retrying.")?
    .map_err(|_| "Could not start Git push.")?;
    if !output.status.success() {
        return Err("Git rejected the push. Check branch protection, write access, and whether the remote branch has newer commits.".into());
    }
    Ok(())
}

pub async fn push_github_branch(
    root: &Path,
    head: &str,
    branch: &str,
    repository: &tiller_integrations::GitHubRepository,
    token: &str,
) -> Result<(), String> {
    push_from_objects(
        root,
        head,
        branch,
        &format!("https://github.com/{}.git", repository.slug()),
        Some(token),
    )
    .await
}

pub async fn commits_behind(dir: &Path, head: &str, target: &str) -> Result<u64, String> {
    if git(dir, &["rev-parse", "--is-shallow-repository"])
        .await?
        .trim()
        != "false"
    {
        return Err("Fetch full repository history to measure branch divergence.".into());
    }
    git(dir, &["rev-list", "--count", &format!("{head}..{target}")])
        .await
        .map_err(|_| "Fetch the target branch to compare its current remote commit.".to_string())?
        .trim()
        .parse()
        .map_err(|_| "Git returned an invalid branch divergence count.".into())
}

pub async fn github_origin(root: &Path) -> Result<tiller_integrations::GitHubRepository, String> {
    const MISSING: &str = "Set this project's origin to a GitHub.com repository to view its issues and pull requests.";
    if !root.canonicalize().is_ok_and(|path| path == root) {
        return Err("The project folder is unavailable.".into());
    }
    let top = git(root, &["rev-parse", "--show-toplevel"])
        .await
        .map_err(|_| MISSING)?;
    if !Path::new(top.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .is_ok_and(|path| path == root)
    {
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

pub(super) use super::project_path::safe_name;

async fn all_files_with_status(dir: &Path) -> Result<(Vec<String>, bool), String> {
    if !git(dir, &["rev-parse", "--show-toplevel"])
        .await
        .is_ok_and(|root| {
            Path::new(root.trim_end_matches(['\r', '\n']))
                .canonicalize()
                .is_ok_and(|path| path == dir)
        })
    {
        let dir = dir.to_owned();
        return tokio::task::spawn_blocking(move || {
            let mut files = Vec::new();
            let mut folders = vec![PathBuf::new()];
            let mut seen = 0;
            let mut incomplete = false;
            while let Some(folder) = folders.pop() {
                let entries = match fs::read_dir(dir.join(&folder)) {
                    Ok(entries) => entries,
                    Err(_) if !folder.as_os_str().is_empty() => {
                        incomplete = true;
                        continue;
                    }
                    Err(_) => return Err("The project folder could not be read.".into()),
                };
                for entry in entries {
                    let entry = match entry {
                        Ok(entry) => entry,
                        Err(_) => {
                            incomplete = true;
                            continue;
                        }
                    };
                    if seen >= 20_000 || files.len() >= 4_000 {
                        files.sort_unstable();
                        return Ok((files, true));
                    }
                    seen += 1;
                    let path = folder.join(entry.file_name());
                    if !safe_name(&path) {
                        continue;
                    }
                    match entry.file_type() {
                        Ok(kind) if kind.is_dir() => folders.push(path),
                        Ok(kind) if kind.is_file() => match path.to_str() {
                            Some(path) => files.push(path.to_owned()),
                            None => incomplete = true,
                        },
                        Ok(_) => {}
                        Err(_) => incomplete = true,
                    }
                }
            }
            files.sort_unstable();
            Ok((files, incomplete))
        })
        .await
        .map_err(|_| "The project folder could not be read.".to_owned())?;
    }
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
    Ok((normalize_paths(&paths), false))
}

pub async fn committed_files(dir: &Path, revision: &str) -> Result<Vec<String>, String> {
    let paths = git(dir, &["ls-tree", "-r", "--name-only", "-z", revision]).await?;
    Ok(normalize_paths(&paths))
}

pub async fn committed_package(dir: &Path, revision: &str) -> Option<serde_json::Value> {
    let text = committed_manifest(dir, revision, "package.json").await?;
    serde_json::from_str(&text).ok()
}

async fn committed_manifest(dir: &Path, revision: &str, filename: &str) -> Option<String> {
    let path = format!("{revision}:{filename}");
    let size = git(dir, &["cat-file", "-s", &path])
        .await
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()?;
    if size > 128_000 {
        return None;
    }
    git(dir, &["cat-file", "blob", &path]).await.ok()
}

pub async fn release_versions(dir: &Path, revision: &str) -> BTreeMap<String, String> {
    let (node, rust, python) = tokio::join!(
        committed_package(dir, revision),
        committed_manifest(dir, revision, "Cargo.toml"),
        committed_manifest(dir, revision, "pyproject.toml")
    );
    let mut versions = BTreeMap::new();
    if let Some(version) = node.as_ref().and_then(|doc| doc["version"].as_str()) {
        versions.insert("package.json · version".into(), version.into());
    }
    for (filename, text, fields) in [
        ("Cargo.toml", rust, &["workspace.package", "package"][..]),
        ("pyproject.toml", python, &["project", "tool.poetry"][..]),
    ] {
        let Some(doc) = text.and_then(|text| toml::from_str::<toml::Table>(&text).ok()) else {
            continue;
        };
        for field in fields {
            let mut table = Some(&doc);
            for part in field.split('.') {
                table = table.and_then(|t| t.get(part)?.as_table());
            }
            if let Some(version) = table.and_then(|t| t.get("version")?.as_str()) {
                versions.insert(format!("{filename} · {field}.version"), version.into());
            }
        }
    }
    versions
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

pub async fn files_with_status(dir: &Path) -> Result<(Vec<String>, bool, bool), String> {
    let (mut paths, incomplete) = all_files_with_status(dir).await?;
    let truncated = paths.len() > 4_000 || (incomplete && paths.len() == 4_000);
    paths.truncate(4_000);
    Ok((paths, truncated, incomplete))
}

pub async fn files(dir: &Path) -> Result<Vec<String>, String> {
    files_with_status(dir).await.map(|(paths, _, _)| paths)
}

#[derive(Debug, serde::Serialize)]
pub struct TreeEntry {
    pub path: String,
    pub kind: &'static str,
}

#[cfg(not(windows))]
pub fn tree(dir: &Path, folder: &str) -> Result<Vec<TreeEntry>, String> {
    use rustix::fs::{AtFlags, Dir, FileType, statat};
    #[cfg(target_os = "linux")]
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};

    let unavailable = || "This project folder could not be read.".to_owned();
    if !folder.is_empty() && !safe_name(Path::new(folder)) {
        return Err(unavailable());
    }
    let root = open_project_root(dir).map_err(|_| unavailable())?;
    let directory = if folder.is_empty() {
        root
    } else {
        #[cfg(target_os = "linux")]
        {
            openat2(
                &root,
                folder,
                OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
            )
            .map_err(|_| unavailable())?
        }
        #[cfg(target_os = "macos")]
        {
            super::macos_project_paths::open_directory(&root, Path::new(folder), false)
                .map_err(|_| unavailable())?
        }
    };
    let mut entries = Vec::new();
    let iterator = Dir::read_from(&directory).map_err(|_| unavailable())?;
    for entry in iterator {
        let entry = entry.map_err(|_| unavailable())?;
        let name = entry.file_name().to_str().map_err(|_| {
            "This folder contains a filename that cannot be displayed as UTF-8.".to_owned()
        })?;
        if matches!(name, "." | "..") {
            continue;
        }
        let path = Path::new(folder).join(name);
        if !safe_name(&path) {
            continue;
        }
        let metadata = match statat(&directory, entry.file_name(), AtFlags::SYMLINK_NOFOLLOW) {
            Ok(metadata) => metadata,
            Err(rustix::io::Errno::NOENT) => continue,
            Err(_) => return Err(unavailable()),
        };
        let kind = match FileType::from_raw_mode(metadata.st_mode) {
            FileType::Directory => "directory",
            FileType::RegularFile => "file",
            _ => continue,
        };
        if let Some(path) = path.to_str() {
            entries.push(TreeEntry {
                path: path.to_owned(),
                kind,
            });
        }
    }
    let ignored = ignored_folders(
        dir,
        entries
            .iter()
            .filter(|entry| entry.kind == "directory")
            .map(|entry| entry.path.as_str()),
    );
    entries.retain(|entry| entry.kind != "directory" || !ignored.contains(&entry.path));
    entries.sort_by(|left, right| {
        (left.kind != "directory")
            .cmp(&(right.kind != "directory"))
            .then_with(|| left.path.cmp(&right.path))
    });
    Ok(entries)
}

/// The listed folders Git ignores, such as build output (target/, .next/, dist/), so the file tree leaves them out.
/// Outside a Git repository, or when Git cannot answer, nothing is left out.
fn ignored_folders<'a>(
    dir: &Path,
    folders: impl Iterator<Item = &'a str>,
) -> std::collections::HashSet<String> {
    use std::io::Write;
    let input: Vec<u8> = folders.flat_map(|f| f.bytes().chain([0])).collect();
    if input.is_empty() {
        return Default::default();
    }
    let mut command = git_std_command();
    let child = command
        .current_dir(dir)
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return Default::default();
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(&input);
    }
    match child.wait_with_output() {
        // 0: some are ignored; 1: none are; anything else (not a repository) leaves the tree as it is.
        Ok(output) if output.status.code() == Some(0) => output
            .stdout
            .split(|b| *b == 0)
            .filter(|p| !p.is_empty())
            .map(|p| String::from_utf8_lossy(p).into_owned())
            .collect(),
        _ => Default::default(),
    }
}

/// Returns Git working-tree status for display; this is not a per-agent attribution.
pub async fn tree_status(dir: &Path) -> Result<serde_json::Value, String> {
    let output = git(
        dir,
        &[
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await?;
    let mut records = output.split('\0');
    let mut entries = BTreeMap::new();
    while let Some(record) = records.next() {
        let bytes = record.as_bytes();
        if bytes.len() < 4 || bytes[2] != b' ' {
            continue;
        }
        let status = &record[..2];
        let path = &record[3..];
        if status.contains('R') || status.contains('C') {
            records.next();
        }
        if !safe_name(Path::new(path)) {
            continue;
        }
        let label = if status == "??" {
            "untracked"
        } else if status.contains('U') || status == "AA" || status == "DD" {
            "conflict"
        } else if status.contains('D') {
            "deleted"
        } else if status.contains('A') {
            "added"
        } else {
            "modified"
        };
        entries.insert(path.to_owned(), label);
    }
    Ok(serde_json::json!({"entries": entries}))
}

/// Search file names without relying on the legacy 4,000-file quick-open index.
pub fn find_files(dir: &Path, query: &str) -> Result<serde_json::Value, String> {
    let needle = query.to_lowercase();
    let mut folders = std::collections::VecDeque::from([String::new()]);
    let mut paths = Vec::new();
    let mut visited = 0usize;
    let mut limited = false;
    let mut incomplete = false;
    while let Some(folder) = folders.pop_front() {
        let entries = match tree(dir, &folder) {
            Ok(entries) => entries,
            Err(error) if folder.is_empty() => return Err(error),
            Err(_) => {
                incomplete = true;
                continue;
            }
        };
        for entry in entries {
            visited += 1;
            if visited > 100_000 {
                limited = true;
                break;
            }
            if entry.kind == "directory" {
                // A folder that marks itself a cache (CACHEDIR.TAG: Cargo's target folders, among others) is build
                // output, never a file the search should offer (preview 3245ba7 listed target-p10/debug first).
                if dir.join(&entry.path).join("CACHEDIR.TAG").is_file() {
                    continue;
                }
                folders.push_back(entry.path);
            } else if entry.path.to_lowercase().contains(&needle) {
                if paths.len() == 200 {
                    limited = true;
                    break;
                }
                paths.push(entry.path);
            }
        }
        if limited {
            break;
        }
    }
    paths.sort();
    Ok(serde_json::json!({"paths": paths, "limited": limited, "incomplete": incomplete}))
}

#[cfg(target_os = "linux")]
fn tree_parent<'a>(
    dir: &Path,
    requested: &'a str,
) -> Result<(rustix::fd::OwnedFd, &'a std::ffi::OsStr), String> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let path = Path::new(requested);
    if !safe_name(path) {
        return Err("Choose a path inside the working project.".into());
    }
    let root = open_project_root(dir).map_err(|_| "The working project could not be opened.")?;
    let folder = path
        .parent()
        .filter(|part| !part.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = openat2(
        &root,
        folder,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_XDEV,
    )
    .map_err(|_| "The parent folder could not be opened.")?;
    Ok((
        parent,
        path.file_name().ok_or("Choose a file or folder name.")?,
    ))
}

#[cfg(target_os = "macos")]
fn tree_parent<'a>(
    dir: &Path,
    requested: &'a str,
) -> Result<(rustix::fd::OwnedFd, &'a std::ffi::OsStr), String> {
    let path = Path::new(requested);
    if !safe_name(path) {
        return Err("Choose a path inside the working project.".into());
    }
    let root = open_project_root(dir).map_err(|_| "The working project could not be opened.")?;
    let folder = path
        .parent()
        .filter(|part| !part.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let parent = super::macos_project_paths::open_directory(&root, folder, true)
        .map_err(|_| "The parent folder could not be opened.")?;
    Ok((
        parent,
        path.file_name().ok_or("Choose a file or folder name.")?,
    ))
}

#[cfg(not(windows))]
pub fn tree_create(dir: &Path, path: &str, directory: bool) -> Result<(), String> {
    use rustix::fs::{Mode, OFlags, fsync, mkdirat, openat};
    let (parent, name) = tree_parent(dir, path)?;
    if directory {
        mkdirat(&parent, name, Mode::from_raw_mode(0o777))
            .map_err(|_| "Could not create the folder. It may already exist or be read-only.")?;
    } else {
        let file = openat(
            &parent,
            name,
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::from_raw_mode(0o666),
        )
        .map_err(|_| "Could not create the file. It may already exist or be read-only.")?;
        fsync(&file).map_err(|_| "The file was created, but its contents could not be synced.")?;
    }
    fsync(&parent).map_err(|_| "The item was created, but the folder could not be synced.")?;
    Ok(())
}

#[cfg(not(windows))]
pub fn tree_rename(dir: &Path, source: &str, destination: &str) -> Result<(), String> {
    use rustix::fs::{AtFlags, FileType, fsync, statat};
    #[cfg(target_os = "linux")]
    use rustix::fs::{RenameFlags, renameat_with};
    let (from, name) = tree_parent(dir, source)?;
    let (to, target) = tree_parent(dir, destination)?;
    let metadata = statat(&from, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|_| "The selected item is unavailable.")?;
    if !matches!(
        FileType::from_raw_mode(metadata.st_mode),
        FileType::RegularFile | FileType::Directory
    ) {
        return Err("Choose a regular file or folder.".into());
    }
    #[cfg(target_os = "linux")]
    let rename =
        renameat_with(&from, name, &to, target, RenameFlags::NOREPLACE).map_err(io::Error::from);
    #[cfg(target_os = "macos")]
    let rename = super::macos_project_paths::rename_exclusive(&from, name, &to, target);
    rename.map_err(|_| "Could not rename the item. The destination may exist or be read-only.")?;
    fsync(&from)
        .and_then(|_| fsync(&to))
        .map_err(|_| "The item was renamed, but its folders could not be synced.")?;
    Ok(())
}

/// Delete a project item without following symlinks. Errors may leave a partial deletion.
#[cfg(not(windows))]
pub fn tree_delete(dir: &Path, path: &str) -> Result<(), String> {
    use rustix::fs::{AtFlags, Dir, FileType, fsync, statat, unlinkat};
    #[cfg(target_os = "linux")]
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    fn remove(
        parent: &rustix::fd::OwnedFd,
        name: &std::ffi::OsStr,
        depth: usize,
        count: &mut usize,
    ) -> Result<(), String> {
        *count += 1;
        if depth > 128 || *count > 100_000 {
            return Err(
                "Deletion stopped at the safety limit; some items may already have been removed."
                    .into(),
            );
        }
        let stat = statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)
            .map_err(|_| "The item could not be read; some items may already have been removed.")?;
        if FileType::from_raw_mode(stat.st_mode) == FileType::Directory {
            #[cfg(target_os = "linux")]
            let folder = openat2(
                parent,
                name,
                OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_XDEV,
            )
            .map_err(
                |_| "The folder could not be opened; some items may already have been removed.",
            )?;
            #[cfg(target_os = "macos")]
            let folder = super::macos_project_paths::open_directory(parent, Path::new(name), true)
                .map_err(
                    |_| "The folder could not be opened; some items may already have been removed.",
                )?;
            let iterator = Dir::read_from(&folder).map_err(
                |_| "The folder could not be read; some items may already have been removed.",
            )?;
            for entry in iterator {
                let entry = entry.map_err(
                    |_| "The folder could not be read; some items may already have been removed.",
                )?;
                let bytes = entry.file_name().to_bytes();
                if bytes == b"." || bytes == b".." {
                    continue;
                }
                use std::os::unix::ffi::OsStrExt;
                remove(
                    &folder,
                    std::ffi::OsStr::from_bytes(bytes),
                    depth + 1,
                    count,
                )?;
            }
            unlinkat(parent, name, AtFlags::REMOVEDIR).map_err(
                |_| "The folder could not be removed; some items may already have been removed.",
            )?;
        } else {
            unlinkat(parent, name, AtFlags::empty()).map_err(
                |_| "The item could not be removed; some items may already have been removed.",
            )?;
        }
        Ok(())
    }
    let (parent, name) = tree_parent(dir, path)?;
    // Only regular files and folders can be chosen in the tree.
    let kind = statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|_| "The selected item is unavailable.")?;
    if !matches!(
        FileType::from_raw_mode(kind.st_mode),
        FileType::RegularFile | FileType::Directory
    ) {
        return Err("Choose a regular file or folder.".into());
    }
    remove(&parent, name, 0, &mut 0)?;
    fsync(&parent)
        .map_err(|_| "The item was deleted, but the folder could not be synced.".to_owned())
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

#[cfg(not(windows))]
pub(super) type ProjectDirectory = rustix::fd::OwnedFd;
#[cfg(windows)]
pub(super) type ProjectDirectory = cap_std::fs::Dir;

#[cfg(target_os = "linux")]
pub(super) fn open_project_root(dir: &Path) -> rustix::io::Result<ProjectDirectory> {
    use rustix::fs::{CWD, Mode, OFlags, ResolveFlags, openat2};
    openat2(
        CWD,
        dir,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )
}

#[cfg(target_os = "macos")]
pub(super) fn open_project_root(dir: &Path) -> io::Result<ProjectDirectory> {
    super::macos_project_paths::open_root(dir)
}

#[cfg(windows)]
pub(super) fn open_project_root(dir: &Path) -> io::Result<ProjectDirectory> {
    super::guarded_dir::open_absolute(dir)
}

#[cfg(not(windows))]
fn editor_parent<'a>(
    dir: &Path,
    requested: &'a str,
) -> Result<(rustix::fd::OwnedFd, &'a std::ffi::OsStr), EditorError> {
    #[cfg(target_os = "linux")]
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
    #[cfg(target_os = "linux")]
    let parent = openat2(
        root,
        folder,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map_err(|_| EditorError::Unavailable("The file folder could not be opened."))?;
    #[cfg(target_os = "macos")]
    let parent = super::macos_project_paths::open_directory(&root, folder, false)
        .map_err(|_| EditorError::Unavailable("The file folder could not be opened."))?;
    Ok((parent, path.file_name().ok_or(outside)?))
}

#[cfg(not(windows))]
fn editor_contents(
    parent: &rustix::fd::OwnedFd,
    name: &std::ffi::OsStr,
    writable: bool,
) -> Result<(EditorFile, fs::Metadata), EditorError> {
    use rustix::fs::OFlags;
    #[cfg(target_os = "linux")]
    use rustix::fs::{Mode, ResolveFlags, openat2};
    use sha2::{Digest, Sha256};
    let unavailable = || EditorError::Unavailable(EDITOR_LIMIT_NOTICE);
    let flags = (if writable {
        OFlags::RDWR
    } else {
        OFlags::RDONLY
    }) | OFlags::NONBLOCK
        | OFlags::CLOEXEC;
    #[cfg(target_os = "linux")]
    let file = openat2(
        parent,
        name,
        flags,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS,
    )
    .map(fs::File::from)
    .map_err(|_| EditorError::Unavailable("The file no longer exists or is linked."))?;
    #[cfg(target_os = "macos")]
    let file = super::macos_project_paths::open_beneath(parent, Path::new(name), flags, false)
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

#[cfg(not(windows))]
pub fn editor_file(dir: &Path, requested: &str) -> Result<EditorFile, EditorError> {
    let (parent, name) = editor_parent(dir, requested)?;
    editor_contents(&parent, name, false).map(|(file, _)| file)
}

#[cfg(not(windows))]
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
    let (paths, incomplete) = all_files_with_status(dir).await?;
    let dir = dir.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut hits = Vec::new();
        for path in paths.into_iter().filter(|path| {
            let path = path.to_lowercase();
            filter
                .split_whitespace()
                .all(|term| match term.strip_prefix("ext:") {
                    Some(term) => {
                        let extension = term.trim_start_matches('.');
                        !extension.is_empty()
                            && Path::new(&path)
                                .extension()
                                .and_then(|value| value.to_str())
                                == Some(extension)
                    }
                    None => path.contains(term),
                })
        }) {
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
                        return serde_json::json!({"hits":hits,"limited":true,"incomplete":incomplete});
                    }
                    hits.push(serde_json::json!({"path":path,"line":index+1,"excerpt":excerpt}));
                }
            }
        }
        serde_json::json!({"hits":hits,"limited":false,"incomplete":incomplete})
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
    read_limited(
        open_readable_file(dir, requested, limit, description)?,
        limit,
        description,
    )
}

#[cfg(target_os = "linux")]
pub(super) fn read_file_on_mount(
    root: &ProjectDirectory,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<Vec<u8>, String> {
    let file = open_readable_at(
        root,
        requested,
        limit,
        description,
        rustix::fs::ResolveFlags::NO_XDEV,
    )?;
    read_limited(file, limit, description)
}

#[cfg(target_os = "macos")]
pub(super) fn read_file_on_mount(
    root: &ProjectDirectory,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<Vec<u8>, String> {
    read_limited(
        open_readable_macos(root, requested, limit, description, true)?,
        limit,
        description,
    )
}

#[cfg(windows)]
pub(super) fn read_file_on_mount(
    root: &ProjectDirectory,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<Vec<u8>, String> {
    if !safe_name(Path::new(requested)) {
        return Err("This file is outside the project browser.".into());
    }
    let file = super::guarded_dir::open_regular(root, Path::new(requested), limit, true)
        .map_err(|_| description.to_owned())?;
    read_limited(file, limit, description)
}

fn read_limited(file: fs::File, limit: u64, description: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The file could not be read.")?;
    if bytes.len() as u64 > limit {
        return Err(description.into());
    }
    Ok(bytes)
}

#[cfg(target_os = "linux")]
fn open_readable_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<fs::File, String> {
    let root = open_project_root(dir).map_err(|_| "The project folder could not be opened.")?;
    open_readable_at(
        root,
        requested,
        limit,
        description,
        rustix::fs::ResolveFlags::empty(),
    )
}

#[cfg(target_os = "macos")]
fn open_readable_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<fs::File, String> {
    let root = open_project_root(dir).map_err(|_| "The project folder could not be opened.")?;
    open_readable_macos(&root, requested, limit, description, false)
}

#[cfg(target_os = "macos")]
fn open_readable_macos(
    root: &ProjectDirectory,
    requested: &str,
    limit: u64,
    description: &str,
    same_volume: bool,
) -> Result<fs::File, String> {
    use rustix::fs::OFlags;
    let path = Path::new(requested);
    if !safe_name(path) {
        return Err("This file is outside the project browser.".into());
    }
    let file = super::macos_project_paths::open_beneath(
        root,
        path,
        OFlags::RDONLY | OFlags::NONBLOCK,
        same_volume,
    )
    .map(fs::File::from)
    .map_err(|_| "File not found or outside the project browser.")?;
    let metadata = file.metadata().map_err(|_| "File not found.")?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > limit {
        return Err(description.into());
    }
    Ok(file)
}

#[cfg(windows)]
fn open_readable_file(
    dir: &Path,
    requested: &str,
    limit: u64,
    description: &str,
) -> Result<fs::File, String> {
    if !safe_name(Path::new(requested)) {
        return Err("This file is outside the project browser.".into());
    }
    let root = super::guarded_dir::open_absolute(dir)
        .map_err(|_| "The project folder could not be opened.")?;
    super::guarded_dir::open_regular(&root, Path::new(requested), limit, true)
        .map_err(|_| description.to_owned())
}

#[cfg(target_os = "linux")]
fn open_readable_at(
    root: impl rustix::fd::AsFd,
    requested: &str,
    limit: u64,
    description: &str,
    extra_flags: rustix::fs::ResolveFlags,
) -> Result<fs::File, String> {
    use rustix::fs::{Mode, OFlags, ResolveFlags, openat2};
    let relative = Path::new(requested);
    if !safe_name(relative) {
        return Err("This file is outside the project browser.".into());
    }
    let opened = openat2(
        root,
        relative,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | extra_flags,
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

pub async fn proposal_files(root: &Path, patch: &str) -> Result<BTreeMap<String, String>, String> {
    if !patch.starts_with("diff --git ") || patch.len() > 2_000_000 {
        return Err("Pi needs to return a Git unified diff of at most 2 MB.".into());
    }
    let mut starts = vec![0];
    starts.extend(
        patch
            .match_indices("\ndiff --git ")
            .map(|(offset, _)| offset + 1),
    );
    starts.push(patch.len());
    if starts.len() > 201 {
        return Err("A proposal can change at most 200 files.".into());
    }
    let mut files = BTreeMap::new();
    for region in starts.windows(2) {
        let diff = &patch[region[0]..region[1]];
        if diff.chars().count() > 175_000
            || diff.lines().any(|line| {
                line.starts_with("rename ")
                    || line.starts_with("copy ")
                    || line.starts_with("GIT binary patch")
                    || (line.contains("mode ")
                        && !line.starts_with([' ', '+', '-'])
                        && line
                            .split_whitespace()
                            .last()
                            .is_some_and(|mode| matches!(mode, "120000" | "160000")))
            })
        {
            return Err("Propose text file changes within the preview limit. Renames, binary files, symbolic links and submodules are unsupported.".into());
        }
        let stats = git_patch(root, diff, &["--numstat", "-z"]).await?;
        let path = proposal_path(&stats)?;
        let reverse = git_patch(root, diff, &["--reverse", "--numstat", "-z"]).await?;
        let reverse_path = proposal_path(&reverse)?;
        if reverse_path == "dev/null"
            && diff.lines().any(|line| line == "--- /dev/null")
            && !diff.lines().any(|line| line.starts_with("new file mode "))
        {
            return Err(format!(
                "The proposed patch is malformed. The new file {path} is missing a new file mode header."
            ));
        }
        if reverse_path != path
            || !safe_name(Path::new(path))
            || files.insert(path.to_owned(), diff.to_owned()).is_some()
        {
            return Err(
                "The proposal contains an unsafe, renamed or duplicate project path.".into(),
            );
        }
    }
    Ok(files)
}

/// Fill in Git's regular-file mode for an unambiguous text creation.
/// Leave other metadata and path layouts to Git and the proposal validator.
pub fn normalize_new_file_headers(patch: &str) -> (String, usize) {
    let mut lines = patch.split_inclusive('\n');
    let mut normalized = String::with_capacity(patch.len());
    let mut count = 0;
    while let Some(line) = lines.next() {
        normalized.push_str(line);
        let Some((old, new)) = line
            .trim_end_matches('\n')
            .strip_prefix("diff --git a/")
            .and_then(|paths| paths.split_once(" b/"))
        else {
            continue;
        };
        if old != new
            || new
                .chars()
                .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '"' | '\\'))
            || !safe_name(Path::new(new))
        {
            continue;
        }
        let mut next = lines.clone();
        if next.next() == Some("--- /dev/null\n")
            && next
                .next()
                .and_then(|line| line.strip_prefix("+++ b/"))
                .and_then(|path| path.strip_suffix('\n'))
                == Some(new)
            && next
                .next()
                .is_some_and(|line| line.starts_with("@@ -0,0 +"))
        {
            normalized.push_str("new file mode 100644\n");
            count += 1;
        }
    }
    (normalized, count)
}

/// Count the lines in each model-written hunk without changing its coordinates,
/// file metadata, or body. Git still validates the result against the project.
pub fn recount_proposal(patch: &str) -> (String, usize) {
    fn range(input: &str) -> Option<(&str, usize)> {
        let (start, count) = match input.split_once(',') {
            Some((start, count)) => (start, count.parse().ok()?),
            None => (input, 1),
        };
        start.parse::<usize>().ok()?;
        Some((start, count))
    }

    fn hunk_header(line: &str) -> Option<(&str, usize, &str, usize, &str)> {
        let (old, rest) = line.strip_prefix("@@ -")?.split_once(" +")?;
        let (new, suffix) = rest.split_once(" @@")?;
        let (old_start, old_count) = range(old)?;
        let (new_start, new_count) = range(new)?;
        Some((old_start, old_count, new_start, new_count, suffix))
    }

    let mut lines = patch.split_inclusive('\n').peekable();
    let mut corrected = String::with_capacity(patch.len());
    let mut changes = 0;
    while let Some(line) = lines.next() {
        let Some((old_start, old_count, new_start, new_count, suffix)) = hunk_header(line) else {
            corrected.push_str(line);
            continue;
        };
        let mut consumed = 0;
        let mut produced = 0;
        let mut body = Vec::new();
        while let Some(next) = lines.peek() {
            match next.as_bytes().first() {
                Some(b' ') => {
                    consumed += 1;
                    produced += 1;
                }
                Some(b'-') => consumed += 1,
                Some(b'+') => produced += 1,
                Some(b'\\') if next.trim_end() == "\\ No newline at end of file" => {}
                _ => break,
            }
            body.push(lines.next().expect("the hunk body line was peeked"));
        }
        if (consumed, produced) != (old_count, new_count) && (consumed != 0 || produced != 0) {
            use std::fmt::Write;
            let _ = write!(
                corrected,
                "@@ -{old_start},{consumed} +{new_start},{produced} @@{suffix}"
            );
            changes += 1;
        } else {
            corrected.push_str(line);
        }
        for line in body {
            corrected.push_str(line);
        }
    }
    (corrected, changes)
}

fn proposal_path(stats: &[u8]) -> Result<&str, String> {
    let record = std::str::from_utf8(stats).map_err(|_| "The proposal has a non-UTF-8 path.")?;
    let record = record
        .strip_suffix('\0')
        .ok_or("The proposal did not describe a file.")?;
    let mut columns = record.splitn(3, '\t');
    let count = |part: Option<&str>| part.is_some_and(|value| value.parse::<usize>().is_ok());
    if !count(columns.next()) || !count(columns.next()) {
        return Err("Only text changes can be proposed.".into());
    }
    let path = columns.next().ok_or("A patch is missing its path.")?;
    if path.chars().any(char::is_control) {
        return Err("The proposal contains an invalid project path.".into());
    }
    Ok(path)
}

pub async fn check_patch(root: &Path, patch: &str) -> Result<(), String> {
    git_patch(root, patch, &["--check"]).await.map(|_| ())
}

pub async fn apply_patch(root: &Path, patch: String) -> Result<(), String> {
    git_patch(root, &patch, &[]).await.map(|_| ())
}

pub async fn verify_applied(root: &Path, patch: &str) -> bool {
    git_patch(root, patch, &["--reverse", "--check"])
        .await
        .is_ok()
}

async fn git_patch(root: &Path, patch: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    if patch.is_empty() || patch.len() > 2_000_000 {
        return Err("Select changes totaling at most 2 MB.".into());
    }
    let mut command = git_command();
    command
        .current_dir(root)
        .args(["apply", "--binary", "--whitespace=nowarn"]);
    command.args(args);
    let mut child = command
        .arg("-")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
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
        let detail = problem.trim();
        if detail.contains("corrupt patch")
            || detail.contains("patch fragment without header")
            || detail.contains("unrecognized input")
            || detail.contains("No valid patches")
        {
            return Err(format!(
                "The proposed patch is malformed. Tiller could not validate it and did not apply changes. {detail}"
            ));
        }
        if detail.contains("patch does not apply")
            || detail.contains("already exists in working directory")
            || detail.contains("does not exist in working directory")
            || detail.contains(": No such file or directory")
        {
            return Err(format!(
                "The patch does not match the working project. Review the affected files for changes before applying again. {detail}"
            ));
        }
        return Err(format!("Git rejected the selected patch. {detail}"));
    }
    written.map_err(|_| "Git did not read the complete patch.")?;
    Ok(output.stdout)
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

pub(super) fn shell_trap(command: &str) -> bool {
    command.split([';', '|', '&', '\n']).any(|segment| {
        let mut words = segment.split_ascii_whitespace();
        words.any(|w| w.rsplit('/').next() == Some("pkill"))
            && words.any(|flag| {
                flag == "--full"
                    || flag.starts_with('-') && !flag.starts_with("--") && flag.contains('f')
            })
    })
}

pub(super) use super::command_isolation::{project_sandbox, verification_sandbox};

async fn sandbox_command(
    dir: &Path,
    plan: &tiller_core::VerificationPlan,
    timeout: Duration,
    bundled_node: Option<&Path>,
) -> io::Result<(bool, String)> {
    if shell_trap(&plan.test) || shell_trap(&plan.setup) {
        return Err(io::Error::other(
            "The check can terminate its own shell. Target a process ID instead.",
        ));
    }
    verification_output(
        verification_sandbox(dir, plan, bundled_node, true)?,
        plan,
        timeout,
    )
    .await
}
pub(super) async fn verification_output(
    mut sandbox: Command,
    plan: &tiller_core::VerificationPlan,
    timeout: Duration,
) -> io::Result<(bool, String)> {
    const STARTED: &str = "TILLER_SANDBOX_STARTED\n";
    const RUNTIMES_READY: &str = "TILLER_RUNTIMES_READY\n";
    const READY: &str = "TILLER_TEST_STARTED\n";
    let output = tokio::time::timeout(timeout, sandbox.output())
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Isolated command timed out"))??;
    let stdout = String::from_utf8_lossy(&output.stdout);
    fn display(s: &str, limit: usize) -> String {
        if tiller_channel::private(s) {
            "[private command output redacted]".into()
        } else {
            s.chars().take(limit).collect()
        }
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let Some(stdout) = stdout.strip_prefix(STARTED) else {
        return Err(io::Error::other(format!(
            "The isolated command could not start. {}",
            display(&stderr, 1200)
        )));
    };
    let Some(stdout) = stdout.strip_prefix(RUNTIMES_READY) else {
        let details: String = display(&stderr, 1000);
        return Err(io::Error::other(format!(
            "Pinned runtime check failed. {details}"
        )));
    };
    let Some(stdout) = stdout.strip_prefix(READY) else {
        let details: String = display(&stderr, 4000);
        return Err(io::Error::other(format!(
            "Dependency setup failed. {details}"
        )));
    };
    let mut text = if plan.setup.is_empty() {
        String::new()
    } else {
        "Dependency setup completed.\n".into()
    };
    text.push_str(&display(stdout, 12000));
    text.push_str(&display(&stderr, 6000));
    Ok((output.status.success(), text))
}

#[cfg(test)]
mod tests {
    use super::{
        apply_patch, change_paths, file_patch, git, output_state, prepare, revision, safe_name,
    };
    use std::{fs, path::Path};

    #[tokio::test]
    async fn content_search_reports_an_incomplete_non_git_scan() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..4107 {
            fs::write(
                root.path().join(format!("file-{index:04}.txt")),
                "nothing relevant",
            )
            .unwrap();
        }
        let result = super::search(root.path(), "needle".into(), String::new())
            .await
            .unwrap();
        assert_eq!(result["hits"], serde_json::json!([]));
        assert_eq!(result["limited"], false);
        assert_eq!(result["incomplete"], true);
    }

    #[tokio::test]
    async fn tree_status_reports_real_working_tree_changes() {
        let root = tempfile::tempdir().unwrap();
        super::git(root.path(), &["init", "-q"]).await.unwrap();
        fs::write(root.path().join("tracked.txt"), "original").unwrap();
        super::git(root.path(), &["add", "tracked.txt"])
            .await
            .unwrap();
        super::git(
            root.path(),
            &[
                "-c",
                "user.name=Tiller",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "fixture",
            ],
        )
        .await
        .unwrap();
        fs::write(root.path().join("tracked.txt"), "changed").unwrap();
        fs::write(root.path().join("new.txt"), "new").unwrap();
        #[cfg(unix)]
        {
            let monitor = root.path().join("monitor.sh");
            use std::os::unix::fs::PermissionsExt;
            fs::write(&monitor, "#!/bin/sh\ntouch monitor-ran\n").unwrap();
            fs::set_permissions(&monitor, fs::Permissions::from_mode(0o755)).unwrap();
            super::git(
                root.path(),
                &["config", "core.fsmonitor", monitor.to_str().unwrap()],
            )
            .await
            .unwrap();
        }
        let status = super::tree_status(root.path()).await.unwrap();
        assert!(!root.path().join("monitor-ran").exists());
        assert_eq!(status["entries"]["tracked.txt"], "modified");
        assert_eq!(status["entries"]["new.txt"], "untracked");
    }

    #[test]
    #[cfg(unix)]
    fn tree_delete_removes_nested_items_without_following_symlinks() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("keep"), "safe").unwrap();
        fs::create_dir_all(root.path().join("folder/nested")).unwrap();
        fs::write(root.path().join("folder/nested/file"), "x").unwrap();
        symlink(other.path(), root.path().join("folder/link")).unwrap();
        super::tree_delete(root.path(), "folder").unwrap();
        assert!(!root.path().join("folder").exists());
        assert_eq!(
            fs::read_to_string(other.path().join("keep")).unwrap(),
            "safe"
        );
        assert!(super::tree_delete(root.path(), "../keep").is_err());
    }

    #[test]
    #[cfg(unix)]
    fn tree_creates_and_renames_without_overwriting_or_escaping() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        super::tree_create(root.path(), "folder", true).unwrap();
        super::tree_create(root.path(), "folder/new.txt", false).unwrap();
        fs::write(root.path().join("folder/new.txt"), "keep").unwrap();
        fs::write(root.path().join("folder/existing.txt"), "other").unwrap();
        assert!(super::tree_create(root.path(), "folder/new.txt", false).is_err());
        assert!(super::tree_rename(root.path(), "folder/new.txt", "folder/existing.txt").is_err());
        assert_eq!(
            fs::read_to_string(root.path().join("folder/new.txt")).unwrap(),
            "keep"
        );
        assert_eq!(
            fs::read_to_string(root.path().join("folder/existing.txt")).unwrap(),
            "other"
        );
        super::tree_rename(root.path(), "folder/new.txt", "folder/renamed.txt").unwrap();
        assert_eq!(
            fs::read_to_string(root.path().join("folder/renamed.txt")).unwrap(),
            "keep"
        );
        symlink(outside.path(), root.path().join("link")).unwrap();
        assert!(super::tree_create(root.path(), "link/escape.txt", false).is_err());
        assert!(super::tree_rename(root.path(), "folder/renamed.txt", "../escape.txt").is_err());
        assert!(!outside.path().join("escape.txt").exists());
    }

    #[test]
    fn tree_leaves_out_folders_git_ignores() {
        let root = tempfile::tempdir().unwrap();
        let run = |args: &[&str]| {
            assert!(
                std::process::Command::new("git")
                    .current_dir(root.path())
                    .args(args)
                    .env("GIT_CONFIG_GLOBAL", "/dev/null")
                    .env("GIT_CONFIG_NOSYSTEM", "1")
                    .output()
                    .unwrap()
                    .status
                    .success()
            )
        };
        run(&["init", "-q"]);
        fs::write(root.path().join(".gitignore"), "target/\n.next/\n*.log\n").unwrap();
        for folder in ["target", ".next", "src", "src/target"] {
            fs::create_dir_all(root.path().join(folder)).unwrap();
        }
        fs::write(root.path().join("run.log"), "x").unwrap();
        let names = |folder: &str| {
            super::tree(root.path(), folder)
                .unwrap()
                .into_iter()
                .map(|entry| entry.path)
                .collect::<Vec<_>>()
        };
        // Ignored folders (build output) are left out; an ignored file stays, since it may be a local setting you open.
        assert_eq!(names(""), vec!["src", ".gitignore", "run.log"]);
        assert!(names("src").is_empty());
    }

    #[test]
    #[cfg(unix)]
    fn tree_lists_large_directories_and_refuses_escape() {
        use std::os::unix::fs::symlink;
        let root = tempfile::tempdir().unwrap();
        let external = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("nested")).unwrap();
        fs::write(root.path().join("nested/inside.txt"), "ok").unwrap();
        fs::write(root.path().join(".env"), "private").unwrap();
        symlink(external.path(), root.path().join("outside")).unwrap();
        for index in 0..4107 {
            fs::write(root.path().join(format!("file-{index:04}.txt")), "x").unwrap();
        }
        let entries = super::tree(root.path(), "").unwrap();
        assert_eq!(
            entries.iter().filter(|entry| entry.kind == "file").count(),
            4107
        );
        assert!(
            entries
                .iter()
                .any(|entry| entry.path == "nested" && entry.kind == "directory")
        );
        assert!(
            !entries
                .iter()
                .any(|entry| entry.path == ".env" || entry.path == "outside")
        );
        assert_eq!(
            super::tree(root.path(), "nested").unwrap()[0].path,
            "nested/inside.txt"
        );
        let result = super::find_files(root.path(), "file-4106").unwrap();
        assert_eq!(result["paths"], serde_json::json!(["file-4106.txt"]));
        assert_eq!(result["limited"], false);
        assert_eq!(result["incomplete"], false);
        fs::create_dir(root.path().join("broken")).unwrap();
        use std::os::unix::ffi::OsStringExt;
        fs::write(
            root.path()
                .join("broken")
                .join(std::ffi::OsString::from_vec(vec![0xff])),
            "x",
        )
        .unwrap();
        let partial = super::find_files(root.path(), "file-4106").unwrap();
        assert_eq!(partial["paths"], serde_json::json!(["file-4106.txt"]));
        assert_eq!(partial["incomplete"], true);
        assert!(super::tree(root.path(), "../outside").is_err());
        assert!(super::tree(root.path(), "outside").is_err());
    }

    #[test]
    fn find_files_skips_build_output_and_dependency_folders() {
        // Preview 3245ba7: Ctrl K "settings" listed Cargo build output under target-p10/debug before any source file.
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("crates/desktop/tests")).unwrap();
        fs::write(root.path().join("crates/desktop/tests/pi_settings.rs"), "x").unwrap();
        fs::create_dir_all(root.path().join("target-p10/debug/deps")).unwrap();
        fs::write(
            root.path().join("target-p10/CACHEDIR.TAG"),
            "Signature: 8a477f597d28d172789f06886806bc55",
        )
        .unwrap();
        fs::write(
            root.path().join("target-p10/debug/deps/pi_settings-30f9.d"),
            "x",
        )
        .unwrap();
        fs::create_dir_all(root.path().join("web/node_modules/pkg")).unwrap();
        fs::write(root.path().join("web/node_modules/pkg/pi_settings.js"), "x").unwrap();
        let result = super::find_files(root.path(), "pi_settings").unwrap();
        assert_eq!(
            result["paths"],
            serde_json::json!(["crates/desktop/tests/pi_settings.rs"])
        );
    }

    #[test]
    #[cfg(unix)]
    fn tree_reports_names_that_are_not_valid_utf8() {
        use std::os::unix::ffi::OsStringExt;
        let root = tempfile::tempdir().unwrap();
        let name = std::ffi::OsString::from_vec(vec![0xff]);
        fs::write(root.path().join(name), "x").unwrap();
        let error = super::tree(root.path(), "").unwrap_err();
        assert!(error.contains("UTF-8"));
    }

    #[cfg(unix)]
    #[test]
    fn scoped_worktree_rejects_links_missing_folders_and_parent_traversal() {
        use std::os::unix::fs::symlink;
        let checkout = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir(checkout.path().join("inside")).unwrap();
        symlink(outside.path(), checkout.path().join("link")).unwrap();
        assert!(super::scoped_worktree_path(checkout.path(), Path::new("link")).is_err());
        assert!(super::scoped_worktree_path(checkout.path(), Path::new("missing")).is_err());
        assert!(super::scoped_worktree_path(checkout.path(), Path::new("../outside")).is_err());
        assert_eq!(
            super::scoped_worktree_path(checkout.path(), Path::new("inside")).unwrap(),
            checkout.path().canonicalize().unwrap().join("inside")
        );
    }

    #[tokio::test]
    async fn optional_agent_worktree_uses_committed_head_and_removes_unpublished_checkouts() {
        let project = tempfile::tempdir().unwrap();
        let runtime = tempfile::tempdir().unwrap();
        git(project.path(), &["init", "-q"]).await.unwrap();
        fs::write(project.path().join("source"), "committed").unwrap();
        git(project.path(), &["add", "source"]).await.unwrap();
        git(
            project.path(),
            &[
                "-c",
                "user.name=Tiller",
                "-c",
                "user.email=test@example.invalid",
                "commit",
                "-qm",
                "setup",
            ],
        )
        .await
        .unwrap();
        fs::write(project.path().join("source"), "unsaved change").unwrap();
        let checkout = super::agent_worktree(project.path(), runtime.path())
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(checkout.path.join("source")).unwrap(),
            "committed"
        );
        assert!(!checkout.path.starts_with(runtime.path()));
        #[cfg(target_os = "linux")]
        {
            let plan = tiller_core::VerificationPlan {
                setup: String::new(),
                test: "grep -qx committed source".into(),
                runtimes: Default::default(),
            };
            let mut sandbox =
                super::verification_sandbox(&checkout.path, &plan, None, true).unwrap();
            sandbox.env("TILLER_PRIVATE_ROOT", runtime.path());
            assert!(
                super::verification_output(sandbox, &plan, std::time::Duration::from_secs(20))
                    .await
                    .unwrap()
                    .0
            );
        }
        let path = checkout.path.clone();
        drop(checkout);
        assert!(!path.exists());
        assert_eq!(
            fs::read_to_string(project.path().join("source")).unwrap(),
            "unsaved change"
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn plain_project_folder_supports_browsing_and_excludes_private_paths() {
        use std::os::unix::fs::symlink;
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::write(root.join("index.html"), "<h1>Hello</h1>").unwrap();
        fs::write(root.join(".env.local"), "private").unwrap();
        symlink("index.html", root.join("linked.html")).unwrap();
        assert_eq!(super::open_folder(root.to_str().unwrap()).unwrap(), root);
        assert_eq!(super::files(&root).await.unwrap(), ["index.html"]);
        assert_eq!(
            super::preview(&root, "index.html").unwrap(),
            "<h1>Hello</h1>"
        );
        assert!(!root.join(".git").exists());
    }

    #[tokio::test]
    async fn new_file_proposal_explains_missing_mode() {
        let folder = tempfile::tempdir().unwrap();
        let patch = "diff --git a/index.html b/index.html\n--- /dev/null\n+++ b/index.html\n@@ -0,0 +1 @@\n+Hello\n";
        let error = super::proposal_files(folder.path(), patch)
            .await
            .unwrap_err();
        assert!(
            error.contains("index.html is missing a new file mode header"),
            "{error}"
        );
        assert!(!folder.path().join("index.html").exists());
    }

    #[tokio::test]
    async fn normalizes_missing_header_on_an_unambiguous_new_text_file() {
        let folder = tempfile::tempdir().unwrap();
        let raw = "diff --git a/index.html b/index.html\n--- /dev/null\n+++ b/index.html\n@@ -0,0 +1 @@\n+Hello\n";
        let (patch, count) = super::normalize_new_file_headers(raw);
        assert_eq!(count, 1);
        assert_eq!(
            super::normalize_new_file_headers(&patch),
            (patch.clone(), 0)
        );
        super::proposal_files(folder.path(), &patch).await.unwrap();
        super::check_patch(folder.path(), &patch).await.unwrap();
        fs::write(folder.path().join("index.html"), "Keep").unwrap();
        assert!(super::check_patch(folder.path(), &patch).await.is_err());
        let rename = raw.replace("a/index.html", "a/other.html");
        assert_eq!(
            super::normalize_new_file_headers(&rename),
            (rename.clone(), 0)
        );
    }

    #[test]
    #[cfg(unix)]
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
    #[cfg(unix)]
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

    #[cfg(windows)]
    #[test]
    fn file_browser_rejects_windows_aliases_and_devices() {
        for name in [
            ".git./config",
            ".env ",
            "file.txt:secret",
            "CON.txt",
            "sub/LPT1.log",
        ] {
            assert!(!safe_name(Path::new(name)), "{name}");
        }
        assert!(safe_name(Path::new("src/console.txt")));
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
    async fn release_check_reads_versions_at_target_and_counts_missing_commits() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        git(root, &["init", "-q"]).await.unwrap();
        fs::write(
            root.join("Cargo.toml"),
            "[workspace.package]\nversion='1.0.0'",
        )
        .unwrap();
        git(root, &["add", "Cargo.toml"]).await.unwrap();
        let commit = [
            "-c",
            "user.email=test@example.org",
            "-c",
            "user.name=Test",
            "commit",
            "-qm",
            "fixture",
        ];
        git(root, &commit).await.unwrap();
        let old = super::revision(root, "HEAD").await.unwrap();
        fs::write(
            root.join("Cargo.toml"),
            "[workspace.package]\nversion='2.0.0'",
        )
        .unwrap();
        git(root, &["add", "Cargo.toml"]).await.unwrap();
        git(root, &commit).await.unwrap();
        let new = super::revision(root, "HEAD").await.unwrap();
        assert_eq!(super::commits_behind(root, &old, &new).await.unwrap(), 1);
        assert_eq!(super::commits_behind(root, &new, &old).await.unwrap(), 0);
        assert_eq!(
            super::release_versions(root, &old).await["Cargo.toml · workspace.package.version"],
            "1.0.0"
        );
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "--bare", "-q"]).await.unwrap();
        let destination = remote.path().to_str().unwrap();
        git(root, &["tag", "local-only"]).await.unwrap();
        super::push_from_objects(root, &old, "release/demo", destination, None)
            .await
            .unwrap();
        let target_ref = "refs/heads/release/demo";
        assert_eq!(
            super::revision(remote.path(), target_ref).await.unwrap(),
            old
        );
        assert!(
            super::revision(remote.path(), "refs/tags/local-only")
                .await
                .is_err()
        );
        super::push_from_objects(root, &new, "release/demo", destination, None)
            .await
            .unwrap();
        assert!(
            super::push_from_objects(root, &old, "release/demo", destination, None)
                .await
                .is_err()
        );
        assert_eq!(
            super::revision(remote.path(), target_ref).await.unwrap(),
            new
        );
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
        let conflict = apply_patch(&root, new_file.clone() + &conflicting)
            .await
            .unwrap_err();
        assert!(conflict.contains("does not match the working project"));
        let malformed = conflicting.replace("@@ -1 +1 @@", "@@ -1 +1,8 @@");
        let problem = apply_patch(&root, malformed).await.unwrap_err();
        assert!(problem.contains("proposed patch is malformed"));
        assert!(!problem.contains("does not match"));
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

    #[test]
    fn recount_preserves_hunk_coordinates_markers_and_other_files() {
        let incorrect = concat!(
            "diff --git a/one b/one\n--- a/one\n+++ b/one\n@@ -3,7 +3,2 @@ fn first()\n",
            " context\n-old\n+new\n+another line\n\\ No newline at end of file\n",
            "diff --git a/two b/two\n--- a/two\n+++ b/two\n@@ -8 +8 @@\n-old\n+new\n"
        );
        let expected = incorrect.replace("@@ -3,7 +3,2 @@", "@@ -3,2 +3,3 @@");
        assert_eq!(super::recount_proposal(incorrect), (expected.clone(), 1));
        assert_eq!(super::recount_proposal(&expected), (expected, 0));
    }
}

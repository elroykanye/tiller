use super::{App, ResultJson, error, origin};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
#[cfg(target_os = "linux")]
use rustix::{
    fd::{AsFd, OwnedFd},
    fs::{
        AtFlags, CWD, Dir, Mode, OFlags, RenameFlags, ResolveFlags, fsync, mkdirat, openat2,
        renameat_with, unlinkat,
    },
    io::Errno,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs, io,
    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::Duration,
};
#[cfg(target_os = "linux")]
use tokio::process::Command;

#[cfg(windows)]
#[path = "checkouts_windows.rs"]
mod platform;
#[cfg(windows)]
use platform::{disk_bytes, move_checkout, remove_checkout};
#[cfg(target_os = "macos")]
#[path = "macos_checkouts.rs"]
mod platform;
#[cfg(target_os = "macos")]
use platform::{disk_bytes, move_checkout, remove_checkout};

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Place {
    Live,
    Preserved,
    Cleanup,
    Missing,
}

struct Locations {
    live: PathBuf,
    preserved: PathBuf,
    cleanup: PathBuf,
}

fn directory(path: &FsPath) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && path.canonicalize()? == path => Ok(true),
        Ok(_) => Err(io::Error::other(
            "Checkout location is not a plain directory.",
        )),
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(problem) => Err(problem),
    }
}

impl Locations {
    fn new(runtime: &FsPath, id: &str) -> io::Result<Self> {
        if id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(io::Error::other("Invalid checkout ID."));
        }
        Ok(Self {
            live: runtime.join("runs").join(id),
            preserved: runtime.join("preserved-runs").join(id),
            cleanup: runtime.join("checkout-cleanup").join(id),
        })
    }

    fn current(&self) -> io::Result<(Place, Option<&FsPath>)> {
        let mut current = (Place::Missing, None);
        for (place, path) in [
            (Place::Live, self.live.as_path()),
            (Place::Preserved, self.preserved.as_path()),
            (Place::Cleanup, self.cleanup.as_path()),
        ] {
            if directory(path.parent().expect("Tiller owns the parent path"))? && directory(path)? {
                if current.0 != Place::Missing {
                    return Err(io::Error::other(
                        "Multiple copies of this checkout were found.",
                    ));
                }
                current = (place, Some(path));
            }
        }
        Ok(current)
    }
}

#[cfg(target_os = "linux")]
fn open_directory(
    base: impl AsFd,
    name: impl rustix::path::Arg,
    resolve: ResolveFlags,
) -> io::Result<OwnedFd> {
    Ok(openat2(
        base,
        name,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        resolve,
    )?)
}

#[cfg(target_os = "linux")]
const WITHIN_CHECKOUT: ResolveFlags = ResolveFlags::BENEATH
    .union(ResolveFlags::NO_SYMLINKS)
    .union(ResolveFlags::NO_XDEV);

#[cfg(target_os = "linux")]
fn storage_parent(path: &FsPath, create: bool) -> io::Result<OwnedFd> {
    let parent = path.parent().expect("Tiller owns the parent path");
    let runtime = parent.parent().expect("Tiller owns the runtime path");
    let runtime_fd = open_directory(CWD, runtime, ResolveFlags::NO_SYMLINKS)?;
    let directory = parent.file_name().expect("Tiller owns the storage name");
    if create {
        match mkdirat(&runtime_fd, directory, Mode::RWXU) {
            Ok(()) => fsync(&runtime_fd)?,
            Err(Errno::EXIST) => (),
            Err(problem) => return Err(problem.into()),
        }
    }
    open_directory(&runtime_fd, directory, WITHIN_CHECKOUT)
}

#[cfg(target_os = "linux")]
fn move_checkout(from: &FsPath, to: &FsPath) -> io::Result<()> {
    let source = storage_parent(from, false)?;
    let destination = storage_parent(to, true)?;
    let from_name = from.file_name().expect("Validated checkout ID");
    let to_name = to.file_name().expect("Validated checkout ID");
    open_directory(&source, from_name, WITHIN_CHECKOUT)?;
    // Keep the only copy intact if a destination already exists.
    renameat_with(
        &source,
        from_name,
        &destination,
        to_name,
        RenameFlags::NOREPLACE,
    )?;
    for parent in [&source, &destination] {
        // The rename has already happened. A failed flush cannot undo it.
        let _ = fsync(parent);
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn remove_tree(parent: impl AsFd, name: &std::ffi::CStr) -> io::Result<()> {
    let root = Dir::new(open_directory(&parent, name, WITHIN_CHECKOUT)?)?;
    let mut stack = vec![(name.to_owned(), root)];
    while let Some((_, directory)) = stack.last_mut() {
        if let Some(entry) = directory.next() {
            let entry = entry?;
            let child = entry.file_name();
            if child == c"." || child == c".." {
                continue;
            }
            // Unlink files and symlinks directly. Open directories without crossing any mount.
            match unlinkat(directory.fd()?, child, AtFlags::empty()) {
                Ok(()) | Err(Errno::NOENT) => (),
                Err(Errno::ISDIR) => {
                    let opened = open_directory(directory.fd()?, child, WITHIN_CHECKOUT)?;
                    stack.push((child.to_owned(), Dir::new(opened)?));
                }
                Err(problem) => return Err(problem.into()),
            }
        } else {
            let (finished, _) = stack.pop().expect("The current directory is on the stack");
            let containing = match stack.last() {
                Some((_, containing)) => containing.fd()?,
                None => parent.as_fd(),
            };
            unlinkat(containing, finished.as_c_str(), AtFlags::REMOVEDIR)?;
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn remove_checkout(path: &FsPath) -> io::Result<()> {
    let parent = storage_parent(path, false)?;
    let name = path.file_name().expect("Validated checkout ID");
    let name = std::ffi::CString::new(name.as_encoded_bytes()).expect("Validated checkout ID");
    remove_tree(&parent, &name)?;
    let _ = fsync(&parent);
    Ok(())
}

pub(super) fn must_restore(runtime: &FsPath, id: &str) -> Result<bool, io::Error> {
    Ok(Locations::new(runtime, id)?.current()?.0 == Place::Preserved)
}

pub(super) fn live_checkout(runtime: &FsPath, id: &str) -> bool {
    Locations::new(runtime, id)
        .and_then(|locations| locations.current().map(|(place, _)| place))
        .is_ok_and(|place| place == Place::Live)
}

fn checkout_error(problem: io::Error) -> (StatusCode, Json<serde_json::Value>) {
    let text = if problem.kind() == io::ErrorKind::AlreadyExists {
        "A checkout already exists at the destination. Tiller kept both copies."
    } else {
        "Tiller could not access checkout storage. Check the run folders and try again."
    };
    error(StatusCode::CONFLICT, text)
}

fn can_change(status: &str, worker: bool) -> bool {
    !worker
        && matches!(
            status,
            "Paused" | "Blocked" | "Ready to apply" | "Completed" | "Cancelled"
        )
}

fn can_delete(status: &str) -> bool {
    matches!(status, "Completed" | "Cancelled")
}

#[cfg(target_os = "linux")]
async fn disk_bytes(path: &FsPath) -> Option<u64> {
    let output = tokio::time::timeout(
        Duration::from_secs(4),
        Command::new("/usr/bin/du")
            .env_clear()
            .kill_on_drop(true)
            .args(["-s", "-B1", "-x", "-P", "--"])
            .arg(path)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    // Ignore the path suffix, which need not be valid UTF-8.
    std::str::from_utf8(output.stdout.split(|byte| *byte == b'\t').next()?)
        .ok()?
        .parse()
        .ok()
}

pub(super) async fn info(State(app): State<Arc<App>>, Path(id): Path<String>) -> ResultJson {
    let (change, delete) = {
        let jobs = app.jobs.lock().await;
        let data = app.data.lock().await;
        let run = data
            .runs
            .iter()
            .find(|run| run.id == id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Run not found."))?;
        (
            can_change(&run.status, jobs.contains_key(&id)),
            can_delete(&run.status),
        )
    };
    let locations = Locations::new(&app.runtime, &id).map_err(checkout_error)?;
    let (place, location) = locations.current().map_err(checkout_error)?;
    let bytes = match location {
        Some(path) => disk_bytes(path).await,
        None => None,
    };
    Ok(Json(
        json!({"place": place, "location": location, "bytes": bytes,
        "can_change": change, "can_delete": change && delete}),
    ))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Action {
    Preserve,
    Restore,
    Delete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Input {
    action: Action,
    #[serde(default)]
    confirm: bool,
}

pub(super) async fn change(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Input>,
) -> ResultJson {
    origin(&app, &headers)?;
    if input.action == Action::Delete && !input.confirm {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Confirm permanent checkout deletion.",
        ));
    }
    tokio::spawn(async move { update(app, &id, input.action).await })
        .await
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Checkout storage operation stopped.",
            )
        })?
}

async fn update(app: Arc<App>, id: &str, action: Action) -> ResultJson {
    let _checkout = app.checkout_changes.lock().await;
    let locations = Locations::new(&app.runtime, id).map_err(checkout_error)?;
    {
        let _apply = app.applying.lock().await;
        super::shell::check_run_shell(&app, id)?;
        let jobs = app.jobs.lock().await;
        let data = app.data.lock().await;
        let run = data
            .runs
            .iter()
            .find(|run| run.id == id)
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Run not found."))?;
        if !can_change(&run.status, jobs.contains_key(id)) {
            return Err(error(
                StatusCode::CONFLICT,
                "Wait for the run to stop before moving its checkout.",
            ));
        }
        let (place, path) = locations.current().map_err(checkout_error)?;
        if let Some(path) = path
            && data.projects.iter().any(|project| {
                let root = FsPath::new(&project.root);
                root.starts_with(path)
                    || root.canonicalize().is_ok_and(|root| root.starts_with(path))
            })
        {
            return Err(error(
                StatusCode::CONFLICT,
                "Move the registered working project out of the checkout before moving or deleting it.",
            ));
        }
        match (action, place) {
            (Action::Preserve, Place::Live) => move_checkout(&locations.live, &locations.preserved),
            (Action::Restore, Place::Preserved) => {
                move_checkout(&locations.preserved, &locations.live)
            }
            (Action::Delete, Place::Preserved) if can_delete(&run.status) => {
                move_checkout(&locations.preserved, &locations.cleanup)
            }
            (Action::Delete, Place::Cleanup) if can_delete(&run.status) => Ok(()),
            _ => {
                return Err(error(
                    StatusCode::CONFLICT,
                    "This action is unavailable for the checkout's current state.",
                ));
            }
        }
        .map_err(checkout_error)?;
    }
    if action == Action::Delete {
        let cleanup = locations.cleanup;
        tokio::task::spawn_blocking(move || remove_checkout(&cleanup))
            .await
            .map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Checkout cleanup stopped. Try again.",
                )
            })?
            .map_err(|_| {
                error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Checkout cleanup did not finish. You can retry it.",
                )
            })?;
    }
    Ok(Json(json!({"changed":true})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Project, Run, RunAction, Runner, Workbench, control, store};
    #[cfg(unix)]
    use std::os::unix::fs::symlink;

    const ORIGIN: &str = "http://127.0.0.1:8790";
    const ID: &str = "test-checkout";

    fn workspace(runtime: &FsPath, status: &str, projects: Vec<Project>) -> Runner {
        store(
            &runtime.join("state.json"),
            &Workbench {
                projects,
                runs: vec![Run {
                    id: ID.into(),
                    status: status.into(),
                    ..Run::default()
                }],
                ..Workbench::default()
            },
        )
        .unwrap();
        Runner::open(runtime, ORIGIN.into()).unwrap()
    }

    fn origin_header() -> HeaderMap {
        HeaderMap::from_iter([(
            axum::http::header::ORIGIN,
            axum::http::HeaderValue::from_static(ORIGIN),
        )])
    }

    #[test]
    fn a_missing_project_folder_is_named_with_steps_the_app_offers() {
        let runtime = tempfile::tempdir().unwrap();
        let runner = workspace(runtime.path(), "Completed", vec![]);
        let gone = FsPath::new("/no-such-folder/demo");
        assert_eq!(
            crate::validate_open_project(&runner.app, gone).unwrap_err(),
            "Tiller cannot open /no-such-folder/demo. If it was moved, renamed or deleted, put it back or add the project again."
        );
    }

    async fn reopen(runtime: &FsPath) -> Runner {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
        loop {
            match Runner::open(runtime, ORIGIN.into()) {
                Ok(runner) => return runner,
                // A parallel test's child can briefly hold an inherited descriptor before exec.
                Err(problem)
                    if problem.kind() == io::ErrorKind::WouldBlock
                        && tokio::time::Instant::now() < deadline =>
                {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Err(problem) => panic!("Failed to reopen the runner: {problem}"),
            }
        }
    }

    async fn apply(runner: &Runner, action: Action, confirm: bool) -> ResultJson {
        change(
            State(runner.app.clone()),
            Path(ID.into()),
            origin_header(),
            Json(Input { action, confirm }),
        )
        .await
    }

    #[tokio::test]
    async fn preserved_work_survives_restart_and_blocks_resume_until_restored() {
        let runtime = tempfile::tempdir().unwrap();
        let paths = Locations::new(runtime.path(), ID).unwrap();
        fs::create_dir_all(paths.live.join(".git")).unwrap();
        fs::write(paths.live.join(".git/HEAD"), b"preserved revision").unwrap();
        fs::write(paths.live.join("untracked.html"), b"unsaved output").unwrap();
        let runner = workspace(runtime.path(), "Paused", Vec::new());
        let _ = apply(&runner, Action::Preserve, false).await.unwrap();
        assert!(apply(&runner, Action::Delete, true).await.is_err());
        drop(runner);

        let runner = reopen(runtime.path()).await;
        let Json(info) = info(State(runner.app.clone()), Path(ID.into()))
            .await
            .unwrap();
        assert_eq!(info["place"], "preserved");
        let error = control(
            State(runner.app.clone()),
            Path(ID.into()),
            origin_header(),
            Json(RunAction {
                action: "resume".into(),
                model: None,
                guarded_solo_stop: false,
                expected_initial_generation: None,
            }),
        )
        .await
        .unwrap_err();
        assert!(error.1["error"].as_str().unwrap().contains("Restore"));
        assert!(!paths.live.exists());

        let _ = apply(&runner, Action::Restore, false).await.unwrap();
        assert_eq!(
            fs::read(paths.live.join(".git/HEAD")).unwrap(),
            b"preserved revision"
        );
        assert_eq!(
            fs::read(paths.live.join("untracked.html")).unwrap(),
            b"unsaved output"
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn cleanup_does_not_follow_symlinks_and_requires_confirmation() {
        let runtime = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let paths = Locations::new(runtime.path(), ID).unwrap();
        fs::create_dir_all(&paths.live).unwrap();
        let outside_file = outside.path().join("project.txt");
        fs::write(&outside_file, b"working project").unwrap();
        symlink(outside.path(), paths.live.join("outside")).unwrap();
        let runner = workspace(runtime.path(), "Completed", Vec::new());
        assert!(apply(&runner, Action::Delete, true).await.is_err());
        let _ = apply(&runner, Action::Preserve, false).await.unwrap();
        assert!(apply(&runner, Action::Delete, false).await.is_err());
        let _ = apply(&runner, Action::Delete, true).await.unwrap();
        assert!(paths.current().unwrap().0 == Place::Missing);
        assert_eq!(fs::read(outside_file).unwrap(), b"working project");
        assert_eq!(runner.app.data.lock().await.runs[0].status, "Completed");
    }

    #[tokio::test]
    async fn cancelled_review_can_finish_an_interrupted_cleanup() {
        let runtime = tempfile::tempdir().unwrap();
        let paths = Locations::new(runtime.path(), ID).unwrap();
        fs::create_dir_all(&paths.live).unwrap();
        fs::write(paths.live.join("unsaved.txt"), b"remaining output").unwrap();
        let runner = workspace(runtime.path(), "Ready to apply", Vec::new());
        let _ = apply(&runner, Action::Preserve, false).await.unwrap();
        assert!(apply(&runner, Action::Delete, true).await.is_err());
        let Json(response) = control(
            State(runner.app.clone()),
            Path(ID.into()),
            origin_header(),
            Json(RunAction {
                action: "cancel".into(),
                model: None,
                guarded_solo_stop: false,
                expected_initial_generation: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(response["status"], "Cancelled");
        move_checkout(&paths.preserved, &paths.cleanup).unwrap();
        drop(runner);

        let runner = reopen(runtime.path()).await;
        let Json(info) = info(State(runner.app.clone()), Path(ID.into()))
            .await
            .unwrap();
        assert_eq!(info["place"], "cleanup");
        let _ = apply(&runner, Action::Delete, true).await.unwrap();
        assert!(!paths.cleanup.exists());
        assert_eq!(runner.app.data.lock().await.runs[0].status, "Cancelled");
    }

    #[tokio::test]
    async fn checkout_with_registered_project_is_protected() {
        let runtime = tempfile::tempdir().unwrap();
        let paths = Locations::new(runtime.path(), ID).unwrap();
        let root = paths.live.join("nested-project");
        fs::create_dir_all(&root).unwrap();
        let runner = workspace(
            runtime.path(),
            "Completed",
            vec![Project {
                extra_roots: Vec::new(),
                version_reservations: Vec::new(),
                id: "registered".into(),
                name: "Registered".into(),
                root: root.to_str().unwrap().into(),
                archived: true,
                backup_folder: None,
                verification_setup: String::new(),
                verification_runtimes: Default::default(),
                routing: Default::default(),
                check: String::new(),
                run_limit: 1,
            }],
        );
        let error = apply(&runner, Action::Preserve, false).await.unwrap_err();
        assert!(
            error.1["error"]
                .as_str()
                .unwrap()
                .contains("registered working project")
        );
        assert!(root.is_dir());
    }
}

use super::*;
#[cfg(target_os = "linux")]
use rustix::fs::{Mode, ResolveFlags};
#[cfg(not(windows))]
use rustix::{
    fd::OwnedFd,
    fs::{self as fd_fs, OFlags},
};
#[cfg(windows)]
type OwnedFd = project::ProjectDirectory;
use tiller_core::ProjectRoot;

/// Each project's grant epoch: it moves on every real change to that project's folder grants. A Build turn reads its
/// own project's epoch before and after, so a grant added, changed or revoked in between (even one gone again by the
/// end) marks the turn changed, while another project's grant change does not (ChatGPT review, 15 and 16 Dec). Kept in
/// memory only: no Build turn outlives the process. Entries of deleted projects stay until exit, which is cheaper and
/// safer than racing a running turn.
static GRANT_EPOCHS: std::sync::LazyLock<std::sync::Mutex<HashMap<String, u64>>> =
    std::sync::LazyLock::new(Default::default);

/// The grant epoch of a project. A turn with no project has no grants, so its epoch never moves.
pub(super) fn grant_epoch(project_id: Option<&str>) -> u64 {
    let Some(id) = project_id else { return 0 };
    GRANT_EPOCHS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(id)
        .copied()
        .unwrap_or(0)
}

fn record_grant_change(project_id: &str) {
    let mut epochs = GRANT_EPOCHS
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let epoch = epochs.entry(project_id.to_owned()).or_insert(0);
    // A u64 moved once per user grant change cannot wrap within a process lifetime; saturate anyway.
    *epoch = epoch.saturating_add(1);
}

/// What the grants are: a change to any field of any grant changes it.
fn shape(grants: &[ProjectRoot]) -> Vec<String> {
    grants.iter().map(|grant| format!("{grant:?}")).collect()
}

/// Count a change of this project's grants only when they actually differ, so a no-op save costs no extra
/// verification. Returns whether it counted.
fn note_change(project_id: &str, before: &[String], grants: &[ProjectRoot]) -> bool {
    let changed = before != shape(grants).as_slice();
    if changed {
        record_grant_change(project_id);
    }
    changed
}

/// Remove every folder grant of a live project, counting the change when there was something to remove. Grants of a
/// live project change only here and in update().
pub(super) fn clear(project_id: &str, grants: &mut Vec<ProjectRoot>) -> bool {
    let before = shape(grants);
    grants.clear();
    note_change(project_id, &before, grants)
}

/// Remove the grants from a copy that is not a live project (a backup export, a new project derived from one): nothing
/// a running turn reads changes, so nothing is counted.
pub(super) fn clear_copy(grants: &mut Vec<ProjectRoot>) {
    grants.clear();
}

#[cfg(not(windows))]
fn disjoint(a: &FsPath, b: &FsPath) -> bool {
    !a.starts_with(b) && !b.starts_with(a)
}

#[cfg(windows)]
fn disjoint(a: &FsPath, b: &FsPath) -> bool {
    super::windows_project_roots::disjoint(a, b)
}

#[cfg(target_os = "linux")]
fn allowed_folder(app: &App, path: &FsPath) -> bool {
    disjoint(path, &app.runtime)
        && !matches!(
            path.to_str(),
            Some("/" | "/home" | "/tmp" | "/var" | "/etc" | "/usr")
        )
        && [
            "/proc",
            "/sys",
            "/dev",
            "/run",
            "/etc",
            "/usr",
            "/boot",
            "/root",
            "/bin",
            "/sbin",
            "/lib",
            "/lib64",
            "/var/lib",
            "/var/cache",
            "/var/log",
            "/var/run",
        ]
        .iter()
        .all(|system| !path.starts_with(system))
        && !env::var_os("HOME").is_some_and(|home| FsPath::new(&home).starts_with(path))
        && path.strip_prefix("/").is_ok_and(project::safe_name)
        && !path.components().any(|part| {
            matches!(
                part.as_os_str().to_str(),
                Some(".config" | ".codex" | ".claude" | ".mozilla" | ".local")
            )
        })
}

#[cfg(target_os = "macos")]
fn allowed_folder(app: &App, path: &FsPath) -> bool {
    let Ok(canonical) = path.canonicalize() else {
        return false;
    };
    if canonical != path {
        return false;
    }
    let runtime = app
        .runtime
        .canonicalize()
        .unwrap_or_else(|_| app.runtime.clone());
    let home = env::var_os("HOME")
        .map(PathBuf::from)
        .and_then(|home| home.canonicalize().ok());
    let Some(home) = home else {
        return false;
    };
    disjoint(path, &runtime)
        && !home.starts_with(path)
        && path.strip_prefix("/").is_ok_and(project::safe_name)
        && [
            "/System",
            "/Library",
            "/Applications",
            "/private/var",
            "/dev",
            "/usr",
            "/bin",
            "/sbin",
            "/cores",
        ]
        .iter()
        .all(|system| !path.starts_with(system))
        && [
            "Library", ".config", ".codex", ".claude", ".mozilla", ".local",
        ]
        .iter()
        .all(|private| disjoint(path, &home.join(private)))
}

#[cfg(windows)]
fn allowed_folder(app: &App, path: &FsPath) -> bool {
    fn normalized(path: PathBuf) -> PathBuf {
        path.canonicalize().unwrap_or(path)
    }
    let Some(home) = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(normalized)
    else {
        return false;
    };
    let mut private: Vec<PathBuf> = [
        "WINDIR",
        "ProgramData",
        "ProgramFiles",
        "ProgramW6432",
        "ProgramFiles(x86)",
        "LOCALAPPDATA",
        "APPDATA",
    ]
    .into_iter()
    .filter_map(env::var_os)
    .map(PathBuf::from)
    .map(normalized)
    .collect();
    private.extend(
        [
            "AppData", ".config", ".codex", ".claude", ".mozilla", ".local",
        ]
        .into_iter()
        .map(|part| home.join(part)),
    );
    super::windows_project_roots::allowed(
        path,
        &normalized(app.runtime.clone()),
        Some(&home),
        &private,
    )
}

#[cfg(target_os = "linux")]
fn open_folder(path: &FsPath) -> Option<OwnedFd> {
    if path.canonicalize().ok().as_deref() != Some(path) {
        return None;
    }
    let root = fd_fs::openat2(
        fd_fs::CWD,
        path,
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::NO_SYMLINKS,
    )
    .ok()?;
    is_project_filesystem(fd_fs::fstatfs(&root).ok()?.f_type as u32).then_some(root)
}

#[cfg(target_os = "macos")]
fn open_folder(path: &FsPath) -> Option<OwnedFd> {
    if path.canonicalize().ok().as_deref() != Some(path) {
        return None;
    }
    let root = super::macos_project_paths::open_root(path).ok()?;
    super::macos_project_paths::supported_filesystem(&root)
        .ok()?
        .then_some(root)
}

#[cfg(windows)]
fn open_folder(path: &FsPath) -> Option<OwnedFd> {
    super::windows_project_roots::open_folder(path).ok()
}

#[cfg(target_os = "linux")]
fn is_project_filesystem(filesystem: u32) -> bool {
    // Filesystem types from linux/magic.h and the filesystem implementations.
    // Use persistent working filesystems. A tmpfs alias cannot be
    // distinguished by magic from system mounts such as /run.
    const EXT: u32 = 0xef53;
    const XFS: u32 = 0x58465342;
    const BTRFS: u32 = 0x9123683e;
    const F2FS: u32 = 0xf2f52010;
    const ZFS: u32 = 0x2fc12fc1;
    const OVERLAY: u32 = 0x794c7630;
    const FUSE: u32 = 0x65735546;
    const NFS: u32 = 0x6969;
    const CIFS: u32 = 0xff534d42;
    const SMB2: u32 = 0xfe534d42;
    const PLAN9: u32 = 0x01021997;
    const FAT: u32 = 0x4d44;
    const EXFAT: u32 = 0x2011bab0;
    const NTFS: u32 = 0x5346544e;
    matches!(
        filesystem,
        EXT | XFS
            | BTRFS
            | F2FS
            | ZFS
            | OVERLAY
            | FUSE
            | NFS
            | CIFS
            | SMB2
            | PLAN9
            | FAT
            | EXFAT
            | NTFS
    )
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn granted_files_cannot_cross_a_descendant_mount() {
    let root = fd_fs::open(
        "/",
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .unwrap();
    assert!(beneath(&root, FsPath::new(".")));
    assert!(!beneath(&root, FsPath::new("proc")));
    assert!(open_folder(FsPath::new("/proc")).is_none());
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn working_folder_policy_rejects_pseudo_filesystem_types_independent_of_path() {
    const CGROUP: u32 = 0x27e0eb;
    const CGROUP2: u32 = 0x63677270;
    const CONFIGFS: u32 = 0x62656570;
    const MQUEUE: u32 = 0x19800202;
    const TMPFS: u32 = 0x01021994;
    for filesystem in [
        fd_fs::PROC_SUPER_MAGIC as u32,
        CGROUP,
        CGROUP2,
        CONFIGFS,
        MQUEUE,
        TMPFS,
    ] {
        assert!(!is_project_filesystem(filesystem));
    }
    assert!(is_project_filesystem(0xef53));
}

pub(super) fn same_grant(current: &ProjectRoot, saved: &ProjectRoot) -> bool {
    current.id == saved.id
        && current.path == saved.path
        && current.device == saved.device
        && current.inode == saved.inode
}

pub(super) fn select(
    app: &App,
    project: &Project,
    requested: &Value,
    sandbox_checks: bool,
) -> Result<Vec<ProjectRoot>, String> {
    if requested.is_null() {
        return Ok(Vec::new());
    }
    let requested = requested
        .as_array()
        .filter(|roots| roots.len() <= 16)
        .ok_or("Choose up to sixteen additional folder grants")?;
    let mut result = Vec::new();
    let mut ids = HashSet::new();
    for root in requested {
        let id = root["id"]
            .as_str()
            .ok_or("Select a folder by its grant ID")?;
        if !ids.insert(id) {
            return Err("Choose each additional folder once".into());
        }
        let edit = root["edit"].as_bool().unwrap_or(false);
        let command = root["command"].as_bool().unwrap_or(false);
        let mut grant = current(app, project)
            .find(|grant| {
                grant.id == id
                    && (!edit || grant.edit)
                    && (!command || sandbox_checks && grant.command)
            })
            .ok_or("The selected folder does not grant the requested assignment access")?
            .clone();
        grant.edit = edit;
        grant.command = command;
        result.push(grant);
    }
    Ok(result)
}

#[cfg(not(windows))]
fn identity(root: &OwnedFd) -> Option<(String, String)> {
    let info = fd_fs::fstat(root).ok()?;
    Some((info.st_dev.to_string(), info.st_ino.to_string()))
}

#[cfg(windows)]
fn identity(root: &OwnedFd) -> Option<(String, String)> {
    super::windows_project_roots::identity(root).ok()
}

pub(super) fn grant_folder(grant: &ProjectRoot) -> Option<OwnedFd> {
    let root = open_folder(FsPath::new(&grant.path))?;
    identity(&root).filter(|(device, inode)| *device == grant.device && *inode == grant.inode)?;
    Some(root)
}

#[cfg(target_os = "linux")]
fn beneath(root: &OwnedFd, mut path: &FsPath) -> bool {
    while !path.as_os_str().is_empty() {
        match fd_fs::openat2(
            root,
            path,
            OFlags::PATH | OFlags::CLOEXEC,
            Mode::empty(),
            ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_XDEV,
        ) {
            Ok(_) => return true,
            Err(rustix::io::Errno::NOENT) => {
                // Permit a new file below an existing authorized directory.
                let Some(parent) = path.parent() else {
                    return false;
                };
                path = parent;
            }
            Err(_) => return false,
        }
    }
    true
}

#[cfg(target_os = "macos")]
fn beneath(root: &OwnedFd, mut path: &FsPath) -> bool {
    while !path.as_os_str().is_empty() {
        match super::macos_project_paths::open_beneath(
            root,
            path,
            OFlags::RDONLY | OFlags::NONBLOCK,
            true,
        ) {
            Ok(_) => return true,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let Some(parent) = path.parent() else {
                    return false;
                };
                path = parent;
            }
            Err(_) => return false,
        }
    }
    true
}

#[cfg(windows)]
fn beneath(root: &OwnedFd, path: &FsPath) -> bool {
    super::windows_project_roots::beneath(root, path)
}

#[cfg(not(windows))]
fn relative_path(root: &FsPath, path: &FsPath) -> Option<PathBuf> {
    path.strip_prefix(root).ok().map(FsPath::to_path_buf)
}

#[cfg(windows)]
fn relative_path(root: &FsPath, path: &FsPath) -> Option<PathBuf> {
    super::windows_project_roots::relative(root, path)
}

pub(super) fn update(
    app: &App,
    project: &mut Project,
    path: &str,
    read: bool,
    edit: bool,
    command: bool,
) -> Result<(), String> {
    let before = shape(&project.extra_roots);
    let result = update_grants(app, project, path, read, edit, command);
    note_change(&project.id, &before, &project.extra_roots);
    result
}

fn update_grants(
    app: &App,
    project: &mut Project,
    path: &str,
    read: bool,
    edit: bool,
    command: bool,
) -> Result<(), String> {
    let path = path.trim();
    if !read {
        if edit || command {
            return Err(
                "File edits and command access require permission to read this folder.".into(),
            );
        }
        project.extra_roots.retain(|entry| entry.path != path);
        return Ok(());
    }
    if project.archived || project.backup_folder.is_some() {
        return Err("Open the working project before granting access to another folder.".into());
    }
    let folder = FsPath::new(path);
    if !allowed_folder(app, folder) || !disjoint(folder, FsPath::new(&project.root)) {
        return Err("Choose a separate project folder outside private storage.".into());
    }
    if project
        .extra_roots
        .iter()
        .any(|entry| entry.path != path && !disjoint(folder, FsPath::new(&entry.path)))
    {
        return Err("This folder overlaps an existing grant. Edit that grant instead.".into());
    }
    let (device, inode) = open_folder(folder)
        .and_then(|root| identity(&root))
        .ok_or("Choose a canonical working folder on a supported filesystem.")?;
    if let Some(entry) = project
        .extra_roots
        .iter_mut()
        .find(|entry| entry.path == path)
    {
        if entry.edit != edit
            || entry.command != command
            || entry.device != device
            || entry.inode != inode
        {
            entry.id = Uuid::new_v4().simple().to_string();
        }
        entry.device = device;
        entry.inode = inode;
        entry.edit = edit;
        entry.command = command;
    } else {
        if project.extra_roots.len() == 16 {
            return Err("Remove an existing folder grant before adding another.".into());
        }
        project.extra_roots.push(ProjectRoot {
            id: Uuid::new_v4().simple().to_string(),
            path: path.into(),
            device,
            inode,
            read,
            edit,
            command,
        });
    }
    Ok(())
}

pub(super) fn current<'a>(
    app: &'a App,
    project: &'a Project,
) -> impl Iterator<Item = &'a ProjectRoot> {
    project.extra_roots.iter().filter(|grant| {
        let path = FsPath::new(&grant.path);
        grant.read
            && allowed_folder(app, path)
            && disjoint(path, FsPath::new(&project.root))
            && grant_folder(grant).is_some()
    })
}

pub(super) fn find<'a>(
    app: &'a App,
    project: &'a Project,
    path: &FsPath,
    edit: bool,
) -> Option<&'a ProjectRoot> {
    current(app, project).find(|grant| {
        (!edit || grant.edit)
            && relative_path(FsPath::new(&grant.path), path).is_some_and(|relative| {
                ((!edit && relative.as_os_str().is_empty()) || project::safe_name(&relative))
                    && grant_folder(grant).is_some_and(|root| beneath(&root, &relative))
            })
    })
}

#[cfg(test)]
mod grant_counting {
    use super::*;

    fn grant(id: &str, edit: bool) -> ProjectRoot {
        ProjectRoot {
            id: id.into(),
            path: "/srv/code".into(),
            device: "1".into(),
            inode: "2".into(),
            read: true,
            edit,
            command: false,
        }
    }

    // Each test uses its own project ids: the epochs are process-wide state shared by parallel tests.
    #[test]
    fn clearing_grants_counts_only_when_something_was_granted() {
        let before = grant_epoch(Some("clear-p"));
        let mut empty: Vec<ProjectRoot> = Vec::new();
        assert!(
            !clear("clear-p", &mut empty),
            "clearing nothing is not a change"
        );
        assert_eq!(grant_epoch(Some("clear-p")), before);
        let mut granted = vec![grant("a", false)];
        assert!(clear("clear-p", &mut granted));
        assert!(granted.is_empty());
        assert_eq!(grant_epoch(Some("clear-p")), before + 1);
    }

    // ChatGPT review, 16 Dec: a no-op or unrelated grant save must not send a turn to verification.
    #[test]
    fn a_grant_save_that_changes_nothing_is_not_counted() {
        let grants = vec![grant("a", false)];
        let before = grant_epoch(Some("noop-p"));
        assert!(!note_change("noop-p", &shape(&grants), &grants));
        assert_eq!(grant_epoch(Some("noop-p")), before);
        let mut edited = grants.clone();
        edited[0] = grant("b", true);
        assert!(
            note_change("noop-p", &shape(&grants), &edited),
            "a changed grant counts"
        );
        assert_eq!(grant_epoch(Some("noop-p")), before + 1);
    }

    // Per-project epoch design (ChatGPT, 15 Dec): another project's grant change must not mark this project's turn
    // changed.
    #[test]
    fn another_projects_grant_change_leaves_this_turn_unchanged() {
        let start = grant_epoch(Some("iso-b"));
        let mut a = vec![grant("a", false)];
        assert!(clear("iso-a", &mut a));
        let a_grants = vec![grant("a2", true)];
        assert!(note_change("iso-a", &shape(&[]), &a_grants));
        assert_eq!(
            grant_epoch(Some("iso-b")),
            start,
            "project A's grant changes moved project B's epoch"
        );
        assert!(!crate::workspace_change::turn_changed(
            &(Some("same".into()), start),
            &(Some("same".into()), grant_epoch(Some("iso-b")))
        ));
    }

    #[test]
    fn adding_then_revoking_a_grant_in_one_turn_still_counts() {
        let start = grant_epoch(Some("addrev-b"));
        let empty: Vec<ProjectRoot> = Vec::new();
        let added = vec![grant("x", true)];
        assert!(note_change("addrev-b", &shape(&empty), &added));
        assert!(note_change("addrev-b", &shape(&added), &empty));
        assert!(crate::workspace_change::turn_changed(
            &(Some("same".into()), start),
            &(Some("same".into()), grant_epoch(Some("addrev-b")))
        ));
    }

    #[test]
    fn a_copy_cleared_for_a_backup_moves_no_epoch() {
        let before = grant_epoch(Some("copy-p"));
        let mut copy = vec![grant("a", false)];
        clear_copy(&mut copy);
        assert!(copy.is_empty());
        assert_eq!(grant_epoch(Some("copy-p")), before);
        assert_eq!(
            grant_epoch(None),
            0,
            "a turn without a project never changes epoch"
        );
    }

    // Grants may change only through update() and clear(), so no change escapes the count.
    #[test]
    fn no_other_code_changes_folder_grants_directly() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_none_or(|e| e != "rs") || path.ends_with("project_roots.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for pattern in [
                "extra_roots.clear(",
                "extra_roots.retain(",
                "extra_roots.push(",
                "extra_roots.iter_mut(",
                "extra_roots = ",
            ] {
                assert!(
                    !text.contains(pattern),
                    "{} changes grants directly ({pattern}); use project_roots",
                    path.display()
                );
            }
        }
    }
}

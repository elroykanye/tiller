//! Native desktop actions for the Windows and macOS event loops.
use super::AnnouncementResult;
#[cfg(feature = "legacy-shell")]
use super::DialogKind;
use std::path::Path;
#[cfg(any(windows, feature = "legacy-shell"))]
use std::path::PathBuf;
#[cfg(feature = "legacy-shell")]
use std::{
    cell::RefCell,
    future::Future,
    pin::Pin,
    rc::Rc,
    sync::Arc,
    task::{Context, Poll, Wake, Waker},
};

#[cfg(feature = "legacy-shell")]
type UiFuture = Pin<Box<dyn Future<Output = ()> + 'static>>;
#[cfg(feature = "legacy-shell")]
type UiWake = Arc<dyn Fn() + Send + Sync>;

#[cfg(feature = "legacy-shell")]
#[derive(Default)]
struct UiTasks {
    tasks: Vec<UiFuture>,
    wake: Option<UiWake>,
    polling: bool,
    repoll: bool,
    closing: bool,
}

#[cfg(feature = "legacy-shell")]
thread_local! {
    static TASKS: RefCell<UiTasks> = RefCell::new(UiTasks::default());
    static PARENT: RefCell<Option<Rc<tao::window::Window>>> = const { RefCell::new(None) };
}

#[cfg(feature = "legacy-shell")]
struct WakeUi(UiWake);
#[cfg(feature = "legacy-shell")]
impl Wake for WakeUi {
    fn wake(self: Arc<Self>) {
        (self.0)();
    }
    fn wake_by_ref(self: &Arc<Self>) {
        (self.0)();
    }
}

/// Install the event-loop wakeup on its UI thread before creating the app view.
#[cfg(feature = "legacy-shell")]
pub fn initialize_ui_tasks(wake: impl Fn() + Send + Sync + 'static) {
    TASKS.with(|tasks| tasks.borrow_mut().wake = Some(Arc::new(wake)));
}

/// Associate native dialogs with the app's window on the UI thread.
#[cfg(feature = "legacy-shell")]
pub fn set_ui_parent(window: Rc<tao::window::Window>) {
    PARENT.with(|parent| *parent.borrow_mut() = Some(window));
}

#[cfg(feature = "legacy-shell")]
pub(super) fn spawn_local(future: impl Future<Output = ()> + 'static) {
    let wake = TASKS.with(|tasks| {
        let mut tasks = tasks.borrow_mut();
        let wake = tasks.wake.clone()?;
        tasks.tasks.push(Box::pin(future));
        Some(wake)
    });
    if let Some(wake) = wake {
        wake();
    }
}

/// Poll pending replies on the native UI thread, where WebView objects live.
#[cfg(feature = "legacy-shell")]
pub fn poll_ui_tasks() -> bool {
    let Some((mut pending, wake)) = TASKS.with(|tasks| {
        let mut tasks = tasks.borrow_mut();
        if tasks.polling {
            tasks.repoll = true;
            return None;
        }
        let wake = tasks.wake.clone()?;
        tasks.polling = true;
        Some((std::mem::take(&mut tasks.tasks), wake))
    }) else {
        return false;
    };
    let waker = Waker::from(Arc::new(WakeUi(wake.clone())));
    let mut context = Context::from_waker(&waker);
    pending.retain_mut(|task| matches!(task.as_mut().poll(&mut context), Poll::Pending));
    let (repoll, closing) = TASKS.with(|tasks| {
        let mut tasks = tasks.borrow_mut();
        if tasks.wake.is_some() {
            tasks.tasks.append(&mut pending);
        }
        tasks.polling = false;
        (std::mem::take(&mut tasks.repoll), tasks.closing)
    });
    if repoll && !closing {
        wake();
    }
    closing
}

/// Release pending responders before destroying the view.
#[cfg(feature = "legacy-shell")]
pub fn clear_ui_tasks() -> bool {
    let (pending, can_close) = TASKS.with(|tasks| {
        let mut tasks = tasks.borrow_mut();
        tasks.wake = None;
        tasks.closing = true;
        (std::mem::take(&mut tasks.tasks), !tasks.polling)
    });
    drop(pending);
    PARENT.with(|parent| parent.borrow_mut().take());
    can_close
}

#[cfg(feature = "legacy-shell")]
pub(super) fn choose_path(
    kind: DialogKind,
    title: &str,
    filename: Option<&str>,
    callback: impl FnOnce(Option<PathBuf>) + 'static,
) {
    let title = title.to_owned();
    let filename = filename.map(str::to_owned);
    // A modal dialog must start after the WebView protocol callback returns.
    // Opening it inside that callback can re-enter WebView2 and deadlock.
    spawn_local(async move {
        let mut dialog = rfd::FileDialog::new().set_title(title);
        let parent = PARENT.with(|parent| parent.borrow().clone());
        if let Some(parent) = &parent {
            dialog = dialog.set_parent(parent.as_ref());
        }
        if let Some(filename) = filename {
            dialog = dialog.set_file_name(filename);
        }
        let selected = match kind {
            DialogKind::Folder => dialog.pick_folder(),
            DialogKind::Open => dialog.pick_file(),
            DialogKind::Save => dialog.save_file(),
        };
        callback(selected);
    });
}

#[cfg(target_os = "macos")]
pub(super) fn open_uri(uri: &str) -> Result<(), String> {
    std::process::Command::new("/usr/bin/open")
        .arg(uri)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
pub(super) fn open_uri(uri: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> *mut std::ffi::c_void;
    }
    let operation: Vec<u16> = std::ffi::OsStr::new("open")
        .encode_wide()
        .chain(Some(0))
        .collect();
    let target: Vec<u16> = std::ffi::OsStr::new(uri)
        .encode_wide()
        .chain(Some(0))
        .collect();
    // SAFETY: both strings are terminated and live throughout the call; the optional pointers are null.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    } as usize;
    if result > 32 {
        Ok(())
    } else {
        Err(format!("Windows could not open the link ({result})."))
    }
}

#[cfg(target_os = "macos")]
pub(super) fn open_terminal(cwd: &Path) -> bool {
    std::process::Command::new("/usr/bin/open")
        .args(["-a", "Terminal", "--"])
        .arg(cwd)
        .spawn()
        .is_ok()
}

#[cfg(windows)]
pub(super) fn open_terminal(cwd: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    let Some(root) = std::env::var_os("SystemRoot") else {
        return false;
    };
    let program = PathBuf::from(root).join("System32/cmd.exe");
    program.is_absolute()
        && std::process::Command::new(program)
            .current_dir(cwd)
            .creation_flags(0x0000_0010) // CREATE_NEW_CONSOLE
            .spawn()
            .is_ok()
}

pub(super) fn announce(_message: &str) -> AnnouncementResult {
    AnnouncementResult::Unsupported
}

#[cfg(all(test, feature = "legacy-shell"))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn ui_tasks_wake_poll_and_release_pending_work_on_close() {
        let wakes = Arc::new(AtomicUsize::new(0));
        let wake_count = wakes.clone();
        initialize_ui_tasks(move || {
            wake_count.fetch_add(1, Ordering::SeqCst);
        });
        let completed = Arc::new(AtomicUsize::new(0));
        let result = completed.clone();
        spawn_local(async move {
            result.fetch_add(1, Ordering::SeqCst);
        });
        assert!(wakes.load(Ordering::SeqCst) > 0);
        assert!(!poll_ui_tasks());
        assert_eq!(completed.load(Ordering::SeqCst), 1);

        struct OnDrop(Arc<AtomicUsize>);
        impl Drop for OnDrop {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        let dropped = Arc::new(AtomicUsize::new(0));
        let guard = OnDrop(dropped.clone());
        spawn_local(async move {
            let _guard = guard;
            std::future::pending::<()>().await;
        });
        assert!(!poll_ui_tasks());
        assert_eq!(dropped.load(Ordering::SeqCst), 0);
        assert!(clear_ui_tasks());
        assert_eq!(dropped.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn closing_during_a_ui_callback_waits_for_that_callback() {
        initialize_ui_tasks(|| {});
        spawn_local(async {
            assert!(!clear_ui_tasks());
        });
        assert!(poll_ui_tasks());
    }
}

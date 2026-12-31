//! Linux implementations of native desktop actions.
use super::AnnouncementResult;
#[cfg(feature = "legacy-shell")]
use super::DialogKind;
use gtk::{gio, prelude::*};
#[cfg(feature = "legacy-shell")]
use std::{future::Future, path::PathBuf};
use std::{
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

pub(super) fn terminal_command(program: &str, argument: Option<&str>, cwd: &Path) -> Command {
    let mut command = Command::new(program);
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(argument) = argument {
        command.arg(argument).arg(cwd);
    }
    command
}

pub(super) fn open_terminal(cwd: &Path) -> bool {
    for (program, argument) in [
        ("gnome-terminal", Some("--working-directory")),
        ("konsole", Some("--workdir")),
        ("xfce4-terminal", Some("--working-directory")),
        ("x-terminal-emulator", None),
        ("xterm", None),
    ] {
        let Ok(mut child) = terminal_command(program, argument, cwd).spawn() else {
            continue;
        };
        std::thread::sleep(Duration::from_millis(180));
        match child.try_wait() {
            Ok(Some(status)) if !status.success() => continue,
            Ok(None) => {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
            }
            _ => (),
        }
        return true;
    }
    false
}

#[cfg(feature = "legacy-shell")]
pub(super) fn spawn_local(future: impl Future<Output = ()> + 'static) {
    gtk::glib::MainContext::default().spawn_local(future);
}

#[cfg(feature = "legacy-shell")]
pub(super) fn choose_path(
    kind: DialogKind,
    title: &str,
    filename: Option<&str>,
    callback: impl FnOnce(Option<PathBuf>) + 'static,
) {
    let parent = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active());
    let (action, accept) = match kind {
        DialogKind::Folder => (gtk::FileChooserAction::SelectFolder, "Select folder"),
        DialogKind::Open => (gtk::FileChooserAction::Open, "Open"),
        DialogKind::Save => (gtk::FileChooserAction::Save, "Save"),
    };
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(title),
        parent.as_ref(),
        action,
        &[
            ("Cancel", gtk::ResponseType::Cancel),
            (accept, gtk::ResponseType::Accept),
        ],
    );
    dialog.set_modal(true);
    dialog.set_destroy_with_parent(true);
    if matches!(kind, DialogKind::Folder) {
        dialog.set_create_folders(false);
    }
    if let Some(filename) = filename {
        dialog.set_current_name(filename);
    }
    let pending = std::cell::RefCell::new(Some(callback));
    dialog.connect_response(move |dialog, choice| {
        let callback = pending.borrow_mut().take();
        if let Some(callback) = callback {
            let path = (choice == gtk::ResponseType::Accept)
                .then(|| dialog.filename())
                .flatten();
            dialog.close();
            callback(path);
        }
    });
    dialog.show();
}

pub(super) fn open_uri(uri: &str) -> Result<(), String> {
    gio::AppInfo::launch_default_for_uri(uri, gio::AppLaunchContext::NONE)
        .map_err(|error| error.to_string())
}

pub(super) fn announce(message: &str) -> AnnouncementResult {
    use gtk::glib::subclass::SignalId;
    let Some(accessible) = gtk::Window::list_toplevels()
        .into_iter()
        .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
        .find(|window| window.is_active())
        .and_then(|window| window.accessible())
    else {
        return AnnouncementResult::NoActiveWindow;
    };
    if let Some(notification) = SignalId::lookup("notification", accessible.type_()) {
        // ATK_LIVE_POLITE leaves current speech uninterrupted.
        accessible.emit::<()>(notification, &[&message, &1i32]);
    } else if let Some(announcement) = SignalId::lookup("announcement", accessible.type_()) {
        accessible.emit::<()>(announcement, &[&message]);
    } else {
        return AnnouncementResult::Unsupported;
    }
    AnnouncementResult::Delivered
}

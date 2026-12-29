//! Linux implementations of native desktop actions.
use super::AnnouncementResult;
use gtk::{gio, prelude::*};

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

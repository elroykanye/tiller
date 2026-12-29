//! Linux GTK window adapter.
use super::runtime_path;
use gtk::prelude::*;
use std::{env, io};
use tiller_desktop::webview;
use tokio::runtime::Runtime;
use wry::{WebContext, WebView, WebViewBuilderExtUnix};

pub(super) fn run() -> Result<(), Box<dyn std::error::Error>> {
    if let Some((name, value)) =
        tiller_desktop::webkit_render_env(env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER"))
    {
        // SAFETY: set before GTK and WebKit start, while this process has one thread.
        unsafe { env::set_var(name, value) };
    }
    gtk::init()?;
    let result = show_window();
    if let Err(error) = &result {
        let dialog = gtk::MessageDialog::new(
            gtk::Window::NONE,
            gtk::DialogFlags::MODAL,
            gtk::MessageType::Error,
            gtk::ButtonsType::Close,
            "Tiller could not start",
        );
        dialog.format_secondary_text(Some(&error.to_string()));
        dialog.run();
        dialog.close();
    }
    result
}

fn show_window() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = std::rc::Rc::new(Runtime::new()?);
    let state_dir = runtime_path()?;
    gtk::glib::set_application_name("Tiller");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    let icon = include_bytes!("../../../packaging/tiller.png");
    if let Ok(icon) = gtk::gdk_pixbuf::Pixbuf::from_read(std::io::Cursor::new(icon)) {
        window.set_icon(Some(&icon));
    }
    window.set_title("Tiller");
    window.set_default_size(1360, 860);
    window.set_position(gtk::WindowPosition::Center);
    window.connect_destroy(|_| gtk::main_quit());
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    // The window opens at once and says so while the local service starts; a fresh profile can take a minute.
    let starting = gtk::Label::new(Some("Starting Tiller…"));
    starting.set_vexpand(true);
    container.add(&starting);
    window.show_all();

    let (sender, attached) = std::sync::mpsc::channel();
    let profile = state_dir.clone();
    runtime.spawn(async move {
        let _ = sender.send(tiller_desktop::service::attach(&profile).await);
    });
    // The web context must outlive the view built from it; both live until the main loop ends.
    let shown: std::rc::Rc<std::cell::RefCell<Option<(WebView, WebContext)>>> = Default::default();
    let failure: std::rc::Rc<std::cell::RefCell<Option<Box<dyn std::error::Error>>>> =
        Default::default();
    {
        let (shown, failure, runtime, window) = (
            shown.clone(),
            failure.clone(),
            runtime.clone(),
            window.clone(),
        );
        gtk::glib::timeout_add_local(std::time::Duration::from_millis(100), move || {
            let result = match attached.try_recv() {
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    return gtk::glib::ControlFlow::Continue;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    Err(io::Error::other("The Tiller service stopped while starting.").into())
                }
                Ok(Err(e)) => Err(e.into()),
                Ok(Ok(router)) => {
                    let mut context = WebContext::new(Some(state_dir.join("webview")));
                    webview(&mut context, &runtime, router)
                        .build_gtk(&container)
                        .map(|view| (view, context))
                        .map_err(Into::into)
                }
            };
            match result {
                Ok(view) => {
                    container.remove(&starting);
                    *shown.borrow_mut() = Some(view);
                    container.show_all();
                }
                Err(error) => {
                    *failure.borrow_mut() = Some(error);
                    window.close();
                }
            }
            gtk::glib::ControlFlow::Break
        });
    }

    gtk::main();
    drop(shown.borrow_mut().take());
    match failure.borrow_mut().take() {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

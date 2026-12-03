use gtk::prelude::*;
use std::{
    env,
    ffi::OsStr,
    io::{self, Write},
    path::PathBuf,
};
use tiller_desktop::{ORIGIN, PI_ARCHIVE, install_pi, webview};
use tiller_server::Runner;
use tokio::runtime::Runtime;
use wry::{WebContext, WebView, WebViewBuilderExtUnix};

fn runtime_path() -> Result<PathBuf, &'static str> {
    if let Some(path) = env::var_os("WORKBENCH_RUNTIME") {
        return Ok(PathBuf::from(path));
    }
    if let Ok(executable) = env::current_exe()
        && let Some(target) = executable.parent().and_then(std::path::Path::parent)
        && target.file_name().is_some_and(|name| name == "target")
        && let Some(checkout) = target.parent()
        && checkout.join("crates/desktop/Cargo.toml").is_file()
        && checkout.join("runtime").is_dir()
    {
        return Ok(checkout.join("runtime"));
    }
    let base = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
        .ok_or("Set HOME or XDG_DATA_HOME to store the Tiller workspace.")?;
    Ok(base.join("tiller"))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let argument = env::args_os().nth(1);
    if argument.as_deref() == Some(OsStr::new("--version")) {
        println!("Tiller {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if argument.as_deref() == Some(OsStr::new("--print-pi-archive")) {
        io::stdout().lock().write_all(PI_ARCHIVE)?;
        return Ok(());
    }
    gtk::init()?;
    let icon = include_bytes!("../../../packaging/tiller.svg");
    if let Ok(icon) = gtk::gdk_pixbuf::Pixbuf::from_read(std::io::Cursor::new(icon)) {
        gtk::Window::set_default_icon(&icon);
    }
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
    let runtime = Runtime::new()?;
    let state_dir = runtime_path()?;
    let runner = Runner::open_with_pi(&state_dir, ORIGIN.into(), Some(install_pi(&state_dir)?))?;
    let mut context = WebContext::new(Some(state_dir.join("webview")));
    gtk::glib::set_application_name("Tiller");
    let window = gtk::Window::new(gtk::WindowType::Toplevel);
    window.set_title("Tiller");
    window.set_default_size(1360, 860);
    window.set_position(gtk::WindowPosition::Center);
    window.connect_destroy(|_| gtk::main_quit());
    let container = gtk::Box::new(gtk::Orientation::Vertical, 0);
    window.add(&container);
    let _webview: WebView =
        webview(&mut context, &runtime, runner.router()).build_gtk(&container)?;
    window.show_all();
    runtime.block_on(runner.start_queued());
    gtk::main();
    Ok(())
}

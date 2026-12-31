//! Native window and event loop for Windows and macOS.
use super::runtime_path;
use axum::Router;
use std::rc::Rc;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use tokio::runtime::Runtime;
use wry::{WebContext, WebViewBuilder};

enum UiEvent {
    Startup(Result<Router, String>),
    PollTasks,
}

pub(super) fn run() -> Result<(), Box<dyn std::error::Error>> {
    let profile = runtime_path()?;
    let runtime = Rc::new(Runtime::new()?);
    let event_loop = EventLoopBuilder::<UiEvent>::with_user_event().build();
    let window = Rc::new(
        WindowBuilder::new()
            .with_title("Tiller")
            .with_inner_size(LogicalSize::new(1360.0, 860.0))
            .build(&event_loop)?,
    );
    tiller_desktop::set_ui_parent(window.clone());
    let mut view = Some(
        WebViewBuilder::new()
            .with_html(
                "<!doctype html><html><body><p id=message>Starting Tiller…</p></body></html>",
            )
            .build(window.as_ref())?,
    );
    // The context stays alive for at least as long as the corresponding webview.
    let mut context: Option<WebContext> = None;
    let proxy = event_loop.create_proxy();
    let wake = proxy.clone();
    tiller_desktop::initialize_ui_tasks(move || {
        let _ = wake.send_event(UiEvent::PollTasks);
    });
    let startup_profile = profile.clone();
    runtime.spawn(async move {
        let result = tiller_desktop::service::attach(&startup_profile)
            .await
            .map_err(|error| error.to_string());
        let _ = proxy.send_event(UiEvent::Startup(result));
    });

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if tiller_desktop::clear_ui_tasks() {
                    view.take();
                    context.take();
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(UiEvent::PollTasks) => {
                if tiller_desktop::poll_ui_tasks() {
                    view.take();
                    context.take();
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(UiEvent::Startup(result)) => {
                let error = match result {
                    Ok(routes) => {
                        view.take();
                        let mut next_context = WebContext::new(Some(profile.join("webview")));
                        match tiller_desktop::webview(&mut next_context, &runtime, routes)
                            .build(window.as_ref())
                        {
                            Ok(next_view) => {
                                context = Some(next_context);
                                view = Some(next_view);
                                None
                            }
                            Err(error) => Some(error.to_string()),
                        }
                    }
                    Err(error) => Some(error),
                };
                if let Some(error) = error {
                    eprintln!("Tiller could not start: {error}");
                    let text = error.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
                    view.take();
                    view = WebViewBuilder::new()
                        .with_html(format!("<!doctype html><html><body><h1>Tiller could not start</h1><p>{text}</p></body></html>"))
                        .build(window.as_ref())
                        .ok();
                }
            }
            _ => (),
        }
    });
}

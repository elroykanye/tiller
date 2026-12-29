//! Hosted Windows-only proof of WebView2's native origin and callback behavior.
//! This is a small fixture, not the Tiller desktop or an installable build.
extern crate wry as axum;
mod origin;

use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tao::{
    event::Event,
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use wry::{
    WebViewBuilder,
    http::{Method, Response, Uri, header},
};

const ORIGIN: &str = "tiller://app";
const HTML: &str = r#"<!doctype html><meta charset="utf-8"><script>
fetch('/api/probe', { method: 'POST', headers: { 'x-tiller-desktop': 'probe' }, body: 'fixture' })
  .then(async response => window.ipc.postMessage(JSON.stringify({
    origin: location.origin, protocol: location.protocol, host: location.host,
    marker: window.__TILLER_NATIVE__ === true, response: await response.text()
  })))
  .catch(error => window.ipc.postMessage(JSON.stringify({ error: String(error) })));
</script>"#;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let event_loop = EventLoopBuilder::<bool>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let timeout = proxy.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(45));
        let _ = timeout.send_event(false);
    });
    let window = WindowBuilder::new()
        .with_title("Tiller origin fixture")
        .build(&event_loop)?;
    let seen = Arc::new(AtomicBool::new(false));
    let handled = seen.clone();
    let webview = WebViewBuilder::new()
        .with_initialization_script(
            "Object.defineProperty(window, '__TILLER_NATIVE__', { value: true });",
        )
        .with_asynchronous_custom_protocol("tiller".into(), move |_, request, responder| {
            let valid = origin::is_app_url_for(request.uri(), true);
            let response = if valid && request.uri().path() == "/" {
                Response::builder()
                    .header(header::CONTENT_TYPE, "text/html")
                    .body(HTML.as_bytes().to_vec())
                    .unwrap()
            } else if valid
                && request.uri().path() == "/api/probe"
                && request.method() == Method::POST
                && request
                    .headers()
                    .get("x-tiller-desktop")
                    .is_some_and(|v| v == "probe")
                && request
                    .headers()
                    .get(header::ORIGIN)
                    .is_none_or(|v| origin::is_app_origin_for(v.as_bytes(), true))
            {
                println!(
                    "callback uri={} origin={:?}",
                    request.uri(),
                    request.headers().get(header::ORIGIN)
                );
                handled.store(true, Ordering::SeqCst);
                Response::builder()
                    .header(header::CONTENT_TYPE, "text/plain")
                    .body(b"accepted".to_vec())
                    .unwrap()
            } else {
                eprintln!(
                    "rejected callback uri={} origin={:?}",
                    request.uri(),
                    request.headers().get(header::ORIGIN)
                );
                Response::builder()
                    .status(403)
                    .body(b"rejected".to_vec())
                    .unwrap()
            };
            responder.respond(response);
        })
        .with_ipc_handler(move |message| {
            let data =
                serde_json::from_str::<serde_json::Value>(message.body()).unwrap_or_default();
            let okay = data["origin"] == "http://tiller.localhost"
                && data["protocol"] == "http:"
                && data["host"] == "tiller.localhost"
                && data["marker"] == true
                && data["response"] == "accepted"
                && seen.load(Ordering::SeqCst);
            println!("browser observation: {data}");
            let _ = proxy.send_event(okay);
        })
        .with_navigation_handler(|url| {
            url.parse::<Uri>()
                .is_ok_and(|uri| origin::is_app_url_for(&uri, true))
        })
        .with_url("tiller://localhost/")
        .build(&window)?;
    let _keep_webview_alive = webview;
    let deadline = Instant::now() + Duration::from_secs(50);
    event_loop.run(move |event, _, control| {
        *control = ControlFlow::WaitUntil(deadline);
        match event {
            Event::UserEvent(okay) => {
                *control = ControlFlow::ExitWithCode(if okay { 0 } else { 1 })
            }
            Event::NewEvents(tao::event::StartCause::ResumeTimeReached { .. }) => {
                *control = ControlFlow::ExitWithCode(1)
            }
            _ => {}
        }
    });
}

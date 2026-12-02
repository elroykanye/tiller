use std::{env, io, path::PathBuf};

#[tokio::main]
async fn main() -> io::Result<()> {
    let root = env::var_os("WORKBENCH_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."));
    let origin = env::var("WORKBENCH_UI_ORIGIN").unwrap_or_else(|_| "http://127.0.0.1:8790".into());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:8791").await?;
    let runner = tiller_server::Runner::open(&root.join("runtime"), origin)?;
    runner.start_queued().await;
    println!("Tiller runner listening on http://127.0.0.1:8791");
    axum::serve(listener, runner.router()).await
}

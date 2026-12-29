#[cfg(target_os = "linux")]
fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match tiller_background_tasks::run_linux_supervisor(&args) {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("Task supervisor failed: {error}");
            std::process::exit(1);
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("This supervisor requires Linux.");
    std::process::exit(1);
}

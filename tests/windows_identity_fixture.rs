//! Deterministic identity helper for the hosted Node writer fixture.
fn main() {
    if std::env::args().nth(1).as_deref() == Some("--internal-process-identity") {
        println!("windows:123");
    } else {
        std::process::exit(1);
    }
}

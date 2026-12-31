//! Test CLI using the same native-session identity and lock implementation as the desktop.
use std::{env, error::Error, fs::OpenOptions};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    match args
        .next()
        .and_then(|value| value.into_string().ok())
        .as_deref()
    {
        Some("--internal-native-writer-lock") if args.next().is_none() => {
            tiller_native_sessions::writer_lock_macos::lock_inherited()?;
        }
        Some("--internal-process-identity") => {
            let pid = args
                .next()
                .ok_or("Missing PID")?
                .to_string_lossy()
                .parse()?;
            if args.next().is_some() {
                return Err("Unexpected argument".into());
            }
            println!("{}", tiller_native_sessions::process_identity::start(pid)?);
        }
        Some("--probe-lock") => {
            let path = args.next().ok_or("Missing lock path")?;
            if args.next().is_some() {
                return Err("Unexpected argument".into());
            }
            let file = OpenOptions::new().read(true).write(true).open(path)?;
            file.try_lock().map_err(|error| format!("{error:?}"))?;
        }
        _ => return Err("Invalid helper request".into()),
    }
    Ok(())
}

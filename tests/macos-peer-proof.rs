mod macos_peer;

use std::{
    io::{Read, Write},
    os::unix::net::{UnixListener, UnixStream},
    process::{Command, Stdio},
    time::Duration,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os();
    let executable = args.next().unwrap();
    if let Some(path) = args.next() {
        let mut stream = UnixStream::connect(path)?;
        if args.next().is_none() {
            assert!(
                macos_peer::same_binary(&stream)?,
                "the signed service was rejected by its client"
            );
        }
        stream.write_all(b"x")?;
        std::thread::sleep(Duration::from_secs(2));
        return Ok(());
    }
    let root = tempfile::tempdir()?;
    let socket = root.path().join("peer.sock");
    let listener = UnixListener::bind(&socket)?;
    let mut same = Command::new(executable).arg(&socket).spawn()?;
    let (mut stream, _) = listener.accept()?;
    let mut ready = [0];
    stream.read_exact(&mut ready)?;
    assert!(
        macos_peer::same_binary(&stream)?,
        "the same signed executable was rejected"
    );
    same.wait()?;
    let mut foreign = Command::new("python3")
        .arg("-c")
        .arg("import socket,sys,time;s=socket.socket(socket.AF_UNIX);s.connect(sys.argv[1]);s.send(b'x');time.sleep(2)")
        .arg(&socket).stdout(Stdio::null()).spawn()?;
    let (mut stream, _) = listener.accept()?;
    stream.read_exact(&mut ready)?;
    assert!(
        !macos_peer::same_binary(&stream).unwrap_or(false),
        "a different executable was accepted"
    );
    foreign.wait()?;
    let other = std::env::var_os("TILLER_OTHER_BINARY").ok_or("missing alternate build")?;
    let mut other = Command::new(other).arg(&socket).arg("unchecked").spawn()?;
    let (mut stream, _) = listener.accept()?;
    stream.read_exact(&mut ready)?;
    assert!(
        !macos_peer::same_binary(&stream).unwrap_or(false),
        "a different build was accepted"
    );
    other.wait()?;
    println!("Accepted the same signed executable and rejected a different executable");
    Ok(())
}

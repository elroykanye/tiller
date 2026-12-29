//! Private Windows pipe transport. Callers must authenticate each peer.
use std::{
    ffi::c_void,
    io,
    os::windows::io::{AsRawHandle, BorrowedHandle, OwnedHandle},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    net::windows::named_pipe::{ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions},
    sync::Mutex,
};

const ERROR_PIPE_BUSY: i32 = 231;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetNamedPipeClientProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
    fn GetNamedPipeServerProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
}

pub type ClientStream = NamedPipeClient;
pub type ServerStream = NamedPipeServer;

pub struct Listener {
    address: PathBuf,
    next: Mutex<NamedPipeServer>,
}

fn new_pipe(address: &Path, first: bool) -> io::Result<NamedPipeServer> {
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        .reject_remote_clients(true);
    crate::windows_private_dir::with_user_only_security_attributes(|attributes| {
        // SAFETY: the descriptor and attributes remain live until creation returns.
        unsafe {
            options
                .create_with_security_attributes_raw(address, attributes as *const _ as *mut c_void)
        }
    })
}

pub fn bind(address: &Path) -> io::Result<Listener> {
    Ok(Listener {
        address: address.to_path_buf(),
        next: Mutex::new(new_pipe(address, true)?),
    })
}

pub async fn accept(listener: &Listener) -> io::Result<ServerStream> {
    let mut next = listener.next.lock().await;
    next.connect().await?;
    let successor = new_pipe(&listener.address, false)?;
    Ok(std::mem::replace(&mut *next, successor))
}

pub async fn connect(address: &Path) -> io::Result<ClientStream> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        match ClientOptions::new().open(address) {
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "The Tiller service is busy.",
                    ));
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            result => return result,
        }
    }
}

fn authenticate(handle: *mut c_void, server: bool) -> io::Result<Option<OwnedHandle>> {
    let query = |pid: &mut u32| {
        // SAFETY: the pipe handle is live and pid is writable.
        let ok = unsafe {
            if server {
                GetNamedPipeServerProcessId(handle, pid)
            } else {
                GetNamedPipeClientProcessId(handle, pid)
            }
        };
        if ok == 0 || *pid == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    };
    let mut first = 0;
    query(&mut first)?;
    let process = crate::windows_process_identity::matching_process(first)?;
    let mut second = 0;
    query(&mut second)?;
    Ok(if first == second { process } else { None })
}

pub fn authenticate_client(stream: &ServerStream) -> io::Result<Option<OwnedHandle>> {
    authenticate(stream.as_raw_handle(), false)
}

pub fn authenticate_server(stream: &ClientStream) -> io::Result<Option<OwnedHandle>> {
    authenticate(stream.as_raw_handle(), true)
}

/// Authenticate the server attached to a borrowed named-pipe client handle.
/// Retain the returned process handle while trusting that connection.
pub fn authenticate_server_handle(handle: BorrowedHandle<'_>) -> io::Result<Option<OwnedHandle>> {
    authenticate(handle.as_raw_handle(), true)
}

/// Return the client process ID recorded by the Windows pipe subsystem.
pub fn client_process_id(stream: &ServerStream) -> io::Result<u32> {
    let mut pid = 0;
    // SAFETY: stream owns a live pipe handle and pid is writable.
    if unsafe { GetNamedPipeClientProcessId(stream.as_raw_handle(), &mut pid) } == 0 || pid == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(pid)
}

//! Lock the inherited open file description for a managed Pi writer.
use std::io;

/// Take a nonblocking exclusive flock on descriptor 3 inherited from Pi.
/// The caller retains the same open file description after this helper exits.
pub fn lock_inherited() -> io::Result<()> {
    // SAFETY: flock takes a descriptor and scalar flags; the parent owns the descriptor.
    if unsafe { libc::flock(3, libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

//! Platform boundary for commands that require a filtered project view.
use std::{io, path::Path};
use tokio::process::Command;

#[cfg(target_os = "linux")]
#[path = "command_isolation_linux.rs"]
mod linux;

#[cfg(target_os = "linux")]
pub(crate) use linux::{linux_project_sandbox, verification_sandbox};

#[cfg(target_os = "linux")]
pub(crate) fn project_sandbox(dir: &Path, bundled_node: Option<&Path>) -> io::Result<Command> {
    Ok(linux_project_sandbox(dir, bundled_node))
}

#[cfg(not(target_os = "linux"))]
fn unsupported() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "Isolated project commands are not available on this platform yet.",
    )
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn project_sandbox(_: &Path, _: Option<&Path>) -> io::Result<Command> {
    Err(unsupported())
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn verification_sandbox(
    _: &Path,
    _: &tiller_core::VerificationPlan,
    _: Option<&Path>,
    _: bool,
) -> io::Result<Command> {
    Err(unsupported())
}

#[cfg(all(test, not(target_os = "linux")))]
mod tests {
    use super::*;

    #[test]
    fn unsupported_platforms_do_not_construct_linux_commands() {
        let error = project_sandbox(Path::new("."), None).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::Unsupported);
        assert!(error.to_string().contains("not available on this platform"));
    }
}

//! A Windows task command that retains the caller's process creation flags.
use std::{ffi::OsStr, io, path::Path};
use tokio::process::Command;

const CREATE_SUSPENDED: u32 = 0x0000_0004;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

/// Build a Windows task without exposing a raw command whose creation flags
/// cannot be inspected. The backend adds suspended startup before spawning.
pub struct WindowsTaskCommand {
    command: Command,
    flags: u32,
}

impl WindowsTaskCommand {
    pub fn new(program: impl AsRef<OsStr>) -> Self {
        Self {
            command: Command::new(program),
            flags: 0,
        }
    }

    pub fn arg(&mut self, value: impl AsRef<OsStr>) -> &mut Self {
        self.command.arg(value);
        self
    }

    pub fn args<I, S>(&mut self, values: I) -> &mut Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        self.command.args(values);
        self
    }

    /// Append an argument without Windows argv quoting, for interpreters such
    /// as cmd.exe that parse their command line themselves.
    pub fn raw_arg(&mut self, value: impl AsRef<OsStr>) -> &mut Self {
        self.command.raw_arg(value);
        self
    }

    pub fn env(&mut self, name: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
        self.command.env(name, value);
        self
    }

    pub fn env_remove(&mut self, name: impl AsRef<OsStr>) -> &mut Self {
        self.command.env_remove(name);
        self
    }

    pub fn env_clear(&mut self) -> &mut Self {
        self.command.env_clear();
        self
    }

    pub fn current_dir(&mut self, directory: impl AsRef<Path>) -> &mut Self {
        self.command.current_dir(directory);
        self
    }

    /// Set the caller's flags; job breakaway and caller-controlled suspension
    /// conflict with the task lifecycle and are rejected before launch.
    pub fn creation_flags(&mut self, flags: u32) -> io::Result<&mut Self> {
        if flags & (CREATE_BREAKAWAY_FROM_JOB | CREATE_SUSPENDED) != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Task creation flags conflict with process containment",
            ));
        }
        self.flags = flags;
        Ok(self)
    }

    pub(crate) fn into_suspended(mut self) -> Command {
        self.command.creation_flags(self.flags | CREATE_SUSPENDED);
        self.command
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_flags_that_conflict_with_containment() {
        let mut command = WindowsTaskCommand::new("cmd.exe");
        assert!(command.creation_flags(CREATE_BREAKAWAY_FROM_JOB).is_err());
        assert!(command.creation_flags(CREATE_SUSPENDED).is_err());
        assert!(command.creation_flags(0x0800_0000).is_ok()); // CREATE_NO_WINDOW
    }
}

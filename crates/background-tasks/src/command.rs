//! A command description that preserves explicit environment changes.
use std::ffi::{OsStr, OsString};

enum EnvironmentChange {
    Set(OsString, OsString),
    Remove(OsString),
}

enum Argument {
    Standard(OsString),
    #[cfg(windows)]
    Raw(OsString),
}

/// Describes one task command without losing whether its environment is cleared.
pub struct TaskCommand {
    program: OsString,
    arguments: Vec<Argument>,
    clear_environment: bool,
    environment: Vec<EnvironmentChange>,
    #[cfg(windows)]
    creation_flags: u32,
}

impl TaskCommand {
    pub fn new(program: impl AsRef<OsStr>) -> Self {
        Self {
            program: program.as_ref().to_owned(),
            arguments: Vec::new(),
            clear_environment: false,
            environment: Vec::new(),
            #[cfg(windows)]
            creation_flags: 0,
        }
    }

    pub fn arg(&mut self, value: impl AsRef<OsStr>) -> &mut Self {
        self.arguments
            .push(Argument::Standard(value.as_ref().to_owned()));
        self
    }

    /// Append a Windows interpreter argument without applying argv quoting.
    #[cfg(windows)]
    pub fn raw_arg(&mut self, value: impl AsRef<OsStr>) -> &mut Self {
        self.arguments
            .push(Argument::Raw(value.as_ref().to_owned()));
        self
    }

    pub fn args<I, S>(&mut self, values: I) -> &mut Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        for value in values {
            self.arg(value);
        }
        self
    }

    pub fn env(&mut self, key: impl AsRef<OsStr>, value: impl AsRef<OsStr>) -> &mut Self {
        self.environment.push(EnvironmentChange::Set(
            key.as_ref().to_owned(),
            value.as_ref().to_owned(),
        ));
        self
    }

    pub fn env_remove(&mut self, key: impl AsRef<OsStr>) -> &mut Self {
        self.environment
            .push(EnvironmentChange::Remove(key.as_ref().to_owned()));
        self
    }

    pub fn env_clear(&mut self) -> &mut Self {
        self.clear_environment = true;
        self.environment.clear();
        self
    }

    #[cfg(windows)]
    pub fn creation_flags(&mut self, flags: u32) -> std::io::Result<&mut Self> {
        let mut probe = crate::windows_command::WindowsTaskCommand::new(&self.program);
        probe.creation_flags(flags)?;
        self.creation_flags = flags;
        Ok(self)
    }

    pub(crate) fn into_command(self) -> crate::LaunchCommand {
        #[cfg(unix)]
        let mut command = tokio::process::Command::new(self.program);
        #[cfg(windows)]
        let mut command = crate::windows_command::WindowsTaskCommand::new(self.program);
        #[cfg(windows)]
        command
            .creation_flags(self.creation_flags)
            .expect("validated task flags");
        for argument in self.arguments {
            match argument {
                Argument::Standard(value) => {
                    command.arg(value);
                }
                #[cfg(windows)]
                Argument::Raw(value) => {
                    command.raw_arg(value);
                }
            }
        }
        if self.clear_environment {
            command.env_clear();
        }
        for change in self.environment {
            match change {
                EnvironmentChange::Set(key, value) => {
                    command.env(key, value);
                }
                EnvironmentChange::Remove(key) => {
                    command.env_remove(key);
                }
            }
        }
        command
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{LaunchRequest, TaskManager};
    use std::{sync::Arc, time::Duration};
    use tokio::{sync::mpsc, time::timeout};

    #[tokio::test]
    async fn clearing_the_environment_keeps_only_subsequent_changes() {
        let project = tempfile::tempdir().unwrap();
        let output = tempfile::tempdir().unwrap();
        let (sender, mut events) = mpsc::unbounded_channel();
        let manager =
            TaskManager::open(output.path(), Arc::new(|_: &LaunchRequest| Ok(())), sender).unwrap();
        let mut command = TaskCommand::new("/bin/sh");
        command
            .env("TILLER_DISCARDED", "discarded")
            .env_clear()
            .env("TILLER_INCLUDED", "expected")
            .env("TILLER_REMOVED", "removed")
            .env_remove("TILLER_REMOVED")
            .args([
                "-c",
                "test -z \"$TILLER_DISCARDED$TILLER_REMOVED\" && printf '%s' \"$TILLER_INCLUDED\"",
            ]);
        let mut task = manager
            .launch_command(
                LaunchRequest {
                    chat_id: "chat".into(),
                    project_dir: project.path().into(),
                    script: "approved test".into(),
                },
                command,
            )
            .await
            .unwrap();
        let chunk = timeout(Duration::from_secs(5), task.output.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(chunk.bytes, b"expected");
        let event = timeout(Duration::from_secs(5), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(event.status.success);
        assert_eq!(event.task_id, task.task_id);
    }
}

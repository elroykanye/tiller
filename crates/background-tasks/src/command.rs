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

    /// Copy a Unix command's program, arguments and environment overrides.
    /// The caller must state whether the source command cleared its environment;
    /// the task manager supplies the working directory and standard streams.
    #[cfg(unix)]
    pub fn from_unix_command(command: &std::process::Command, cleared: bool) -> Self {
        let mut task = Self::new(command.get_program());
        if cleared {
            task.env_clear();
        }
        task.args(command.get_args());
        for (key, value) in command.get_envs() {
            match value {
                Some(value) => {
                    task.env(key, value);
                }
                None => {
                    task.env_remove(key);
                }
            }
        }
        task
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

    /// Capture the exact task environment as bytes for a clean supervisor.
    #[cfg(target_os = "linux")]
    pub(crate) fn into_linux_wire(self) -> std::io::Result<Vec<u8>> {
        use std::{collections::BTreeMap, os::unix::ffi::OsStringExt};
        let mut environment: BTreeMap<OsString, OsString> = if self.clear_environment {
            BTreeMap::new()
        } else {
            std::env::vars_os().collect()
        };
        for change in self.environment {
            match change {
                EnvironmentChange::Set(key, value) => {
                    environment.insert(key, value);
                }
                EnvironmentChange::Remove(key) => {
                    environment.remove(&key);
                }
            }
        }
        let request = crate::supervisor_linux::CommandRequest {
            program: self.program.into_vec(),
            arguments: self
                .arguments
                .into_iter()
                .map(|argument| match argument {
                    Argument::Standard(value) => value.into_vec(),
                })
                .collect(),
            environment: environment
                .into_iter()
                .map(|(key, value)| (key.into_vec(), value.into_vec()))
                .collect(),
        };
        let bytes = serde_json::to_vec(&request)?;
        if bytes.len() > crate::supervisor_linux::MAX_COMMAND_BYTES {
            return Err(std::io::Error::other("Task command is too large"));
        }
        Ok(bytes)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{LaunchRequest, TaskManager};
    use std::{sync::Arc, time::Duration};
    use tokio::{sync::mpsc, time::timeout};

    #[cfg(target_os = "linux")]
    #[test]
    fn supervisor_command_preserves_non_utf8_and_environment_policy() {
        use std::os::unix::ffi::OsStringExt;
        let mut command = TaskCommand::new(OsString::from_vec(b"/tmp/tool-\xff".to_vec()));
        command
            .env("BEFORE", "discarded")
            .env_clear()
            .env("KEPT", "expected")
            .env("REMOVED", "value")
            .env_remove("REMOVED")
            .arg(OsString::from_vec(b"arg-\xfe".to_vec()));
        let wire = command.into_linux_wire().unwrap();
        let request: crate::supervisor_linux::CommandRequest =
            serde_json::from_slice(&wire).unwrap();
        assert_eq!(request.program, b"/tmp/tool-\xff");
        assert_eq!(request.arguments, [b"arg-\xfe".to_vec()]);
        assert_eq!(
            request.environment,
            [(b"KEPT".to_vec(), b"expected".to_vec())]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn copied_command_keeps_an_explicitly_cleared_environment() {
        let mut source = std::process::Command::new("/bin/sh");
        source
            .env_clear()
            .env("ONLY", "expected")
            .args(["-c", "true"]);
        let wire = TaskCommand::from_unix_command(&source, true)
            .into_linux_wire()
            .unwrap();
        let request: crate::supervisor_linux::CommandRequest =
            serde_json::from_slice(&wire).unwrap();
        assert_eq!(
            request.environment,
            [(b"ONLY".to_vec(), b"expected".to_vec())]
        );
        assert_eq!(request.arguments, [b"-c".to_vec(), b"true".to_vec()]);
    }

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

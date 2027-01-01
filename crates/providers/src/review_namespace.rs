//! Linux-only per-review process namespace. The proof directory is masked from
//! the reviewer and its children; the helper alone writes the cleanup proof.
#![cfg(target_os = "linux")]

use std::{
    ffi::OsString,
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, OwnedFd},
        unix::{
            fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
            net::UnixStream,
            process::CommandExt,
        },
    },
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus},
    sync::Arc,
    thread,
    time::Duration,
};
use uuid::Uuid;

pub(crate) struct ReviewNamespace {
    info: UnixStream,
    host_pid: UnixStream,
    proof: File,
    proof_metadata: Metadata,
    proof_root: PathBuf,
    proof_path: PathBuf,
    session: String,
    attempt: Uuid,
    expected_program: PathBuf,
    intent: serde_json::Value,
}

fn duplicate(fd: i32) -> io::Result<Arc<OwnedFd>> {
    let copy = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 201) };
    if copy < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fcntl returned a new descriptor, owned by this value.
    Ok(Arc::new(unsafe { OwnedFd::from_raw_fd(copy) }))
}

impl ReviewNamespace {
    pub(crate) fn prepare(
        profile: &Path,
        session: &str,
        attempt: Uuid,
        program: &std::ffi::OsStr,
        arguments: &[OsString],
    ) -> io::Result<(Self, Command)> {
        let profile = profile.canonicalize()?;
        let intent: serde_json::Value =
            serde_json::from_reader(tiller_native_sessions::open_evidence_no_follow(
                &profile
                    .join("native-v1")
                    .join(session)
                    .join("premium-dispatch-intent.json"),
            )?)?;
        if intent["attempt"] != attempt.to_string() || intent["reviewer"] != session {
            return Err(io::Error::other("review intent changed"));
        }
        let proof_root = profile.join("private-review-proofs");
        match fs::DirBuilder::new().mode(0o700).create(&proof_root) {
            Ok(()) => File::open(&profile)?.sync_all()?,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error),
        }
        let root_meta = fs::symlink_metadata(&proof_root)?;
        if !root_meta.is_dir()
            || root_meta.uid() != unsafe { libc::geteuid() }
            || root_meta.mode() & 0o077 != 0
            || proof_root.canonicalize()? != proof_root
        {
            return Err(io::Error::other("invalid private review proof directory"));
        }
        let proof_path = proof_root.join(format!("{attempt}.json"));
        let proof = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&proof_path)?;
        let proof_metadata = proof.metadata()?;
        if !proof_metadata.is_file() || proof_metadata.nlink() != 1 {
            return Err(io::Error::other("invalid review proof file"));
        }
        proof.sync_all()?;
        File::open(&proof_root)?.sync_all()?;
        let (info, info_child) = UnixStream::pair()?;
        info.set_read_timeout(Some(Duration::from_secs(10)))?;
        let (host_pid, pid_child) = UnixStream::pair()?;
        host_pid.set_write_timeout(Some(Duration::from_secs(10)))?;
        let info_source = duplicate(info_child.as_raw_fd())?;
        let pid_source = duplicate(pid_child.as_raw_fd())?;
        drop(info_child);
        drop(pid_child);
        let expected_program = Path::new(program).canonicalize()?;
        let mut command = Command::new("/usr/bin/bwrap");
        command
            .args([
                "--unshare-user",
                "--unshare-pid",
                "--die-with-parent",
                "--bind",
                "/",
                "/",
                "--dev-bind",
                "/dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
            ])
            .arg(&proof_root)
            .args(["--info-fd", "197"])
            .arg(program)
            .args(arguments)
            .env("TILLER_NATIVE_HOST_PID_FD", "196")
            .env_remove("TILLER_REVIEW_NAMESPACE");
        // SAFETY: dup2 is async-signal-safe and both source descriptors remain owned.
        unsafe {
            command.pre_exec(move || {
                if libc::dup2(info_source.as_raw_fd(), 197) < 0
                    || libc::dup2(pid_source.as_raw_fd(), 196) < 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        Ok((
            Self {
                info,
                host_pid,
                proof,
                proof_metadata,
                proof_root,
                proof_path,
                session: session.into(),
                attempt,
                expected_program,
                intent,
            },
            command,
        ))
    }

    pub(crate) fn provide_host_pid(&mut self, leader: &mut Child) -> io::Result<()> {
        let mut bytes = Vec::new();
        (&mut self.info).take(16385).read_to_end(&mut bytes)?;
        if bytes.len() > 16384 {
            return Err(io::Error::other("invalid namespace information"));
        }
        let value: serde_json::Value = serde_json::from_slice(&bytes)?;
        let init = value["child-pid"]
            .as_u64()
            .filter(|pid| *pid > 0 && *pid <= i32::MAX as u64)
            .ok_or_else(|| io::Error::other("missing namespace identity"))?;
        for _ in 0..250 {
            if leader.try_wait()?.is_some() {
                return Err(io::Error::other("review namespace exited during startup"));
            }
            let children = fs::read_to_string(format!("/proc/{init}/task/{init}/children"))?;
            let mut ids = children.split_whitespace();
            if let (Some(one), None) = (ids.next(), ids.next())
                && let Ok(pid) = one.parse::<u32>()
                && let Ok(executable) = fs::canonicalize(format!("/proc/{pid}/exe"))
                && executable == self.expected_program
            {
                writeln!(self.host_pid, "{pid}")?;
                self.host_pid.shutdown(std::net::Shutdown::Write)?;
                return Ok(());
            }
            thread::sleep(Duration::from_millis(20));
        }
        Err(io::Error::other(
            "review writer identity was not established",
        ))
    }

    pub(crate) fn save_cleanup(
        &mut self,
        status: Option<ExitStatus>,
        startup_failed: bool,
    ) -> io::Result<()> {
        use std::os::unix::process::ExitStatusExt;
        let current = fs::symlink_metadata(&self.proof_path)?;
        if !current.is_file()
            || current.nlink() != 1
            || current.dev() != self.proof_metadata.dev()
            || current.ino() != self.proof_metadata.ino()
        {
            return Err(io::Error::other("review proof was replaced"));
        }
        let record = serde_json::json!({"version":1,"session":self.session,"attempt":self.attempt.to_string(),
            "intent":self.intent,"namespace":"pid","localDescendantsReaped":true,"startupFailed":startup_failed,"exitCode":status.and_then(|s|s.code()),"signal":status.and_then(|s|s.signal())});
        serde_json::to_writer(&mut self.proof, &record)?;
        self.proof.write_all(b"\n")?;
        self.proof.sync_all()?;
        File::open(&self.proof_root)?.sync_all()
    }
}

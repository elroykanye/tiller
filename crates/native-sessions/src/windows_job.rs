//! Owned Windows job containment for a process and its descendants.
use std::{
    io,
    os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle},
    ptr,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_ASSOCIATE_COMPLETION_PORT, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectAssociateCompletionPortInformation,
    JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::{
    Foundation::{ERROR_NO_MORE_FILES, FILETIME, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
        },
        IO::{CreateIoCompletionPort, GetQueuedCompletionStatus, OVERLAPPED},
        Threading::{
            GetProcessId, GetProcessIdOfThread, GetProcessTimes, OpenThread, ResumeThread,
            THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
        },
    },
};

pub struct ProcessJob(OwnedHandle, Option<std::sync::Arc<()>>);

/// Completion notifications belong to one job and its original child.
pub struct JobExitNotifications {
    port: OwnedHandle,
    child_pid: u32,
    child_start: String,
    owner: std::sync::Arc<()>,
}

/// Evidence created only after observing the original child's exit and the
/// job's notification that all its processes terminated.
pub struct CompletedJob {
    pub(crate) child_pid: u32,
    pub(crate) child_start: String,
}

#[derive(Debug)]
pub enum TrackedSpawnError {
    /// No child code ran and no reservation handoff was attempted.
    NotStarted(io::Error),
    /// A reservation may exist or the child may have been resumed.
    Uncertain(io::Error),
}

impl JobExitNotifications {
    fn wait(self, deadline: Instant) -> io::Result<CompletedJob> {
        const NEW_PROCESS: u32 = 6;
        const ACTIVE_PROCESS_ZERO: u32 = 4;
        let mut observed_child = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Job cleanup was not confirmed",
                ));
            }
            let milliseconds = remaining.as_millis().max(1).min(u32::MAX as u128 - 1) as u32;
            let mut message = 0;
            let mut key = 0;
            let mut process: *mut OVERLAPPED = ptr::null_mut();
            // SAFETY: the port is live; Windows writes to the three output pointers.
            let received = unsafe {
                GetQueuedCompletionStatus(
                    self.port.as_raw_handle(),
                    &mut message,
                    &mut key,
                    &mut process,
                    milliseconds,
                )
            };
            if received == 0 {
                return Err(io::Error::last_os_error());
            }
            if key != 1 {
                return Err(io::Error::other("Unexpected job notification"));
            }
            if message == NEW_PROCESS && process as usize == self.child_pid as usize {
                observed_child = true;
            } else if message == ACTIVE_PROCESS_ZERO && observed_child {
                return Ok(CompletedJob {
                    child_pid: self.child_pid,
                    child_start: self.child_start,
                });
            }
        }
    }
}

impl ProcessJob {
    /// Attach the suspended child to a tracked job, run the reservation
    /// handoff, then let the child start.
    ///
    /// # Safety
    /// The command must specify CREATE_SUSPENDED and must not allow breakaway.
    /// The callback must not resume the child and must return the object that
    /// keeps its reservation stable. The caller must run within a Tokio runtime.
    /// If resuming fails, cleanup is called only after the tracked job exits;
    /// it must remove only the reservation identified by the supplied proof.
    pub unsafe fn spawn_tracked_suspended<G: Send + 'static>(
        command: &mut tokio::process::Command,
        before_resume: impl FnOnce(&tokio::process::Child) -> io::Result<G>,
        after_failed_resume: impl Fn(&G, &CompletedJob) -> io::Result<()> + Send + 'static,
    ) -> Result<(tokio::process::Child, Self, JobExitNotifications, G), TrackedSpawnError> {
        let mut child = command.spawn().map_err(TrackedSpawnError::NotStarted)?;
        let attached = (|| {
            let raw = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("The child process handle is unavailable"))?;
            // SAFETY: the caller guarantees suspended startup without breakaway.
            let process = unsafe { BorrowedHandle::borrow_raw(raw) };
            unsafe { Self::attach_tracked(process) }
        })();
        let (job, notifications) = match attached {
            Ok(attached) => attached,
            Err(error) => {
                let _ = child.start_kill();
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                return Err(TrackedSpawnError::NotStarted(error));
            }
        };
        let retention = match before_resume(&child) {
            Ok(retention) => retention,
            Err(error) => {
                // The child has not run; dropping the job requests termination.
                drop(job);
                let _ = child.start_kill();
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                return Err(TrackedSpawnError::Uncertain(error));
            }
        };
        let resume = child
            .raw_handle()
            .ok_or_else(|| io::Error::other("The child process handle is unavailable"))
            .and_then(|raw| {
                // SAFETY: the handoff has not resumed the process.
                unsafe { Self::resume_suspended(BorrowedHandle::borrow_raw(raw)) }
            });
        if let Err(error) = resume {
            let _ = job.terminate();
            tokio::spawn(async move {
                // Keep the caller's session pin until this exact job settles.
                let completion = job
                    .wait_tracked(notifications, child, Duration::from_secs(15))
                    .await;
                let mut cleared = false;
                if let Ok((_, proof)) = completion {
                    // A concurrent reader may briefly hold the admission lock.
                    // Retry only that transient conflict, with the same proof and pin.
                    for _ in 0..20 {
                        match after_failed_resume(&retention, &proof) {
                            Ok(()) => {
                                cleared = true;
                                break;
                            }
                            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                            Err(_) => break,
                        }
                    }
                }
                if !cleared {
                    // Without evidence, keep the pin for the life of the service.
                    std::future::pending::<()>().await;
                }
                drop(retention);
            });
            return Err(TrackedSpawnError::Uncertain(error));
        }
        Ok((child, job, notifications, retention))
    }

    /// Wait for the original child and the job's all-processes-exited event.
    /// A timeout or missing event leaves the outcome unconfirmed.
    pub async fn wait_tracked(
        self,
        notifications: JobExitNotifications,
        mut child: tokio::process::Child,
        timeout: Duration,
    ) -> io::Result<(std::process::ExitStatus, CompletedJob)> {
        {
            let raw = child
                .raw_handle()
                .ok_or_else(|| io::Error::other("The tracked child handle is unavailable"))?;
            let mut created = FILETIME::default();
            let mut exited = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            // SAFETY: the child handle and output structures remain live for this call.
            let identified =
                unsafe { GetProcessTimes(raw, &mut created, &mut exited, &mut kernel, &mut user) }
                    != 0;
            let ticks =
                (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
            let matching_job = self
                .1
                .as_ref()
                .is_some_and(|owner| std::sync::Arc::ptr_eq(owner, &notifications.owner));
            if !identified
                || !matching_job
                || unsafe { GetProcessId(raw) } != notifications.child_pid
                || ticks == 0
                || format!("windows:{ticks}") != notifications.child_start
            {
                return Err(io::Error::other("The tracked child changed"));
            }
        }
        let deadline = Instant::now() + timeout;
        let status = tokio::time::timeout(timeout, child.wait())
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "The child did not exit"))??;
        let proof = tokio::task::spawn_blocking(move || {
            // Keep the job alive until the completion notification is read.
            let _job = self;
            notifications.wait(deadline)
        })
        .await
        .map_err(|_| io::Error::other("The job observer stopped"))??;
        Ok((status, proof))
    }

    /// Start a suspended child and attach it before allowing it to execute.
    /// If attachment fails, request termination and arrange to reap the child.
    ///
    /// # Safety
    /// The command must specify CREATE_SUSPENDED and must not permit job
    /// breakaway. Its caller must run within a Tokio runtime.
    pub unsafe fn spawn_suspended(
        command: &mut tokio::process::Command,
    ) -> io::Result<(tokio::process::Child, Self)> {
        let mut child = command.spawn()?;
        let result = match child.raw_handle() {
            Some(raw) => {
                // SAFETY: the caller guarantees suspended startup; the child
                // and its process handle stay alive during attachment.
                unsafe { Self::attach_and_resume_suspended(BorrowedHandle::borrow_raw(raw)) }
            }
            None => Err(io::Error::other("The child process handle is unavailable")),
        };
        match result {
            Ok(job) => Ok((child, job)),
            Err(error) => {
                let _ = child.start_kill();
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                Err(error)
            }
        }
    }

    fn create() -> io::Result<Self> {
        // SAFETY: both optional arguments are null; the new handle is checked below.
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW returned a uniquely owned handle.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the handle and limits remain live through this call.
        if unsafe {
            SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle, None))
    }

    fn assign(&self, process: BorrowedHandle<'_>) -> io::Result<()> {
        // SAFETY: both process and job handles remain live during assignment.
        if unsafe { AssignProcessToJobObject(self.0.as_raw_handle(), process.as_raw_handle()) } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// The caller must keep the process from running until attachment completes.
    pub fn attach(process: BorrowedHandle<'_>) -> io::Result<Self> {
        let job = Self::create()?;
        job.assign(process)?;
        Ok(job)
    }

    /// Attach an inactive job to a completion port before assigning the child.
    /// Missing notifications never count as cleanup evidence.
    ///
    /// # Safety
    /// The process must have been created suspended with breakaway disabled,
    /// and must remain suspended until the caller has finished its handoff.
    pub unsafe fn attach_tracked(
        process: BorrowedHandle<'_>,
    ) -> io::Result<(Self, JobExitNotifications)> {
        // SAFETY: creating a new completion port uses the documented sentinel.
        let raw = unsafe { CreateIoCompletionPort(INVALID_HANDLE_VALUE, ptr::null_mut(), 0, 1) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let port = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut job = Self::create()?;
        let association = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
            CompletionKey: 1usize as *mut _,
            CompletionPort: port.as_raw_handle(),
        };
        // SAFETY: the job is inactive and the association and port stay live.
        if unsafe {
            SetInformationJobObject(
                job.0.as_raw_handle(),
                JobObjectAssociateCompletionPortInformation,
                (&association as *const JOBOBJECT_ASSOCIATE_COMPLETION_PORT).cast(),
                std::mem::size_of_val(&association) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: process is held by the caller and has not resumed.
        let child_pid = unsafe { GetProcessId(process.as_raw_handle()) };
        if child_pid == 0 {
            return Err(io::Error::last_os_error());
        }
        let child_start = crate::process_identity::start(child_pid)?;
        job.assign(process)?;
        let owner = std::sync::Arc::new(());
        job.1 = Some(std::sync::Arc::clone(&owner));
        Ok((
            job,
            JobExitNotifications {
                port,
                child_pid,
                child_start,
                owner,
            },
        ))
    }

    /// Attach a newly created suspended process before allowing it to execute.
    ///
    /// # Safety
    /// The caller must have created this process with `CREATE_SUSPENDED`, must
    /// not have resumed it, and must terminate and reap it if this returns an
    /// error. The process handle must stay live through this call.
    pub unsafe fn attach_and_resume_suspended(process: BorrowedHandle<'_>) -> io::Result<Self> {
        let job = Self::attach(process)?;
        // SAFETY: the caller guarantees this process remains suspended.
        unsafe { Self::resume_suspended(process) }?;
        Ok(job)
    }

    /// Resume the single initial thread after a suspended-process handoff.
    ///
    /// # Safety
    /// The process must have been created suspended and not yet resumed.
    pub unsafe fn resume_suspended(process: BorrowedHandle<'_>) -> io::Result<()> {
        // SAFETY: the caller supplies a live process handle.
        let pid = unsafe { GetProcessId(process.as_raw_handle()) };
        if pid == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a successful snapshot returns a new owned kernel handle.
        let raw = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if raw == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let snapshot = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut entry = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut primary = None;
        // SAFETY: snapshot is live and entry points to writable storage.
        let mut more = unsafe { Thread32First(snapshot.as_raw_handle(), &mut entry) };
        while more != 0 {
            if entry.th32OwnerProcessID == pid {
                if primary.replace(entry.th32ThreadID).is_some() {
                    return Err(io::Error::other(
                        "The suspended process has multiple threads",
                    ));
                }
            }
            // SAFETY: snapshot and entry remain valid through enumeration.
            more = unsafe { Thread32Next(snapshot.as_raw_handle(), &mut entry) };
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
            return Err(error);
        }
        let tid = primary.ok_or_else(|| io::Error::other("Suspended process has no thread"))?;
        // SAFETY: OpenThread returns null on failure or a new owned thread handle.
        let raw = unsafe {
            OpenThread(
                THREAD_SUSPEND_RESUME | THREAD_QUERY_LIMITED_INFORMATION,
                0,
                tid,
            )
        };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let thread = unsafe { OwnedHandle::from_raw_handle(raw) };
        // SAFETY: thread is live; its owner must remain the held process.
        if unsafe { GetProcessIdOfThread(thread.as_raw_handle()) } != pid {
            return Err(io::Error::other(
                "Suspended process thread changed ownership",
            ));
        }
        // SAFETY: thread is the unique thread of the caller's suspended child.
        let previous = unsafe { ResumeThread(thread.as_raw_handle()) };
        if previous == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        if previous != 1 {
            return Err(io::Error::other("Unexpected suspended thread state"));
        }
        Ok(())
    }

    /// Wait for the job's active count to reach zero. Individual process handles
    /// can become signalled later; callers requiring confirmed exit must wait for them.
    pub fn terminate_and_wait_for_empty_job(&self, wait: Duration) -> io::Result<()> {
        self.terminate()?;
        let deadline = Instant::now() + wait;
        loop {
            if self.active_processes()? == 0 {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Processes are still stopping.",
                ));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Request termination without blocking the caller's event loop.
    pub fn terminate(&self) -> io::Result<()> {
        // SAFETY: this object owns a live job handle.
        if unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// The active count describes job membership; it does not replace waiting
    /// on individual process handles when their actual exit must be observed.
    pub fn active_processes(&self) -> io::Result<u32> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: accounting points to a writable structure of the required size.
        if unsafe {
            QueryInformationJobObject(
                self.0.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                std::mem::size_of_val(&accounting) as u32,
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(accounting.ActiveProcesses)
    }
}

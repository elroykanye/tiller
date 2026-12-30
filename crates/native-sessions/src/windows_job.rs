//! Owned Windows job containment for a process and its descendants.
use std::{
    io,
    os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle},
    ptr,
    time::{Duration, Instant},
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JobObjectBasicAccountingInformation, JobObjectExtendedLimitInformation,
    QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::{
    Foundation::{ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, TH32CS_SNAPTHREAD, THREADENTRY32, Thread32First, Thread32Next,
        },
        Threading::{
            GetProcessId, GetProcessIdOfThread, OpenThread, ResumeThread,
            THREAD_QUERY_LIMITED_INFORMATION, THREAD_SUSPEND_RESUME,
        },
    },
};

pub struct ProcessJob(OwnedHandle);

impl ProcessJob {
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

    /// The caller must keep the process from running until attachment completes.
    pub fn attach(process: BorrowedHandle<'_>) -> io::Result<Self> {
        // SAFETY: both optional arguments are null; the new handle is checked below.
        let raw = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW returned a uniquely owned handle.
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: handle and process remain live; limits has the required layout and size.
        if unsafe {
            SetInformationJobObject(
                handle.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
            || unsafe { AssignProcessToJobObject(handle.as_raw_handle(), process.as_raw_handle()) }
                == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(handle))
    }

    /// Attach a newly created suspended process before allowing it to execute.
    ///
    /// # Safety
    /// The caller must have created this process with `CREATE_SUSPENDED`, must
    /// not have resumed it, and must terminate and reap it if this returns an
    /// error. The process handle must stay live through this call.
    pub unsafe fn attach_and_resume_suspended(process: BorrowedHandle<'_>) -> io::Result<Self> {
        let job = Self::attach(process)?;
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
        Ok(job)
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

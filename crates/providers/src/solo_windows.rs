//! Windows process ownership for one managed solo turn.
use super::TurnError;
use std::{
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tiller_native_sessions::{
    Registry, SupervisedSessionPin,
    windows_job::{JobExitNotifications, ProcessJob, TrackedSpawnError},
};
use tokio::{
    process::{Child, Command},
    sync::oneshot,
    task::JoinHandle,
};

pub(super) struct TrackedTurn {
    job: ProcessJob,
    notifications: JobExitNotifications,
    pin: SupervisedSessionPin,
}

pub(super) fn spawn(
    command: &mut Command,
    registry: &Registry,
    transcript: &str,
    attempt: &str,
    started: Option<&AtomicBool>,
) -> Result<(Child, TrackedTurn), TurnError> {
    let guard = registry
        .lock_fresh_writer(transcript)
        .map_err(|_| TurnError::NotStarted {
            message: "This session is still owned or needs recovery. No reply was started.".into(),
        })?;
    let pin = guard
        .pin_supervised_session()
        .map_err(|_| TurnError::NotStarted {
            message: "The session directory could not be safely retained. No reply was started."
                .into(),
        })?;
    command
        .env("TILLER_ADMISSION_ATTEMPT", attempt)
        .env("TILLER_CLAUDE_JOB_OWNED", "1")
        .creation_flags(0x0000_0004); // CREATE_SUSPENDED
    if let Some(started) = started {
        // A failure after resume cannot be described as not started.
        started.store(true, Ordering::Release);
    }
    // SAFETY: the command starts suspended without breakaway; the callback
    // records the exact child before releasing its reservation.
    let cleanup_registry = registry.clone();
    let cleanup_transcript = transcript.to_owned();
    let cleanup_attempt = attempt.to_owned();
    let (child, job, notifications, pin) = unsafe {
        ProcessJob::spawn_tracked_suspended(
            command,
            |child| {
                let pid = child
                    .id()
                    .ok_or_else(|| io::Error::other("Missing child ID"))?;
                guard.mark_supervised_attempt(attempt, pid)?;
                drop(guard);
                Ok(pin)
            },
            move |pin, proof| {
                cleanup_registry.finish_supervised_attempt(
                    &cleanup_transcript,
                    &cleanup_attempt,
                    proof,
                    pin,
                )
            },
        )
    }
    .map_err(|error| match error {
        TrackedSpawnError::NotStarted(error) => TurnError::NotStarted {
            message: format!("Provider process could not start ({:?}).", error.kind()),
        },
        TrackedSpawnError::Uncertain(_) => TurnError::CleanupUnknown {
            metered_tokens: None,
        },
    })?;
    Ok((
        child,
        TrackedTurn {
            job,
            notifications,
            pin,
        },
    ))
}

pub(super) fn observe(
    tracked: TrackedTurn,
    child: Child,
    registry: Registry,
    transcript: String,
    attempt: String,
) -> (oneshot::Sender<()>, JoinHandle<io::Result<()>>) {
    let (start, wait) = oneshot::channel();
    let observer = tokio::spawn(async move {
        wait.await
            .map_err(|_| io::Error::other("The turn ended without a cleanup handoff"))?;
        let (_, proof) = tracked
            .job
            .wait_tracked(tracked.notifications, child, Duration::from_secs(10))
            .await?;
        registry.finish_supervised_attempt(&transcript, &attempt, &proof, &tracked.pin)
    });
    (start, observer)
}

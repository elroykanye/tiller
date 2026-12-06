use chrono::DateTime;
use std::fs;
use tiller_scheduler::{NewSchedule, Scheduler};

fn new(cron: &str, recurring: bool) -> NewSchedule {
    NewSchedule {
        cron: cron.into(),
        prompt: "Check the project.".into(),
        timezone: Some("Africa/Douala".into()),
        recurring,
        expires_after_days: Some(3),
    }
}
fn ms(iso: &str) -> i64 {
    DateTime::parse_from_rfc3339(iso)
        .unwrap()
        .timestamp_millis()
}

#[test]
fn local_time_jitter_persists_and_expired_lease_retries_same_occurrence() {
    let dir = tempfile::tempdir().unwrap();
    let s = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-12-01T08:00:00Z");
    let id = s.create(new("30 10 * * *", false), start).unwrap().id;
    let due = s.status(start).unwrap()[0].due_at_ms.unwrap();
    let nominal = ms("2026-12-01T09:30:00Z");
    assert!((1_000..60_000).contains(&(due - nominal)));
    assert_ne!(due - nominal, 30_000);
    assert!(s.claim_due(due - 1, true, 100).unwrap().is_none());
    assert!(s.claim_due(due, false, 100).unwrap().is_none());
    let first = s.claim_due(due + 600_000, true, 100).unwrap().unwrap();
    assert_eq!(first.job_id, id);
    let reopened = Scheduler::open(dir.path()).unwrap();
    assert!(
        reopened
            .claim_due(due + 600_099, true, 100)
            .unwrap()
            .is_none()
    );
    let second = reopened
        .claim_due(due + 600_100, true, 100)
        .unwrap()
        .unwrap();
    assert_eq!(first.key, second.key);
    assert_ne!(first.lease_id, second.lease_id);
    assert!(!s.ack(&first, due + 600_100).unwrap());
    assert!(s.retry(&second).unwrap());
    let last = s.claim_due(due + 600_101, true, 100).unwrap().unwrap();
    assert_eq!(last.key, second.key);
    assert!(s.ack(&last, due + 600_101).unwrap());
    assert!(
        Scheduler::open(dir.path()).unwrap().status(due).unwrap()[0]
            .due_at_ms
            .is_none()
    );
    assert!(s.claim_due(due + 86_400_000, true, 100).unwrap().is_none());
}

#[test]
fn missed_recurrences_coalesce_after_delivery_and_expire() {
    let dir = tempfile::tempdir().unwrap();
    let s = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-12-01T08:00:00Z");
    let job = s.create(new("*/5 * * * *", true), start).unwrap();
    let due = s.status(start).unwrap()[0].due_at_ms.unwrap();
    let later = due + 3_600_000;
    let delivery = s.claim_due(later, true, 500).unwrap().unwrap();
    assert_eq!(delivery.scheduled_at_ms, due);
    s.ack(&delivery, later).unwrap();
    let next = s.status(later).unwrap()[0].due_at_ms.unwrap();
    assert_eq!(next, later + 300_000);
    assert!(s.claim_due(later, true, 100).unwrap().is_none());
    let delivery = s.claim_due(next, true, 100).unwrap().unwrap();
    s.ack(&delivery, next).unwrap();
    let expiry = job.expires_at_ms.unwrap();
    assert!(s.claim_due(expiry, true, 100).unwrap().is_none());
    assert!(s.status(expiry).unwrap()[0].due_at_ms.is_none());
}

#[test]
fn registry_reconciles_manual_edits_and_deletion_without_restart() {
    let dir = tempfile::tempdir().unwrap();
    let s = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-12-01T08:00:00Z");
    let job = s.create(new("* * * * *", false), start).unwrap();
    let path = dir.path().join("SESSION-CRONS.md");
    let contents = fs::read_to_string(&path)
        .unwrap()
        .replace("Check the project.", "Review the notes.");
    fs::write(
        &path,
        format!("{contents}\n## Team notes\nSweep after handover.\n"),
    )
    .unwrap();
    let due = s.status(start).unwrap()[0].due_at_ms.unwrap();
    let claimed = s.claim_due(due, true, 500).unwrap().unwrap();
    assert_eq!(claimed.prompt, "Review the notes.");
    assert!(s.delete(job.id).unwrap());
    assert!(
        fs::read_to_string(&path)
            .unwrap()
            .contains("Sweep after handover.")
    );
    assert!(s.list().unwrap().is_empty());
    assert!(s.claim_due(due + 500, true, 500).unwrap().is_none());
    fs::write(&path, "broken").unwrap();
    assert!(s.list().is_err());
    assert!(s.create(new("* * * * *", true), start).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "broken");
}

#[test]
fn dst_and_cron_validation() {
    let dir = tempfile::tempdir().unwrap();
    let s = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-03-07T00:00:00Z");
    let mut job = new("0 9 * * *", true);
    job.timezone = Some("America/New_York".into());
    s.create(job, start).unwrap();
    let due = s.status(start).unwrap()[0].due_at_ms.unwrap();
    assert_eq!(due / 60_000, ms("2026-03-07T14:00:00Z") / 60_000);
    let deliver = s.claim_due(due, true, 100).unwrap().unwrap();
    s.ack(&deliver, due).unwrap();
    let next = s.status(due).unwrap()[0].due_at_ms.unwrap();
    assert_eq!(next - due, 23 * 3_600_000);
    assert!(s.create(new("* * * * * *", true), start).is_err());
    assert!(s.create(new("67 9 * * *", true), start).is_err());
}

#[test]
fn racing_claims_across_two_stores_deliver_once() {
    let dir = tempfile::tempdir().unwrap();
    let a = Scheduler::open(dir.path()).unwrap();
    let b = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-12-01T08:00:00Z");
    a.create(new("* * * * *", false), start).unwrap();
    a.create(new("* * * * *", false), start).unwrap();
    let now = start + 180_000;
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let handles = [a, b]
        .into_iter()
        .map(|s| {
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                s.claim_due(now, true, 1000).unwrap()
            })
        })
        .collect::<Vec<_>>();
    let claims = handles
        .into_iter()
        .filter_map(|h| h.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(claims.len(), 1);
}

#[test]
fn pause_survives_restart_and_repeated_resume_preserves_next_slot() {
    let dir = tempfile::tempdir().unwrap();
    let s = Scheduler::open(dir.path()).unwrap();
    let now = ms("2026-12-01T08:00:00Z");
    let job = s.create(new("* * * * *", true), now).unwrap();
    // Existing registries from before pause support open active.
    let file = dir.path().join("SESSION-CRONS.md");
    fs::write(
        &file,
        fs::read_to_string(&file)
            .unwrap()
            .replace("    \"paused\": false,\n", ""),
    )
    .unwrap();
    assert!(!s.status(now).unwrap()[0].schedule.paused);
    assert!(s.set_paused(job.id, true, now).unwrap());
    let later = now + 7_200_000;
    let s = Scheduler::open(dir.path()).unwrap();
    let status = s.status(later).unwrap().remove(0);
    assert!(status.schedule.paused);
    assert!(status.due_at_ms.is_none());
    assert!(s.claim_due(later, true, 500).unwrap().is_none());
    assert!(s.set_paused(job.id, false, later).unwrap());
    let due = s.status(later).unwrap()[0].due_at_ms.unwrap();
    assert!(due > later);
    assert!(s.set_paused(job.id, false, due).unwrap());
    let delivery = s.claim_due(due, true, 500).unwrap().unwrap();
    assert!(s.ack(&delivery, due).unwrap());
    assert!(s.claim_due(due, true, 500).unwrap().is_none());
}

#[test]
fn pause_preserves_leased_one_shot_and_prevents_concurrent_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let a = Scheduler::open(dir.path()).unwrap();
    let b = Scheduler::open(dir.path()).unwrap();
    let start = ms("2026-12-01T08:00:00Z");
    let job = a.create(new("* * * * *", false), start).unwrap();
    let later = start + 120_000;
    let first = a.claim_due(later, true, 100).unwrap().unwrap();
    b.set_paused(job.id, true, later).unwrap();
    let other = b.create(new("* * * * *", false), start).unwrap();
    assert!(b.claim_due(later + 1, true, 100).unwrap().is_none());
    assert!(a.retry(&first).unwrap());
    let second = b.claim_due(later + 2, true, 100).unwrap().unwrap();
    assert_eq!(second.job_id, other.id);
    assert!(b.ack(&second, later + 2).unwrap());
    assert!(a.claim_due(later + 200, true, 100).unwrap().is_none());
    b.set_paused(job.id, false, later + 201).unwrap();
    let replacement = b.claim_due(later + 201, true, 100).unwrap().unwrap();
    assert_eq!(first.key, replacement.key);
    assert!(!a.ack(&first, later + 202).unwrap());
    a.set_paused(job.id, true, later + 202).unwrap();
    assert!(b.ack(&replacement, later + 202).unwrap());
    a.set_paused(job.id, false, later + 300).unwrap();
    assert!(a.claim_due(later + 300, true, 100).unwrap().is_none());
}

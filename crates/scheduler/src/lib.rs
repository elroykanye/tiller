//! A session's editable Markdown registry and its crash-recoverable delivery cursor.
//! Claim work only when idle. Persist the turn with its delivery key before acknowledging it.
//! If a process dies in that interval, the next claim repeats the key.
use chrono::DateTime;
use chrono_tz::Tz;
use croner::Cron;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    str::FromStr,
};
use uuid::Uuid;

const REGISTRY: &str = "SESSION-CRONS.md";
const CURSORS: &str = ".session-cron-cursors.json";
const DAY_MS: i64 = 86_400_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NewSchedule {
    pub cron: String,
    pub prompt: String,
    /// None resolves the current system IANA timezone when the job is created.
    pub timezone: Option<String>,
    pub recurring: bool,
    /// Recurring schedules default to seven days. One-shots have no expiration.
    pub expires_after_days: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Schedule {
    pub id: Uuid,
    pub cron: String,
    pub prompt: String,
    pub timezone: String,
    pub recurring: bool,
    #[serde(default)]
    pub paused: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resumed_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pacing_reason: Option<String>,
    pub created_at_ms: i64,
    pub expires_at_ms: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Delivery {
    pub job_id: Uuid,
    pub scheduled_at_ms: i64,
    pub prompt: String,
    pub key: String,
    pub lease_id: Uuid,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ScheduleStatus {
    #[serde(flatten)]
    pub schedule: Schedule,
    /// Includes the stable per-job jitter. An overdue time waits for the session to become idle.
    pub due_at_ms: Option<i64>,
    pub last_delivered_at_ms: Option<i64>,
    pub lease_until_ms: Option<i64>,
}

#[derive(Default, Serialize, Deserialize)]
struct Cursor {
    last_delivered_at_ms: Option<i64>,
    through_ms: Option<i64>,
    lease: Option<Lease>,
}
#[derive(Serialize, Deserialize)]
struct Lease {
    delivery: Delivery,
    until_ms: i64,
}

fn invalid(detail: impl ToString) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, detail.to_string())
}
fn time(ms: i64) -> io::Result<DateTime<chrono::Utc>> {
    DateTime::from_timestamp_millis(ms).ok_or_else(|| invalid("Timestamp out of range"))
}

impl Schedule {
    fn clock(&self) -> io::Result<(Option<Cron>, Tz)> {
        let interval = self.interval()?;
        if interval.is_none() && self.cron.split_whitespace().count() != 5 {
            return Err(invalid("Expected five cron fields or @every Ns"));
        }
        if self.prompt.trim().is_empty() {
            return Err(invalid("Schedule prompt is empty"));
        }
        if self.recurring != self.expires_at_ms.is_some()
            || self
                .expires_at_ms
                .is_some_and(|end| end <= self.created_at_ms)
        {
            return Err(invalid("A recurring job requires an expiry after creation"));
        }
        let zone = self.timezone.parse::<Tz>().map_err(invalid)?;
        Ok((
            if interval.is_some() {
                None
            } else {
                Some(Cron::from_str(&self.cron).map_err(invalid)?)
            },
            zone,
        ))
    }

    fn interval(&self) -> io::Result<Option<i64>> {
        let Some(spec) = self
            .cron
            .strip_prefix("@every ")
            .or_else(|| self.cron.strip_prefix("@dynamic "))
        else {
            return Ok(None);
        };
        let seconds = spec
            .strip_suffix('s')
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|s| (30..=604800).contains(s))
            .ok_or_else(|| invalid("Choose a loop interval of 30 seconds to 7 days"))?;
        Ok(Some(seconds * 1000))
    }

    pub fn following(&self, previous_due: i64) -> io::Result<Option<i64>> {
        if !self.recurring {
            return Ok(None);
        }
        self.next(&Cursor {
            through_ms: Some(previous_due),
            ..Cursor::default()
        })
    }

    fn next(&self, cursor: &Cursor) -> io::Result<Option<i64>> {
        if !self.recurring && cursor.last_delivered_at_ms.is_some() {
            return Ok(None);
        }
        let (cron, zone) = self.clock()?;
        let mut start = cursor
            .through_ms
            .unwrap_or(self.created_at_ms)
            .max(self.created_at_ms);
        if self.recurring
            && let Some(resumed) = self.resumed_at_ms
        {
            start = start.max(resumed);
        }
        if self.expires_at_ms.is_some_and(|end| start >= end) {
            return Ok(None);
        }
        // Croner operates at second resolution. Always move beyond the last acknowledged time.
        if let Some(interval) = self.interval()? {
            let due = start
                .checked_add(interval)
                .ok_or_else(|| invalid("Due time overflow"))?;
            return Ok(Some(due).filter(|d| self.expires_at_ms.is_none_or(|end| *d < end)));
        }
        let next = cron
            .ok_or_else(|| invalid("Invalid cron expression"))?
            .find_next_occurrence(&time(start)?.with_timezone(&zone), false)
            .map_err(invalid)?;
        let mut seconds = (self.id.as_u128() % 58 + 1) as i64;
        if seconds >= 30 {
            seconds += 1;
        }
        let due = next
            .timestamp_millis()
            .checked_add(seconds * 1000)
            .ok_or_else(|| invalid("Due time overflow"))?;
        Ok(Some(due).filter(|due| self.expires_at_ms.is_none_or(|end| *due < end)))
    }
}

#[derive(Clone, Debug)]
pub struct Scheduler {
    directory: PathBuf,
}

fn schedule_block(text: &str) -> io::Result<std::ops::Range<usize>> {
    let mut offset = 0;
    let mut start = None;
    for line in text.split_inclusive('\n') {
        if let Some(start) = start
            && line.trim() == "```"
        {
            return Ok(start..offset);
        }
        offset += line.len();
        if start.is_none() && line.trim() == "```json" {
            start = Some(offset);
        }
    }
    Err(invalid("Expected a fenced JSON schedule block"))
}

impl Scheduler {
    /// Use a private directory unique to one session.
    pub fn open(directory: impl AsRef<Path>) -> io::Result<Self> {
        fs::create_dir_all(directory.as_ref())?;
        let store = Self {
            directory: directory.as_ref().to_owned(),
        };
        let _lock = store.lock()?;
        if !store.directory.join(REGISTRY).try_exists()? {
            store.write_jobs(&[])?;
        }
        store.jobs()?;
        store.cursors()?;
        Ok(store)
    }
    fn lock(&self) -> io::Result<File> {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.directory.join(".session-crons.lock"))?;
        lock.lock()?;
        Ok(lock)
    }
    fn write(&self, file: &str, bytes: &[u8]) -> io::Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(&self.directory)?;
        temp.write_all(bytes)?;
        temp.as_file().sync_all()?;
        temp.persist(self.directory.join(file))?;
        File::open(&self.directory)?.sync_all()
    }
    fn write_jobs(&self, jobs: &[Schedule]) -> io::Result<()> {
        let path = self.directory.join(REGISTRY);
        let mut text=match fs::read_to_string(path) {
            Ok(text)=>text,
            Err(e) if e.kind()==io::ErrorKind::NotFound=>"# Session schedules\n\nEdit the JSON below to update this session’s jobs. Times are Unix milliseconds. Keep existing job IDs.\n\n```json\n```\n".to_owned(),
            Err(e)=>return Err(e),
        };
        let block = schedule_block(&text)?;
        text.replace_range(block, &format!("{}\n", serde_json::to_string_pretty(jobs)?));
        self.write(REGISTRY, text.as_bytes())
    }
    fn jobs(&self) -> io::Result<Vec<Schedule>> {
        let text = fs::read_to_string(self.directory.join(REGISTRY))?;
        let jobs: Vec<Schedule> = serde_json::from_str(&text[schedule_block(&text)?])?;
        let mut ids = BTreeSet::new();
        for job in &jobs {
            if !ids.insert(job.id) {
                return Err(invalid("Duplicate schedule ID"));
            }
            job.clock()?;
            time(job.created_at_ms)?;
        }
        Ok(jobs)
    }
    fn cursors(&self) -> io::Result<BTreeMap<Uuid, Cursor>> {
        match fs::read(self.directory.join(CURSORS)) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e),
        }
    }
    fn save(&self, cursors: &BTreeMap<Uuid, Cursor>) -> io::Result<()> {
        self.write(CURSORS, &serde_json::to_vec(cursors)?)
    }
    pub fn create(&self, input: NewSchedule, now_ms: i64) -> io::Result<Schedule> {
        let _lock = self.lock()?;
        let mut jobs = self.jobs()?;
        let expiry = if input.recurring {
            let days = input.expires_after_days.unwrap_or(7);
            Some(
                now_ms
                    .checked_add(i64::from(days) * DAY_MS)
                    .ok_or_else(|| invalid("Expiry overflow"))?,
            )
        } else {
            None
        };
        let job = Schedule {
            id: Uuid::new_v4(),
            cron: input.cron,
            prompt: input.prompt,
            timezone: match input.timezone {
                Some(zone) => zone,
                None => iana_time_zone::get_timezone().map_err(invalid)?,
            },
            recurring: input.recurring,
            paused: false,
            resumed_at_ms: None,
            pacing_reason: None,
            created_at_ms: now_ms,
            expires_at_ms: expiry,
        };
        if job.next(&Cursor::default())?.is_none() {
            return Err(invalid("No firing time before expiration"));
        }
        jobs.push(job.clone());
        self.write_jobs(&jobs)?;
        Ok(job)
    }
    pub fn pace(&self, id: Uuid, seconds: u64, reason: String, now: i64) -> io::Result<Schedule> {
        let _guard = self.lock()?;
        let mut all = self.jobs()?;
        let job = all
            .iter_mut()
            .find(|j| {
                j.id == id
                    && j.cron.starts_with("@dynamic ")
                    && !j.paused
                    && j.expires_at_ms.is_some_and(|end| end > now)
            })
            .ok_or_else(|| invalid("The authorized dynamic loop is no longer active"))?;
        if reason.trim().is_empty() || reason.len() > 500 {
            return Err(invalid("Provide a short reason for the next wake"));
        }
        job.cron = format!("@dynamic {seconds}s");
        job.interval()?;
        job.resumed_at_ms = Some(now);
        job.pacing_reason = Some(reason);
        let result = job.clone();
        self.write_jobs(&all)?;
        Ok(result)
    }
    pub fn list(&self) -> io::Result<Vec<Schedule>> {
        let _lock = self.lock()?;
        self.jobs()
    }
    pub fn status(&self, now_ms: i64) -> io::Result<Vec<ScheduleStatus>> {
        let _lock = self.lock()?;
        let mut cursors = self.cursors()?;
        self.jobs()?
            .into_iter()
            .map(|schedule| {
                let c = cursors.remove(&schedule.id).unwrap_or_default();
                let expired = schedule.expires_at_ms.is_some_and(|end| now_ms >= end);
                let due_at_ms = if expired || schedule.paused {
                    None
                } else if let Some(lease) = &c.lease {
                    Some(lease.delivery.scheduled_at_ms)
                } else {
                    schedule.next(&c)?
                };
                Ok(ScheduleStatus {
                    schedule,
                    due_at_ms,
                    last_delivered_at_ms: c.last_delivered_at_ms,
                    lease_until_ms: c.lease.map(|l| l.until_ms),
                })
            })
            .collect()
    }
    /// Inspect durable cursor IDs that no longer appear in the editable registry.
    pub fn orphan_cursors(&self) -> io::Result<Vec<Uuid>> {
        let _guard = self.lock()?;
        let jobs = self.jobs()?;
        Ok(self
            .cursors()?
            .into_keys()
            .filter(|id| !jobs.iter().any(|job| job.id == *id))
            .collect())
    }
    /// Pause future claims. A previously issued lease remains valid until acknowledged,
    /// retried or replaced after expiry. Recurring jobs skip unclaimed slots during a pause.
    pub fn set_paused(&self, id: Uuid, paused: bool, now_ms: i64) -> io::Result<bool> {
        time(now_ms)?;
        let _lock = self.lock()?;
        let mut jobs = self.jobs()?;
        let Some(job) = jobs.iter_mut().find(|job| job.id == id) else {
            return Ok(false);
        };
        if job.paused != paused {
            job.paused = paused;
            if !paused {
                job.resumed_at_ms = Some(now_ms);
            }
            self.write_jobs(&jobs)?;
        }
        Ok(true)
    }
    pub fn delete(&self, id: Uuid) -> io::Result<bool> {
        let _lock = self.lock()?;
        let mut jobs = self.jobs()?;
        let before = jobs.len();
        jobs.retain(|job| job.id != id);
        if jobs.len() == before {
            return Ok(false);
        }
        self.write_jobs(&jobs)?;
        Ok(true)
    }
    /// Reconcile directly from the registry. Claim at most one delivery for the session.
    pub fn claim_due(
        &self,
        now_ms: i64,
        idle: bool,
        lease_ms: i64,
    ) -> io::Result<Option<Delivery>> {
        if !idle {
            return Ok(None);
        }
        if lease_ms <= 0 {
            return Err(invalid("Expected a positive lease duration"));
        }
        let until_ms = now_ms
            .checked_add(lease_ms)
            .ok_or_else(|| invalid("Lease overflow"))?;
        let _lock = self.lock()?;
        let jobs = self.jobs()?;
        let mut cursors = self.cursors()?;
        let mut selected: Option<(i64, Schedule)> = None;
        for job in jobs {
            if job.expires_at_ms.is_some_and(|end| end <= now_ms) {
                continue;
            }
            let cursor = cursors.entry(job.id).or_default();
            if cursor
                .lease
                .as_ref()
                .is_some_and(|lease| lease.until_ms > now_ms)
            {
                return Ok(None);
            }
            if job.paused {
                continue;
            }
            let due = if let Some(lease) = &cursor.lease {
                Some(lease.delivery.scheduled_at_ms)
            } else {
                job.next(cursor)?
            };
            if let Some(due) = due.filter(|due| *due <= now_ms)
                && selected.as_ref().is_none_or(|(other, _)| due < *other)
            {
                selected = Some((due, job));
            }
        }
        let Some((due, job)) = selected else {
            return Ok(None);
        };
        let cursor = cursors.entry(job.id).or_default();
        let mut delivery = cursor
            .lease
            .take()
            .map(|l| l.delivery)
            .unwrap_or_else(|| Delivery {
                job_id: job.id,
                scheduled_at_ms: due,
                prompt: job.prompt,
                key: format!("{}:{due}", job.id),
                lease_id: Uuid::nil(),
            });
        delivery.lease_id = Uuid::new_v4();
        cursor.lease = Some(Lease {
            delivery: delivery.clone(),
            until_ms,
        });
        self.save(&cursors)?;
        Ok(Some(delivery))
    }
    pub fn ack(&self, delivery: &Delivery, now_ms: i64) -> io::Result<bool> {
        self.settle(delivery, Some(now_ms))
    }
    pub fn retry(&self, delivery: &Delivery) -> io::Result<bool> {
        self.settle(delivery, None)
    }
    fn settle(&self, delivery: &Delivery, done: Option<i64>) -> io::Result<bool> {
        let _lock = self.lock()?;
        let mut cursors = self.cursors()?;
        let Some(c) = cursors.get_mut(&delivery.job_id) else {
            return Ok(false);
        };
        let Some(lease) = c.lease.as_mut() else {
            return Ok(false);
        };
        if lease.delivery.lease_id != delivery.lease_id {
            return Ok(false);
        }
        if let Some(now) = done {
            c.through_ms = Some(now.max(lease.delivery.scheduled_at_ms));
            c.last_delivered_at_ms = Some(now);
            c.lease = None;
        } else {
            lease.until_ms = i64::MIN;
            lease.delivery.lease_id = Uuid::new_v4();
        }
        self.save(&cursors)?;
        Ok(true)
    }
}

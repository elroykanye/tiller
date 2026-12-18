//! Bounded, transient Pi text. Completed messages remain in Pi and the team ledger.
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

struct Stream {
    project: String,
    team: String,
    session: String,
    id: String,
    sequence: u64,
    text: String,
    updated: Instant,
    at: u64,
}

#[derive(Default)]
struct State {
    active: HashMap<String, Stream>,
    closed: HashMap<(String, String), Instant>,
}

#[derive(Default)]
pub(super) struct TeamStreams(Mutex<State>);

impl TeamStreams {
    pub(super) fn publish(
        &self,
        project: &str,
        team: &str,
        session: &str,
        stream: &str,
        sequence: u64,
        text: &str,
    ) -> Result<(), String> {
        if text.len() > 8000 || text.contains('\0') {
            return Err("Invalid streaming text".into());
        }
        let mut state = self.0.lock().map_err(|_| "Streaming state unavailable")?;
        let now = Instant::now();
        state
            .active
            .retain(|_, value| now.duration_since(value.updated) < Duration::from_secs(30));
        state
            .closed
            .retain(|_, closed| now.duration_since(*closed) < Duration::from_secs(60));
        let key = (session.to_owned(), stream.to_owned());
        if state.closed.contains_key(&key) {
            return Ok(());
        }
        if let Some(previous) = state.active.get(session) {
            if previous.id == stream && sequence <= previous.sequence {
                return Ok(());
            }
            if previous.id != stream {
                let old = (session.to_owned(), previous.id.clone());
                state.closed.insert(old, now);
            }
        } else if state.active.len() >= 128 {
            return Err("Too many live team replies".into());
        }
        let lowercase: Vec<_> = tiller_channel::readings(text)
            .map(|text| text.to_lowercase())
            .collect();
        let sensitive = tiller_channel::private(text)
            || [
                "api_key",
                "api-key",
                "access_token",
                "refresh_token",
                "client_secret",
                "password=",
                "bearer ",
                "sk-",
                "ghp_",
                "github_pat_",
                "xoxb-",
                "-----begin ",
            ]
            .iter()
            .any(|pattern| lowercase.iter().any(|text| text.contains(pattern)));
        let text = if sensitive {
            "Live reply hidden until Pi finishes because it may contain protected content."
        } else {
            text
        };
        state.active.insert(
            session.into(),
            Stream {
                project: project.into(),
                team: team.into(),
                session: session.into(),
                id: stream.into(),
                sequence,
                text: text.into(),
                updated: now,
                at: super::evidence_now(),
            },
        );
        Ok(())
    }

    pub(super) fn finish(&self, session: &str, stream: &str) {
        if let Ok(mut state) = self.0.lock() {
            let now = Instant::now();
            state
                .closed
                .retain(|_, closed| now.duration_since(*closed) < Duration::from_secs(60));
            if state.closed.len() >= 256
                && let Some(oldest) = state
                    .closed
                    .iter()
                    .min_by_key(|(_, at)| *at)
                    .map(|(key, _)| key.clone())
            {
                state.closed.remove(&oldest);
            }
            state.closed.insert((session.into(), stream.into()), now);
            if state
                .active
                .get(session)
                .is_some_and(|value| value.id == stream)
            {
                state.active.remove(session);
            }
        }
    }

    pub(super) fn channel(&self, project: &str, team: &str) -> Vec<Value> {
        let Ok(mut state) = self.0.lock() else {
            return Vec::new();
        };
        let now = Instant::now();
        state
            .active
            .retain(|_, value| now.duration_since(value.updated) < Duration::from_secs(30));
        let mut rows: Vec<_> = state.active.values().filter(|row| row.project == project && row.team == team)
            .map(|row| json!({"id":format!("live:{}",row.id),"from":row.session,"to":"team","sessionId":row.session,
                "entryId":null,"text":row.text,"at":chrono::DateTime::from_timestamp_millis(row.at as i64).map(|time|time.to_rfc3339()),
                "kind":"assistant","streaming":true,"sequence":row.sequence,"taskId":null})).collect();
        rows.sort_by_key(|row| row["at"].as_str().unwrap_or("").to_owned());
        rows
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_text_updates_in_order_and_cannot_reappear_after_completion() {
        let streams = TeamStreams::default();
        let publish = |sequence, text| {
            streams
                .publish("project", "team", "session", "turn", sequence, text)
                .unwrap()
        };
        publish(1, "Hello");
        assert_eq!(streams.channel("project", "team")[0]["text"], "Hello");
        assert!(streams.channel("other", "team").is_empty());
        publish(2, "Hello world");
        publish(1, "Old text");
        assert_eq!(streams.channel("project", "team")[0]["text"], "Hello world");
        publish(3, "api_key=0123");
        assert!(
            !streams.channel("project", "team")[0]["text"]
                .as_str()
                .unwrap()
                .contains("0123")
        );
        publish(4, "ghp%5F0123");
        assert!(
            !streams.channel("project", "team")[0]["text"]
                .as_str()
                .unwrap()
                .contains("0123")
        );
        streams.finish("session", "turn");
        publish(5, "Late text");
        assert!(streams.channel("project", "team").is_empty());
    }
}

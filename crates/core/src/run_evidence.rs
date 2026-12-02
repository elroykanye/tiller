use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunPhase {
    Queued,
    Preparing,
    Model,
    Output,
    Verification,
    Review,
    PreparingDelivery,
    Delivery,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunFailure {
    Checkout,
    Model,
    Output,
    Checks,
    VerificationSetup,
    VerificationTimeout,
    Review,
    Delivery,
    Worker,
    Interrupted,
}

impl RunPhase {
    pub fn failure(self) -> RunFailure {
        match self {
            Self::Queued => RunFailure::Worker,
            Self::Preparing => RunFailure::Checkout,
            Self::Model => RunFailure::Model,
            Self::Output => RunFailure::Output,
            Self::Verification => RunFailure::Checks,
            Self::Review => RunFailure::Review,
            Self::PreparingDelivery | Self::Delivery => RunFailure::Delivery,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunEnd {
    Completed,
    Failed,
    Paused,
    Cancelled,
    Interrupted,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RunSpan {
    pub phase: RunPhase,
    pub started_at_ms: u64,
    pub ended_at_ms: Option<u64>,
    pub end: Option<RunEnd>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<RunFailure>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct RunEvidence {
    pub spans: Vec<RunSpan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<RunFailure>,
}

impl RunEvidence {
    pub fn is_empty(&self) -> bool {
        self.spans.is_empty() && self.failure.is_none()
    }

    pub fn phase(&self) -> Option<RunPhase> {
        self.spans
            .last()
            .filter(|span| span.end.is_none())
            .map(|span| span.phase)
    }

    pub fn begin(&mut self, phase: RunPhase, now: u64) {
        self.finish(RunEnd::Completed, now);
        let start = self
            .spans
            .last()
            .map(|span| span.ended_at_ms.unwrap_or(span.started_at_ms))
            .unwrap_or(0)
            .max(now);
        self.failure = None;
        self.spans.push(RunSpan {
            phase,
            started_at_ms: start,
            ended_at_ms: None,
            end: None,
            failure: None,
        });
    }

    pub fn finish(&mut self, end: RunEnd, now: u64) {
        if let Some(span) = self.spans.last_mut().filter(|span| span.end.is_none()) {
            span.ended_at_ms = Some(now.max(span.started_at_ms));
            span.end = Some(end);
        }
    }

    pub fn fail(&mut self, failure: RunFailure, now: u64) {
        self.failure = Some(failure);
        if let Some(span) = self.spans.last_mut().filter(|span| span.end.is_none()) {
            span.failure = Some(failure);
        }
        self.finish(RunEnd::Failed, now);
    }

    pub fn interrupt(&mut self) {
        self.failure = Some(RunFailure::Interrupted);
        if let Some(span) = self.spans.last_mut().filter(|span| span.end.is_none()) {
            span.end = Some(RunEnd::Interrupted);
            span.failure = Some(RunFailure::Interrupted);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_an_interrupted_span_does_not_invent_an_end_time() {
        let mut evidence = RunEvidence::default();
        evidence.begin(RunPhase::Model, 10);
        evidence.interrupt();
        assert_eq!(evidence.phase(), None);
        assert_eq!(evidence.spans[0].end, Some(RunEnd::Interrupted));
        assert_eq!(evidence.spans[0].ended_at_ms, None);
        evidence.begin(RunPhase::Queued, 50);
        assert_eq!(evidence.spans[0].ended_at_ms, None);
    }

    #[test]
    fn preserves_timing_and_failure_across_attempts() {
        let mut evidence = RunEvidence::default();
        evidence.begin(RunPhase::Queued, 10);
        evidence.begin(RunPhase::Preparing, 20);
        evidence.fail(RunFailure::Checkout, 19);
        evidence.begin(RunPhase::Queued, 50);
        assert_eq!(evidence.spans[0].ended_at_ms, Some(20));
        assert_eq!(evidence.spans[1].ended_at_ms, Some(20));
        assert_eq!(evidence.spans[1].failure, Some(RunFailure::Checkout));
        assert_eq!(evidence.spans[2].ended_at_ms, None);
        assert_eq!(evidence.failure, None);
    }
}

//! Durable team coordination. Pi retains its own sessions and transcripts.
mod policy;
pub use policy::{Action, Authority, Rules};
mod model;
pub use model::*;
mod commands;
mod store;
pub use store::{Error, Request, Store};
mod runtime;
mod templates;
pub use runtime::{EditCounts, Outcome, PlanTask, RuntimeEvent};

pub use runtime::{
    budget_exhausted, lane_provider, mail_slot_available, next_task, occupied_slots,
    provider_budget_exhausted, ready_for_dispatch,
};

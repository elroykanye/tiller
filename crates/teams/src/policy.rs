use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Ord, PartialOrd, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Routine,
    Next,
    Move,
    Cmd,
    Pr,
    Merge,
    Live,
    Msg,
    Product,
    Ticket,
    Secret,
}
#[derive(Debug, Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Authority {
    Manager,
    Ask,
    Never,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(
    try_from = "BTreeMap<Action, Authority>",
    into = "BTreeMap<Action, Authority>"
)]
pub struct Rules(BTreeMap<Action, Authority>);

impl Default for Rules {
    fn default() -> Self {
        use Action::*;
        use Authority::*;
        Self(
            [
                (Routine, Manager),
                (Next, Manager),
                (Move, Manager),
                (Cmd, Manager),
                (Pr, Manager),
                (Merge, Ask),
                (Live, Ask),
                (Msg, Ask),
                (Product, Ask),
                (Ticket, Ask),
                (Secret, Never),
            ]
            .into(),
        )
    }
}
impl Rules {
    pub fn new(input: BTreeMap<Action, Authority>) -> Result<Self, String> {
        let mut rules = Self::default();
        for (action, value) in input {
            if action == Action::Secret && value != Authority::Never {
                return Err("Credential access must be denied".to_owned());
            }
            if matches!(action, Action::Live | Action::Msg) && value == Authority::Manager {
                return Err(
                    "Live writes and messages to people require an operator decision".to_owned(),
                );
            }
            rules.0.insert(action, value);
        }
        Ok(rules)
    }
    pub fn authority(&self, action: Action) -> Authority {
        self.0[&action]
    }
}
impl TryFrom<BTreeMap<Action, Authority>> for Rules {
    type Error = String;
    fn try_from(v: BTreeMap<Action, Authority>) -> Result<Self, String> {
        Self::new(v)
    }
}
impl From<Rules> for BTreeMap<Action, Authority> {
    fn from(v: Rules) -> Self {
        v.0
    }
}

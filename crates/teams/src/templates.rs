use crate::Rules;
use serde_json::{Value, json};

/// A starter's lanes: name, scope and model.
type Lanes<'a> = Vec<(&'a str, &'a str, &'a Value)>;

/// Configuration starters, marked `builtin` so the UI can tell them from templates a user saved. Presets never create
/// sessions or dispatch work.
pub(crate) fn builtins() -> Vec<Value> {
    // The host resolves these blanks from Pi's current catalog before display.
    let gpt = json!({"provider":"openai-codex","id":""});
    let claude = json!({"provider":"claude-code-cli","id":""});
    let opposite = json!({"strategy":"opposite_vendor"});
    let sets: Vec<(&str, &str, Lanes)> = vec![
        (
            "two",
            "Manager and two lanes",
            vec![("Lane A", "", &gpt), ("Lane B", "", &claude)],
        ),
        (
            "review",
            "Builder and reviewer",
            vec![
                ("Build", "Implementation", &gpt),
                ("Review", "Independent review", &opposite),
            ],
        ),
        ("empty", "Start empty", vec![]),
    ];
    sets.into_iter().map(|(id,name,configs)|{
 let lanes:Vec<_>=configs.into_iter().map(|(name,scope,model)|json!({"name":name,"scope":scope,"model":model,"environment":"worktree","mode":"ask_edits","deadline":null,"showStatus":true})).collect();
 json!({"id":id,"name":name,"builtin":true,"spec":{"name":name,"managerModel":gpt,"source":{"kind":"conversation"},"jobs":["idle","handover"],"rules":Rules::default(),"limits":{"managerCheckSeconds":300,"exhaustion":"pause","smallerModels":{},"timezone":"UTC"},"lanes":lanes}})
 }).collect()
}

#[cfg(test)]
mod tests {
    use super::builtins;

    #[test]
    fn starters_never_invent_slots_or_token_budgets() {
        for template in builtins() {
            assert!(template["spec"]["limits"].get("slots").is_none());
            assert!(template["spec"]["limits"].get("dailyTokens").is_none());
            for lane in template["spec"]["lanes"].as_array().unwrap() {
                assert!(lane.get("dailyTokens").is_none());
            }
            let spec: crate::TeamSpec = serde_json::from_value(template["spec"].clone()).unwrap();
            assert_eq!(spec.limits.daily_tokens, 0);
            assert_eq!(spec.limits.daily_gpt_tokens, 0);
            assert!(spec.lanes.iter().all(|lane| lane.daily_tokens == 0));
        }
    }

    #[test]
    fn starters_do_not_invent_model_ids() {
        for template in builtins() {
            assert_eq!(template["spec"]["managerModel"]["id"], "");
            for lane in template["spec"]["lanes"].as_array().unwrap() {
                if lane["model"]["provider"].is_string() {
                    assert_eq!(lane["model"]["id"], "");
                }
            }
        }
    }

    // Audit 4a4824d #1: "A fresh profile has neutral starters. Distinguish built-in and user-saved templates."
    #[test]
    fn built_in_starters_are_neutral_and_marked_built_in() {
        for t in builtins() {
            let text = t.to_string().to_lowercase();
            assert!(
                !text.contains("elivo") && !text.contains("\"ivo\""),
                "not neutral: {}",
                t["name"]
            );
            assert_eq!(t["builtin"], true, "{} is not marked built-in", t["name"]);
        }
    }
}

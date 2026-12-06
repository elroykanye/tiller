use crate::Rules;
use serde_json::{Value, json};

/// Configuration starters. Presets never create sessions or dispatch work.
pub(crate) fn builtins() -> Vec<Value> {
    let gpt = json!({"provider":"openai-codex","id":"gpt-5-codex"});
    let claude = json!({"provider":"claude-code-cli","id":"sonnet"});
    let opposite = json!({"strategy":"opposite_vendor"});
    let sets: Vec<(&str, &str, Vec<(&str, &str, &Value)>)> = vec![
        (
            "elivo",
            "My Elivo lanes",
            vec![
                (
                    "Platform",
                    "infra-gitops, release manifests and pipelines",
                    &gpt,
                ),
                ("Data", "Consumers, workers and storage", &claude),
                ("Frontend", "Admin frontend", &claude),
                ("Ivo", "Agent service", &gpt),
                ("Test", "k6 and Cypress", &claude),
            ],
        ),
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
 let lanes:Vec<_>=configs.into_iter().map(|(name,scope,model)|json!({"name":name,"scope":scope,"model":model,"environment":"worktree","mode":"ask_edits","dailyTokens":400000,"deadline":null,"showStatus":true})).collect();
 json!({"id":id,"name":name,"spec":{"name":name,"managerModel":gpt,"source":{"kind":"picked","taskIds":[]},"jobs":["idle","handover"],"rules":Rules::default(),"limits":{"slots":3,"dailyTokens":2000000,"exhaustion":"pause","smallerModels":{},"timezone":"UTC"},"lanes":lanes}})
 }).collect()
}

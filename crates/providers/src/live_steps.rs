//! Local, per-turn Pi work details. Never put these in the activity ledger or sync.
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub struct TurnSteps {
    rows: Vec<Value>,
    thinking: Option<usize>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64
}

fn output_text(result: &Value) -> String {
    let content = &result["content"];
    if let Some(text) = content.as_str() {
        return text.to_owned();
    }
    content
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn output_tail(text: &str) -> (&str, bool) {
    let mut starts: Vec<usize> = text
        .match_indices('\n')
        .map(|(i, _)| i + 1)
        .filter(|i| *i < text.len())
        .collect();
    starts.insert(0, 0);
    let lines_start = starts.len().saturating_sub(40);
    let mut start = starts[lines_start].max(text.len().saturating_sub(8192));
    while !text.is_char_boundary(start) {
        start += 1;
    }
    (&text[start..], start != 0)
}

impl TurnSteps {
    fn end_thinking(&mut self, at: &Value) {
        if let Some(index) = self.thinking.take() {
            self.rows[index]["status"] = json!("ok");
            self.rows[index]["endedAt"] = at.clone();
        }
    }
    pub fn record(&mut self, event: &Value) {
        let at = event
            .get("timestamp")
            .filter(|v| v.is_null() || v.is_string() || v.is_number())
            .cloned()
            .unwrap_or_else(|| json!(now()));
        let kind = event["type"].as_str().unwrap_or("");
        let update = &event["assistantMessageEvent"];
        match (kind, update["type"].as_str()) {
            ("message_update", Some("thinking_delta")) => {
                let Some(delta) = update["delta"].as_str() else {
                    return;
                };
                let index = match self.thinking {
                    Some(index) => index,
                    None => {
                        let index = self.rows.len();
                        self.rows.push(json!({"id":format!("thinking-{index}"),"kind":"thinking","text":"","tool":null,"summary":null,"status":"running","output":null,"truncated":false,"startedAt":at,"endedAt":null}));
                        self.thinking = Some(index);
                        index
                    }
                };
                let mut text = self.rows[index]["text"].as_str().unwrap_or("").to_owned();
                text.push_str(delta);
                self.rows[index]["text"] = json!(text);
            }
            ("message_update", Some("thinking_end" | "text_start" | "text_delta"))
            | ("message_end", _) => self.end_thinking(&at),
            ("tool_execution_start", _) => {
                self.end_thinking(&at);
                let Some(id) = event["toolCallId"].as_str() else {
                    return;
                };
                let tool = event["toolName"].as_str().unwrap_or("tool");
                let args = &event["args"];
                let summary = if tool == "bash" {
                    args["command"].as_str()
                } else {
                    args["path"].as_str()
                };
                self.rows.push(json!({"id":id,"kind":"tool","text":null,"tool":tool,"summary":summary,"arguments":args,"status":"running","output":null,"truncated":false,"startedAt":at,"endedAt":null}));
            }
            ("tool_execution_update" | "tool_execution_end", _) => {
                let Some(id) = event["toolCallId"].as_str() else {
                    return;
                };
                let Some(row) = self
                    .rows
                    .iter_mut()
                    .rev()
                    .find(|row| row["kind"] == "tool" && row["id"] == id)
                else {
                    return;
                };
                let result = if kind == "tool_execution_end" {
                    &event["result"]
                } else {
                    &event["partialResult"]
                };
                if !result.is_null() {
                    let output = output_text(result);
                    let (tail, truncated) = output_tail(&output);
                    row["output"] = json!(tail);
                    row["truncated"] = json!(truncated || event["tillerTruncated"] == true);
                }
                if kind == "tool_execution_end" {
                    row["status"] = json!(if event["isError"] == true {
                        "error"
                    } else {
                        "ok"
                    });
                    row["endedAt"] = at;
                }
            }
            ("agent_end" | "agent_settled", _) => self.end_thinking(&at),
            _ => {}
        }
    }
    pub fn snapshot(&self) -> Vec<Value> {
        self.rows.clone()
    }
}

/// Rebuild turn work from Pi's own session entries. No copy is persisted by Tiller.
pub fn saved_turn_steps(entries: &[Value]) -> HashMap<String, Vec<Value>> {
    let mut result = HashMap::new();
    let mut steps = TurnSteps::default();
    for entry in entries {
        if entry["type"] != "message" {
            continue;
        }
        let message = &entry["message"];
        let timestamp = entry.get("timestamp").cloned().unwrap_or(Value::Null);
        match message["role"].as_str() {
            Some("user") => {},
            Some("assistant") => {
                let mut calls = false;
                for block in message["content"].as_array().into_iter().flatten() {
                    match block["type"].as_str() {
                        Some("thinking") => if let Some(text) = block["thinking"].as_str() {
                            steps.record(&json!({"type":"message_update","timestamp":timestamp,"assistantMessageEvent":{"type":"thinking_delta","delta":text}}));
                            steps.record(&json!({"type":"message_update","timestamp":timestamp,"assistantMessageEvent":{"type":"thinking_end"}}));
                        },
                        Some("toolCall") => {
                            calls = true;
                            steps.record(&json!({"type":"tool_execution_start","timestamp":timestamp,"toolCallId":block["id"],"toolName":block["name"],"args":block["arguments"]}));
                        }
                        _ => {}
                    }
                }
                if !calls && let Some(id) = entry["id"].as_str() {
                    let rows = steps.snapshot();
                    if !rows.is_empty() { result.insert(id.to_owned(), rows); }
                    steps = TurnSteps::default();
                }
            }
            Some("toolResult") => steps.record(&json!({"type":"tool_execution_end","timestamp":timestamp,"toolCallId":message["toolCallId"],"isError":message["isError"],"result":message})),
            _ => {}
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn thinking_deltas_build_one_step() {
        let mut steps = TurnSteps::default();
        steps.record(&json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"First "}}));
        steps.record(&json!({"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"second"}}));
        let rows = steps.snapshot();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["kind"], "thinking");
        assert_eq!(rows[0]["text"], "First second");
    }

    #[test]
    fn tool_updates_and_completion_preserve_status_and_output() {
        let mut steps = TurnSteps::default();
        steps.record(&json!({"type":"tool_execution_start","toolCallId":"call","toolName":"bash","args":{"command":"pwd"}}));
        assert_eq!(steps.snapshot()[0]["status"], "running");
        assert_eq!(steps.snapshot()[0]["summary"], "pwd");
        steps.record(&json!({"type":"tool_execution_update","toolCallId":"call","partialResult":{"content":[{"type":"text","text":"partial"}]}}));
        assert_eq!(steps.snapshot()[0]["output"], "partial");
        steps.record(&json!({"type":"tool_execution_end","toolCallId":"call","isError":false,"result":{"content":[{"type":"text","text":"done"}]}}));
        assert_eq!(steps.snapshot()[0]["status"], "ok");
        assert_eq!(steps.snapshot()[0]["output"], "done");
        steps.record(&json!({"type":"tool_execution_start","toolCallId":"bad","toolName":"read","args":{"path":"src/a"}}));
        steps.record(&json!({"type":"tool_execution_end","toolCallId":"bad","isError":true,"result":{"content":[{"type":"text","text":"denied"}]}}));
        assert_eq!(steps.snapshot()[1]["status"], "error");
        assert_eq!(steps.snapshot()[1]["summary"], "src/a");
        assert_eq!(steps.snapshot()[1]["output"], "denied");
    }

    #[test]
    fn output_tail_obeys_line_and_byte_limits() {
        let mut steps = TurnSteps::default();
        steps.record(&json!({"type":"tool_execution_start","toolCallId":"long","toolName":"bash","args":{"command":"test"}}));
        let text = (0..50)
            .map(|n| format!("line-{n}"))
            .collect::<Vec<_>>()
            .join("\n");
        steps.record(&json!({"type":"tool_execution_end","toolCallId":"long","isError":false,"result":{"content":[{"type":"text","text":text}]}}));
        let step = &steps.snapshot()[0];
        assert_eq!(step["truncated"], true);
        assert_eq!(step["output"].as_str().unwrap().lines().count(), 40);
        assert!(step["output"].as_str().unwrap().starts_with("line-10"));
        let mut steps = TurnSteps::default();
        steps.record(
            &json!({"type":"tool_execution_start","toolCallId":"wide","toolName":"bash","args":{}}),
        );
        steps.record(&json!({"type":"tool_execution_end","toolCallId":"wide","isError":false,"result":{"content":[{"type":"text","text":"é".repeat(5000)}]}}));
        let step = &steps.snapshot()[0];
        assert_eq!(step["truncated"], true);
        assert!(step["output"].as_str().unwrap().len() <= 8192);
    }
    #[test]
    fn saved_steps_survive_steering_before_the_final_reply() {
        let entries = vec![
            json!({"type":"message","id":"u","message":{"role":"user","content":"start"}}),
            json!({"type":"message","id":"a","message":{"role":"assistant","content":[{"type":"toolCall","id":"c","name":"bash","arguments":{"command":"echo hi"}}]}}),
            json!({"type":"message","id":"r","message":{"role":"toolResult","toolCallId":"c","content":[{"type":"text","text":"hi"}]}}),
            json!({"type":"message","id":"steer","message":{"role":"user","content":"continue"}}),
            json!({"type":"message","id":"final","message":{"role":"assistant","content":[{"type":"text","text":"Done"}]}}),
        ];
        let saved = saved_turn_steps(&entries);
        assert_eq!(saved["final"][0]["output"], "hi");
        assert!(
            saved["final"][0]["startedAt"].is_null(),
            "missing Pi timestamps must remain unknown"
        );
        assert!(
            saved["final"][0]["endedAt"].is_null(),
            "missing Pi timestamps must remain unknown"
        );
    }

    #[test]
    fn saved_entries_reconstruct_thinking_tools_and_result() {
        let entries = vec![
            json!({"type":"message","id":"u","timestamp":"2026-12-08T00:00:00Z","message":{"role":"user","content":"go"}}),
            json!({"type":"message","id":"a","timestamp":"2026-12-08T00:00:01Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"checking"},{"type":"toolCall","id":"c","name":"read","arguments":{"path":"src/main.rs"}}]}}),
            json!({"type":"message","id":"r","timestamp":"2026-12-08T00:00:02Z","message":{"role":"toolResult","toolCallId":"c","toolName":"read","isError":false,"content":[{"type":"text","text":"contents"}]}}),
            json!({"type":"message","id":"final","timestamp":"2026-12-08T00:00:03Z","message":{"role":"assistant","content":[{"type":"text","text":"Done"}]}}),
        ];
        let saved = saved_turn_steps(&entries);
        let steps = &saved["final"];
        assert_eq!(steps.len(), 2);
        assert_eq!(steps[0]["text"], "checking");
        assert_eq!(steps[1]["summary"], "src/main.rs");
        assert_eq!(steps[1]["status"], "ok");
        assert_eq!(steps[1]["output"], "contents");
    }
}

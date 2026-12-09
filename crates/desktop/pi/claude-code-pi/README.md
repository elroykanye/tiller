# claude-code-pi (Tiller copy)

This is [claude-code-pi](https://github.com/luongnv89/pi-extensions/tree/main/extensions/claude-code-pi) 1.2.1 by the
pi-extensions contributors, MIT licensed, copied into Tiller so its turn loop can stream.

Upstream reads `claude -p`'s whole output after the process exits, so a Claude reply shows nothing until it is finished.
Tiller's change (`src/index.ts`, `streamClaudeCode` and `LiveReply`): every turn runs `claude -p` with
`--input-format stream-json --output-format stream-json --verbose --include-partial-messages`, and thinking and text reach
Pi as Claude writes them. Text from a `<pi_tool_call>` marker on is never shown; the tool calls are sent when the reply
ends, after the text. A reply that calls tools keeps its thinking and text, and a stopped reply keeps what was shown.

Everything else is upstream's code. Compare with the published `claude-code-pi@1.2.1` to see the change.

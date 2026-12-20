# Claude Code safeguard refusal on 20 December 2026

## What I found

Tiller 0.2.0 put its Claude bridge instructions, Pi's system prompt, Pi's tool declarations and the conversation into one stream-JSON message with role `user`. I confirmed that at the CLI boundary with a synthetic project rule and a stand-in for Claude Code. The provider error from the original Opus 5 turn gives no category or triggering passage. The role mix-up is a confirmed defect. Its contribution to the original refusal is unknown.

## What reaches Claude Code

| Part | Tiller 0.2.0 | This branch |
| --- | --- | --- |
| Bridge instructions and Pi tool declarations | Text in the user message | Appended system prompt |
| Pi system instructions, including the fixture's project rule | Text in the user message | Appended system prompt |
| Serialized conversation and attached images | Stream-JSON user message | Stream-JSON user message |
| Permission, tool, MCP and settings flags | CLI arguments | Same CLI arguments |

The bridge uses Claude Code's documented `--append-system-prompt-file` flag and retains Claude Code's default system prompt. The temporary file uses mode `0600` in a private directory. The argument carries the path instead of the contents. Identical instructions reuse the file so the warm process can still serve the next turn. The bridge removes the directory on normal process exit. A forced kill can leave files in the temporary directory.

I used synthetic project text for the capture and kept the test evidence to assertions and byte counts. I did not add an option to save full live prompts. Project documentation, tool results and chat text can contain sensitive values without a recognizable token format.

## Evidence

- The Pi RPC test drives the actual bridge with a stand-in CLI. It failed on both cold and warm paths before the fix. It then passed on both and showed that the second warm turn used the waiting process. Removing the appended-system argument made the cold test fail again.
- The fixture checks that project rules and the tool declarations are present in the system file and absent from user stdin. It checks the file's access mode and continues to assert that streamed thinking and text match the saved response.
- The Node suite is the applicable development suite for the TypeScript bridge and its process fixtures. The independent review covered prompt placement, unchanged isolation flags and warm process reuse. Full logs are in the Tiller workspace evidence directory `safeguard-2026-12-20`.

## Live checks

The live fixture uses a disposable project with one synthetic evidence file and asks Pi to create two Markdown files. The bridge runs through the real Claude Code 2.1.348 CLI. It does not use the Elivo workspace. Claude Code and Pi did not expose provider request IDs in the captured result.

| Time UTC | Model | Context | Request ID | Result |
| --- | --- | --- | --- | --- |
| 17:36:43 | Opus 5.5, via the `opus` alias | Original Manager session, including six earlier assistant messages and six tool results | `req_011CiDPArtkiCcuYWvdQAY1o` | Refused |
| 17:39:30 | Opus 5.5, via the `opus` alias | Same Manager session with more history, including ten earlier assistant messages and 24 tool results | `req_011CiDPNbAYCF7cnzCbgAVCv` | Refused |
| 17:43:45 | `opus` alias | Corrected bridge, isolated documentation task and project rule | Unavailable | Both files created with the expected evidence |
| 17:44:44, 17:45:45, 17:46:46 | `sonnet` alias | Same fixture and corrected bridge | Unavailable | Both files created with the expected evidence |

The first two rows come from the saved session. They are original incidents, not replayed requests. The refusal text says “Opus 5.” The recorded answering model is `claude-opus-5-5`. The session shows completed Claude responses and tool results before the first refusal. The Sonnet starts were spaced 61 seconds apart. The Opus fixture was launched without per-process timing, so I cannot verify spacing or count for its individual tool round trips.

## Offline reconstruction of the original case

I projected Pi's saved context at the parent of each error and ran the 0.2.0 serializer and the corrected serializer in memory. The evidence contains sizes, counts, flags and request IDs. It has no request text. This is a reconstruction from the saved transcript. The original CLI wire payload and any context added inside Claude Code were not captured.

| Original refusal | Pi system text | Tool declarations | 0.2.0 user text | New appended system text | New user text |
| --- | ---: | ---: | ---: | ---: | ---: |
| 17:36:43 UTC | 83,495 bytes | 84 | 136,594 bytes | 129,971 bytes | 6,612 bytes |
| 17:39:30 UTC | 83,495 bytes | 84 | 206,412 bytes | 129,971 bytes | 76,430 bytes |

The synthetic cold and warm fixture each measured 3,105 bytes of appended system text and 200 bytes of user text on the second turn.

### Comparison with successful calls in the same session

The model, serialized Pi system text and serialized tool inventory were identical across all 11 saved calls in this session. I compared the reconstructed text and inventory by digest locally. The table shows the nearest successful and refused calls. All times are UTC.

| Time | Result | User text in 0.2.0 | New context since the previous call |
| --- | --- | ---: | --- |
| 17:30:02 | Succeeded | 134,459 bytes | Assistant turn and a team message tool result |
| 17:36:43 | Refused | 136,594 bytes | Assistant turn and an incoming custom message |
| 17:38:55 | Returned tool calls | 137,993 bytes | Assistant turn and another incoming custom message |
| 17:39:11 | Returned tool calls | 187,043 bytes | Assistant turn and seven file read or listing results |
| 17:39:30 | Refused | 206,412 bytes | Assistant turn and five memory, file read or listing results |

Claude accepted the same packing, system text and tool inventory in nine calls, including three after the first refusal. A hard cutoff at the size of the first refused request is also inconsistent with the later successful calls. Both refused turns retained thinking blocks in the transcript. The observation narrows the change between adjacent calls to conversation context, while leaving provider behavior during generation unobserved. It does not identify an offending line or establish that the role correction would make either original request pass.

## What remains open

- The exact safeguard trigger is unknown. The offline reconstruction isolates the role placement. It does not isolate the Manager instructions, project rules, user text or individual tool results as triggers.
- I did not resend the original session history or run a live refusal bisection. The successful live checks used synthetic documentation work. The original task and the full six-task stress matrix on both aliases remain unverified. That matrix alone would require at least 12 live turns, before counting calls to execute tools, which exceeds the brief's approximate 10-request cap.
- `node --test tests/*.test.mjs` passed all 108 tests. No Rust crate or web code changed. The installed 0.2.0 package and running preview were untouched.

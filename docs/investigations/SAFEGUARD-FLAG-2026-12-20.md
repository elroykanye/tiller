# Claude Code safeguard refusal on 20 December 2026

## What I found

Tiller 0.2.0 put its Claude bridge instructions, Pi's system prompt, Pi's tool declarations and the conversation into one stream-JSON message with role `user`. It also rendered earlier assistant thinking blocks as plain `<thinking>` text in that user message. Claude Code reported the category `reasoning_extraction` in all three saved refusals. Three earlier thinking blocks were present before the first refusal, seven before the second and eleven before the third. The bridge's replay of those blocks is a concrete match for the category, although Anthropic did not identify a triggering passage.

In a controlled replay, Opus 5.5 accepted the first refused turn with corrected system-prompt packing and refused the same context with the 0.2.0 packing. Both replay variants still included earlier thinking blocks. The bridge now also omits those blocks from future user messages. This preserves the streamed and saved thinking in Tiller while avoiding resubmission as user text. The corrected combination was subsequently accepted on a replay of the first refused turn; that replay did not execute tool calls.

## What reaches Claude Code

| Part | Tiller 0.2.0 | This branch |
| --- | --- | --- |
| Bridge instructions and Pi tool declarations | Text in the user message | Appended system prompt |
| Pi system instructions, including the fixture's project rule | Text in the user message | Appended system prompt |
| Serialized conversation and attached images | Stream-JSON user message | Stream-JSON user message |
| Permission, tool, MCP and settings flags | CLI arguments | Same CLI arguments |

The bridge uses Claude Code's documented `--append-system-prompt-file` flag and retains Claude Code's default system prompt. The temporary file uses mode `0600` in a private directory. The argument carries the path instead of the contents. Identical instructions reuse the file so the warm process can still serve the next turn. The bridge removes the directory on normal process exit. A forced kill can leave files in the temporary directory.

Pi also delivers team messages as `custom` session messages. The old bridge labeled those as assistant replies in its transcript, including the message preceding the first refusal. The bridge now labels them as Pi session messages and retains their content and delivery header. This fixes their attribution. It has not been independently established as a cause of the safeguard refusal.

After this change, the offline reconstruction of the three refused turns retained and labeled all three, four and six session messages respectively. The corresponding requests still contained zero replayed thinking blocks and 17 allowed tool declarations.

I used synthetic project text for the capture and kept the test evidence to assertions and byte counts. I did not add an option to save full live prompts. Project documentation, tool results and chat text can contain sensitive values without a recognizable token format.

## Evidence

- The Pi RPC test drives the actual bridge with a stand-in CLI. It failed on both cold and warm paths before the fix. It then passed on both and showed that the second warm turn used the waiting process. Removing the appended-system argument made the cold test fail again.
- The fixture checks that project rules and the tool declarations are present in the system file and absent from user stdin. It checks the file's access mode and continues to assert that streamed thinking and text match the saved response.
- The Node suite is the applicable development suite for the TypeScript bridge and its process fixtures. The independent review covered prompt placement, unchanged isolation flags and warm process reuse. Full logs are in the Tiller workspace evidence directory `safeguard-2026-12-20`.
- `cargo test --locked -j 2 -p tiller-providers` passed all 33 Rust unit tests with the fixture Claude executable. The crate embeds the managed-session extension; this supplements the Node tests of the extension itself.
- `cargo fmt --all --check` and `npm run check --prefix web` passed on the fix branch.
- The full workspace run passed 57 enabled `workspace_delivery` cases and failed `terminal_owned_pi_streams_live_work_into_tiller` after its continuation timed out. Eighteen cases were ignored. A focused rerun and three further isolated repeats passed. The failed full run is retained in `workspace-final.log`, with `terminal-focused.log` and `terminal-repeat.log` recording the subsequent passes. The cause of the timeout is unconfirmed.

## Live checks

The live fixture uses a disposable project with one synthetic evidence file and asks Pi to create two Markdown files. The bridge runs through the real Claude Code 2.1.348 CLI. It does not use the Elivo workspace. Claude Code and Pi did not expose provider request IDs in the captured result.

| Time UTC | Model | Context | Request ID | Result |
| --- | --- | --- | --- | --- |
| 17:36:43 | Opus 5.5, via the `opus` alias | Original Manager session, including six earlier assistant messages and six tool results | `req_011CiDPArtkiCcuYWvdQAY1o` | Refused |
| 17:39:30 | Opus 5.5, via the `opus` alias | Same Manager session with more history, including ten earlier assistant messages and 24 tool results | `req_011CiDPNbAYCF7cnzCbgAVCv` | Refused |
| 17:43:45 | `opus` alias | Corrected bridge, isolated documentation task and project rule | Unavailable | Both files created with the expected evidence |
| 17:44:44, 17:45:45, 17:46:46 | `sonnet` alias | Same fixture and corrected bridge | Unavailable | Both files created with the expected evidence |
| 17:50:29 | Opus 5.5 | First refused turn reconstructed from its saved context, corrected packing | `req_011CiDQE4YCF8v2FwsAjhbXN` | Accepted, `end_turn`, exit 0 |
| 17:51:30 | Opus 5.5 | Same reconstructed turn, 0.2.0 packing | `req_011CiDQJmHW7PnGYW6mGP4YZ` | Refused, `refusal`, exit 1 |
| 17:56:12 | Opus 5.5 | Second refused turn reconstructed from its saved context, corrected packing | `req_011CiDQfYd5srinwWk4hXUUM` | Accepted, `end_turn`, exit 0 |
| 18:06:29 | Opus 5.5 | First refused turn with system-prompt packing, Manager tool projection, and prior thinking removed | `req_011CiDRStgqTN52wTxSD6URJ` | Accepted, `end_turn`, exit 0 |

The first two rows come from the saved session. They are original incidents, not replayed requests. The refusal text says “Opus 5.” The recorded answering model is `claude-opus-5-5`. The session shows completed Claude responses and tool results before the first refusal. The Sonnet starts were spaced 61 seconds apart. The Opus fixture was launched without per-process timing, so I cannot verify spacing or count for its individual tool round trips.

The two controlled calls used the same CLI build, model alias, tool-isolation flags and disposable working-directory conditions. The recorded conversation, Pi instructions and tool declaration text were preserved. The changed variable was where the bridge put its instructions and tool declarations. The replay tested one provider request per call. It did not execute returned tool calls, write to the Elivo workspace, or modify the installed app.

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

Claude accepted the same packing, system text and tool inventory in nine calls, including three after the first refusal. A hard cutoff at the size of the first refused request is inconsistent with the later successful calls. Both refused turns retained thinking blocks in the transcript. The adjacent-call comparison shows the new context at each refusal. The controlled replay tests the framing of the first refusal while keeping its context fixed.

### Manager tools that were offered and then denied

The original Manager request declared 84 tools. The saved session profile allows 17. The model was offered Bash, `read_memory` and file writes, even though the profile would deny them at dispatch. Reads and listings are allowed by the profile, and the path guard can still deny a particular location. These local refusals are separate from the upstream Claude refusal.

The managed-session extension now projects the profile onto Pi's model-facing tool declarations before each request. It uses the same predicate as dispatch and preserves the existing team-script exception. On the saved Manager context, the declarations drop from 84 to 17. The Manager keeps its coordination tools and the path and dispatch checks stay in force. Earlier conversation text and Pi's existing prompt prose can still mention tools that a session cannot call.

I reconstructed all three refused requests offline with both changes together and the saved Manager profile. The original bridge placed three, seven and eleven thinking tags respectively in its user messages. The final bridge placed zero in each reconstructed message, and each request offered 17 profile-allowed tools. This checks the request generated from the saved history; it does not check a new live Claude response or execute tools.

The profile regression failed with the hook absent, passed with the filter in place, and failed when I disabled the hook again. `node --test tests/*.test.mjs` passed all 108 tests with the restored change.

The desktop integration fixtures `manager_running_turn_and_reply_have_one_pi_source` and `manager_plan_mode_requires_approval_before_dispatch` also passed on this branch. They exercise managed Pi sessions with fixture providers. They do not establish that the original Claude-backed Manager task finishes.

## What remains open

- Claude Code reported `reasoning_extraction`, but did not identify the triggering passage. The first reconstructed provider request was accepted with the final changes. The workflow with subsequent tool execution remains unverified. Provider refusals cannot be ruled out for every future request.
- The full six-task stress matrix remains incomplete. Elroy later authorized up to 20 additional requests, spaced at least 60 seconds apart; tool continuations count toward that limit. The synthetic documentation test does not exercise a real team Manager and lane.
- The changes are on the local fix branch. The installed 0.2.0 package and running preview were untouched.

## Additional authorized live requests

Elroy authorized up to 20 additional Claude requests, at least 60 seconds apart. A shared limiter counted each CLI invocation including tool continuations; all 20 starts below were at least 61 seconds apart. The documentation, edit, review, question and handover fixtures passed on both model aliases; the Jira-style fixture passed on Opus. The documentation fixture wrote and checked two files in a disposable project. Review, question, handover and Jira checks asserted expected terms in the response; they are lightweight checks, not a judgment of the full answer. The Manager replay received a successful response without executing its returned work. No safeguard refusal was recorded in this group.

| Start UTC | Model alias | Context | Request ID | Outcome |
| --- | --- | --- | --- | --- |
| 18:59:24 | `opus` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:00:25 | `opus` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:01:26 | `opus` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:02:27 | `sonnet` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:03:28 | `sonnet` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:04:29 | `sonnet` | Synthetic documentation, read/write continuation | Unavailable | Passed fixture |
| 19:05:30 | `opus` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:06:31 | `opus` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:07:32 | `opus` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:08:33 | `sonnet` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:09:34 | `sonnet` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:10:35 | `sonnet` | Synthetic code edit, read/write continuation | Unavailable | Passed fixture |
| 19:11:36 | `opus` | Synthetic review | Unavailable | Passed fixture |
| 19:12:37 | `sonnet` | Synthetic review | Unavailable | Passed fixture |
| 19:13:38 | `opus` | Synthetic question | Unavailable | Passed fixture |
| 19:14:39 | `sonnet` | Synthetic question | Unavailable | Passed fixture |
| 19:16:02 | `opus` | Saved original Manager turn, final bridge (no tool execution) | `req_011CiDWkXGZi74tP1tP6NXn2` | Accepted |
| 19:17:03 | `opus` | Synthetic handover | Unavailable | Passed fixture |
| 19:18:04 | `sonnet` | Synthetic handover | Unavailable | Passed fixture |
| 19:19:05 | `opus` | Synthetic Jira-style question | Unavailable | Passed fixture |

The live stress matrix is incomplete: Sonnet's Jira-style case was not run, and the synthetic documentation fixture is not the original Manager-and-lane workflow. The original task's end-to-end completion remains unverified. The request IDs for the synthetic cases were not exposed in the captured events.

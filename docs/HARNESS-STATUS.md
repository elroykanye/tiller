# Tiller harness delivery status

> Historical record. Screens, commands and outstanding work reflect the revision discussed here. For current instructions, see the [user guide](USER-GUIDE.md) and [development guide](DEVELOPMENT.md).

4 December 2026. The following features are in the shared Tiller checkout. The last column identifies combinations that still need independent acceptance evidence.

The [0.1.0 release audit](RELEASE-AUDIT-0.1.0.md) records the later whole-brief review, native screen matrix, signed-in checks and release boundaries.

## Developer, Student and Researcher acceptance

All three section 10.4 sample workflows passed in disposable projects. The desktop uses the same bundled web interface and Rust service as the development preview.

| Workflow | Observed result |
| --- | --- |
| Developer | The desktop work board assigned a ticket and the session inbox linked its manager and lane. A separate end-to-end check assigned TILLER-17 to a signed-in GPT lane. Pi proposed a write in the open project. Approval created the file. The fixture committed it and pushed to a local bare Git repository. Two project checks passed. The verdict recorded the lane’s native Pi tool-result entry and the exact commit. A stale draft request was rejected before the local GitHub CLI fixture received a write. A current request produced a single draft PR at the verified commit. |
| Student | In the native window, a PDF supplied the flashcard, quiz and page locator. An incorrect answer showed the source explanation. Reopening the same profile restored both saved grades, both spaced-review cards and the one-time chat reminder. |
| Researcher | Imported one project passage, reopened the citation, then searched six local bibliographic records and imported the five matches. The claims table showed five citations and the saved assessment. The native save dialog wrote the Markdown report. The reopened service exported LaTeX, Word, PDF, BibTeX, RIS and CSL JSON. Tests read the documents back and checked report text, assessment and bibliographic titles. |
| Switching | Developer, Student and Researcher retained the selected conversation at 110, 102 and 104 ms respectively in the final native run. Each desk also passed viewport checks at 390, 720 and 1440 px. |
| Local connectors | The bundled Pi MCP test denied one chat request, approved the next and counted exactly one call at the local server. The local connector directory exercised Slack setup and sign-in dispatch. Separate checks covered GitHub CLI restoration, Jira transition readback, Slack and Gmail record parsing, callback state, PKCE and credentials across a disposable keyring restart. |

The GitHub verifier used a local CLI fixture and a real Git repository. The five-paper search used imported records. These tests made no public PR or external account write. Physical phones, live vendor OAuth and accessibility acceptance are deferred.

Reproduce the Developer sample with `./scripts/check-developer-workflow`. The native capture and restart checks run with `TILLER_NATIVE_SMOKE=1 TILLER_GUIDE_DIR=/tmp/tiller-guide cargo test --locked --offline -p tiller-desktop --test native-smoke`. The keyring lifecycle uses `./scripts/check-integration-keyring`.

## Managed Pi sessions

The open project is the working directory. Enter sends the current message to Pi. The desktop, managed terminal and headless worker use the same native session ID, branch and writer lease. Existing Tiller chats and runs remain readable. The approved Command Center opens from the activity rail or command palette. Its Decisions link opens the shared queue. The session directory’s Inbox shows native questions, replies and idle notices.

| Check | Evidence from this revision |
| --- | --- |
| Terminal to desktop editing | Signed-in GPT received a unique heading through terminal Pi. Desktop Pi resumed that session after explicit takeover, wrote the heading to a real project file and verified the bytes. The test found zero Tiller runs. |
| Provider switch | GPT received a unique label. Claude recovered the exact label from the same native conversation. Both provider identities and the original entry ID were present. |
| Review edits | A human denial left the original file bytes intact. The native tool result recorded the refusal. A second test denied a terminal Pi confirmation and read the matching refusal from the desktop service. |
| Background tasks | A project command exited successfully and GPT acknowledged the wake. Separate live checks transferred the writer before the task finished in both directions and verified one wake per task and its output file. |
| Peer mail | A desktop question woke Claude and returned a reply to GPT. The sender received one idle notice. A separate direct-mode GPT request to an offline review-mode lane was held. The question stayed out of the recipient's history until approval. In a separate test, Pi blocked a GPT message asking another lane to perform a refused edit. The operator ledger recorded the source entry, and the recipient received no message. |
| External agents | The original shell scripts ran in a temporary project. The GPT manager read the worker’s SD-1 receipt and replied. A second read through the worker’s script found no duplicate. |
| Compaction and schedules | Pi compacted a live conversation. The service recorded the before and after hooks, and the original recurring schedule remained present exactly once. |
| Workspace operations | The local service blocked new work during a freeze, accepted it after lifting the freeze, blocked the release-push endpoint during the freeze and reached repository validation after the lift. It stopped five lanes’ file watchers, and returned a stop receipt and a persisted handover for each within the one-minute deadline. |
| Mid-edit recovery | The desktop writer was killed while a real write awaited approval. Terminal Pi resumed the conversation, recovered the requested words, and preserved every acknowledged entry. The project file remained absent. A second test interrupted the writer after an approved filesystem write and before the tool result entered history. The desktop reported the unresolved call, the file survived, and terminal Pi resumed. |
| Crash recovery | The native writer regression kills a writer, checks exclusion across clients, and recovers a torn trailing entry while preserving complete entries. |
| Terminal schedules | Entering native `/loop` in managed terminal Pi created one recurring job in the desktop calendar. |
| Redaction | A signed-in model read a synthetic secret alongside ordinary text. The secret was absent from native history and the adjacent deployment label remained readable. |
| Managed connector approval | A real GPT session requested two actions on a disposable local MCP server. The desktop denied the first and approved the second. Pi’s history recorded both results. The MCP server recorded exactly one call, with the approved arguments. |
| Desktop views | The native WebKit test opened the Command Center, followed its Decisions link, selected answered history and closed the dialog at 1440, 720 and 390 pixels in dark Developer and light Student workspaces. A lane rename reached the four-session board in 100 ms on the latest run (401 ms on an earlier run). A separate desktop check exercised all three role layouts at those widths. The Student workspace graded a recall exercise built from a project file. The Researcher workspace imported the same file, linked its passage as evidence and reopened the original text. |

The live Command Center displays the owner surface, exact Pi model, current assignment and tool, reported context usage, external worker deadlines and the last explicitly refreshed CI queue. Completed verdicts launched from a native session link to their originating entry. The terminal can inspect a task’s redacted output with `background_output`. A fourth role can be registered with its own panel and composer actions. These five changes received a scoped code review. [Command Center screenshot](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/docs/screenshots/command-center.png) · [Decisions screenshot](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/docs/screenshots/decisions.png) · [Workspace registration](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/workbench-appearance/INTEGRATION.md#register-another-workspace)

Two successive forks retained the original session and entry IDs for inherited messages. Opening an entry from an inactive sibling branch returned its original text and preserved the current transcript revision. A native terminal schedule created before the first ordinary message could also be forked. In one hello-world trial the model read the operator’s installed Vince skills and asked for contract confirmation. The explicitly confirmed task completed in the same project. The operator’s installed skills still influence how Pi responds to a request.

The live checks above use temporary profiles and the existing subscription sign-ins. The provider and filesystem checks run through the real Pi worker and Rust desktop service. The separate WebKit check operates the embedded interface. The source and reproduction commands are in [workspace delivery tests](../crates/desktop/tests/workspace_delivery.rs), [native desktop smoke tests](../crates/desktop/tests/native.rs), and the [writer recovery test](../tests/pi-native-writer.test.mjs).

Physical phone access, live external OAuth and screen-reader acceptance remain deferred. The separate native speech check stopped when WebKit reported that the test window had not regained keyboard focus. The connector decision check passed independently. Release publication, exact-head review across all new paths and live third-party comparisons have separate acceptance criteria. Earlier checks below identify the runtime and feature combinations they exercised. The suite at that checkpoint recorded 120 passing Rust tests, with additional signed-in and desktop checks run separately. All 29 JavaScript tests and the TypeScript check passed. A disposable Debian installation started a native window with bundled Pi 1.4.0 and passed upgrade and rollback.

## Earlier end-to-end results

| Scenario | Observed outcome |
| --- | --- |
| One task, two subscription models | GPT built the hello-world page in the selected test project. Claude reviewed it during the same run. The test checked the delivered file. |
| Ask an existing peer | GPT asked a separate Claude chat a question. The linked answer returned to the initiating run and the run delivered its page. |
| Background work | A real project command printed the expected output, exited successfully and woke its originating GPT chat. In a separate native desktop test, the task panel showed the exit and output. |
| Two-way external agent mailbox | Copies of the existing say/hear shell scripts exchanged messages with the Tiller CLI in an isolated mailbox. Both receivers advanced their cursor without duplicate delivery. |
| Package and credential storage | The Debian package passed isolated installation, native-window launch, icon and embedded Pi checks, upgrade and rollback. Linux Secret Service tests exercised the credential lifecycle with an ephemeral keyring. |
| Project work board | The board joins repository issues and pull requests, assigned Jira issues, runs and reservations. On demand it reads check runs for the exact PR head, submitted review verdicts and pending review requests. Live account rendering remains to be exercised. |

The combined Rust workspace run passed 115 tests. The JavaScript run passed 27 tests and TypeScript checking succeeded. The separate native WebKit run exercised project selection, Markdown images, file editing, terminal tabs and reconnect, MCP discovery and grants, run-budget resume, reverse model fallback, integration references and peer replies. Native role captures passed at 390, 720 and 1440 pixels. A regression also checked the global schedule timeline and project-filtered ledger against a real recorded schedule.

## Installed desktop Pi acceptance

We installed the current Debian binary into a disposable dpkg root and launched its GTK/WebKit window against the host libraries. The GUI driver used the rendered controls in that process. A separate workspace and project kept the exercise out of the user's projects. The ordinary system installation and the development preview have separate executables.

| Pi capability | Installed GUI evidence |
| --- | --- |
| Persistent runtime | Three GPT turns shared the project rule. Restarting the app restored labelled Pi history and the fork. A restart initially emptied the resource picker. The fixed package restored the most recently observed skills before the next turn. |
| Settings | Turned instruction discovery off and on, saved it, inspected the bundled settings catalog, selected an exact ChatGPT model for the chat profile and reopened the panel to check the saved value. |
| Compaction | Saved a 3,210-token reserve and a 96-token retention setting. Clicked **Compact now** and **Compact with Pi** in a real GPT chat. History showed the summary, retained entries, 3,952 context tokens before compaction, and summary usage of 386 input and 150 output tokens. Also saved a separate per-model retention budget. |
| Retries | Configured two agent retries and zero provider retries. An intentionally unavailable local Claude test transport produced a 503. The GUI showed a 14-second countdown. Cancelled it, selected GPT, retried the original message and received a subscription-backed GPT reply. |
| Cache warming | Selected **During runs**, saved and reopened the settings. Project activity reported an inactive cache and an unavailable lifetime for the observed model. Positive cache-refresh and usage accounting have separate bundled-worker test coverage. |
| Inventory | The project view showed the actual rule with its hash, skill, template, extensions and MCP configuration. It distinguished project and user resource paths. The last observation now survives a desktop restart. |
| Context inspector | Opened a GPT request and inspected the project rule, advertised skills, skills read, declared tools and earlier tool results. A later Claude reply recalled the same project's blue-marble rule. |
| Skills and prompts | Previewed the project template, inserted it from the picker and sent it. The expanded template appeared in the Pi request capture. A project skill and a user skill shared a name. The picker identified the project version and previewed its distinct content. |
| Packages | Installed a package from a disposable loopback Git server, disabled and enabled it, pinned v1, and rolled back to its recorded prior revision. A missing repository produced an install error and left no package directory. |
| MCP | Registered a local executable, discovered two tools and granted one. Claude requested the tool in chat, the GUI displayed **Allow once**, and the local server returned its receipt. The directory displays provider presets at zero configured servers. A GUI test with a simulated backend verified that a single Slack click adds the preset, inspects it and dispatches Pi login. Live vendor authorization was deferred. |
| Session tree | Labelled a checkpoint, forked from history, inspected the inherited compaction checkpoint, and reopened the original labelled history after restart. |
| Model profiles and handoff | Saved and reopened the exact GPT model profile. Switched the original GPT conversation to subscription-backed Claude, which recovered the relevant earlier context. |
| Steering | Queued a follow-up through **Follow up in Pi** while the local test transport was busy. The same chat recorded both messages and the resulting reply. |
| Trust and permissions | Trusted the disposable project and approved one local connector call. Started a real GPT run using Review delivery, checked that the file was absent, then clicked **Apply to project** and **Apply and verify**. The run reached Completed and the expected file content was present in the project. |
| Diagnostics | Observed Pi 1.4.0 and both subscription readiness indicators. Saved a redacted report via the native file chooser. The export parsed as JSON and contained none of the fixture project path, home path, rule filename or distinctive chat text tested. |

The Slack sign-in shortcut and Pi account-store tests exercised the GUI request sequence and local credential routing separately. They did not send a Slack message or obtain a live Slack token. Physical-phone and live external OAuth checks remain deferred.

## Earlier implementation checkpoint

This table preserves the outstanding checks recorded at implementation time. The [release audit](RELEASE-AUDIT-0.1.0.md) supersedes its remaining-work column with the subsequent results.

| Area | Implemented in the checkout | Remaining work or evidence |
| --- | --- | --- |
| Orchestration | Manager and lanes, background child agents, fresh reviewers, conversation forks, reply-only peer exchanges, held-message approval, linked activity and manager wakes | Project agent profiles and in-turn replies are wired. Verify expiry, inherited permissions, and simultaneous lane completions in the installed app. |
| External agents | File-based say/hear protocol, desktop CLI, project manager inbox and editable worker roster | Round trip with the existing scripts passed. Full worker lifecycle exercise remains. |
| Time | Durable schedule registry, relative and self-paced loops, background processes, file watchers, GitHub PR review and workflow completion watches | Added exact-repeat schedule folding, S3 object and development-version watches. Restart and cancellation acceptance remains. |
| Decisions and operations | Human decisions with recommendations, multi-select, free text, history and owner wake. Stop-all, quiet hours, scheduled freezes, receipts and optional Linux desktop alerts | Narrow standing approval for bare PR links, before-state comparisons and project-scoped SSH verification are wired. Exercise delegated approvals and remote runner failure handling. |
| Memory and rules | Markdown project memories with backlinks, precedence and applied times. Explicit handovers, model-switch and compaction snapshots. Bundled rule loader supports project includes and additional rule files | Scoped instruction activation and scoped agent memory edits are implemented. Verify pre/post-compaction recovery and safety boundaries. |
| Hooks | Editable prompt and sandboxed command hooks, lifecycle and permission events, recorded outcomes | Current-model agent hooks are implemented. Packaged lifecycle acceptance remains. |
| Work pipeline | Exact-head release verdict, reservations, release gates, receipts and figure-source hints in local artifacts | Unified board includes exact-head CI, review history and version reservations. Live GitHub and Jira comparison remains. |
| Integrations | Project-scoped MCP, project Kubernetes inventory, queued Slack/Gmail/Jira writes with exact-content approval, versioned local artifacts and comments | Gmail/Jira attachments, inline mail images, Figma reads, Confluence versioned writes and Bitbucket custom pipelines are implemented. Provider sign-in and live account acceptance remain. |
| Role workspaces | Role picker, project notebook, cloze practice from notes and PDF excerpts, grades and review dates, claim synthesis, versioned evidence, Crossref metadata search/import and Markdown report export | Developer verification tasks, due practice and mistake history, Python and math scratchpads, source comparison, research team requests, data analysis, and native report exports are wired. All three desks passed native viewport checks at 390, 720 and 1440 pixels. The three sample workflows and the desktop switch timings are recorded above. |
| Phone access | Explicit desktop toggle, one-time pairing, revocation, narrow tailnet listener, chat reading/replies and decisions | Exercise from a paired phone. This host has no Tailscale executable in its normal path. Phone status notifications now support opt-in ntfy delivery. Physical handset receipt remains unverified. |
| Release | Working native development preview | Debian install, upgrade and rollback passed. Three role screenshots are in the user guide. Hosted release publication is separate. |

Primary evidence is reproducible in `crates/desktop/tests/{pi_settings,pi_retries,workspace_delivery}.rs`, `crates/desktop/tests/smoke.js`, `tests/pi-runtime-controls.test.mjs`, and the scheduler/background-task crate tests. The live subscription regression is `subscription_background_task_wakes_its_chat`.


## Reproducing the checks

Use the same checkout and target directory for each command. Start with `./scripts/build-preview --offline` when the pinned dependencies are installed.

```sh
cargo test --workspace --locked --offline --no-fail-fast
npm run check --prefix web
node --test tests/*.test.mjs web/app/workbench-appearance/*.test.mjs
scripts/check-integration-keyring
TILLER_NATIVE_SMOKE=1 TILLER_VERIFY_ROUTING=1 TILLER_VERIFY_BACKGROUND=1 cargo test --locked --offline -p tiller-desktop --test native-smoke
```

The three live subscription tests passed together in 222 seconds. They are opt-in. The tests in `crates/desktop/tests/workspace_delivery.rs` require locally authenticated accounts. They create temporary projects. The tests inspect the project file, chat IDs and wake event after the model calls. The native smoke tests use a fresh profile and retain the user's installed workspace.

The preview builder prunes old outputs at 8 GiB and the compiler guard checks for 12 GiB at intervals. In-flight linking can temporarily exceed the threshold. Development and test builds share one target directory and disable incremental compiler caches.

## Short demonstrations

Use a disposable project with a manager chat and two named lane chats. The examples below use local project data. The phone and connected-service examples require a paired device or connected account.

| Phase | Desktop steps | What to inspect |
| --- | --- | --- |
| Orchestration | Ask a GPT chat to consult a named Claude chat about a heading for a page. | Open the linked exchange from either chat. Compare the sender, recipient, reply and originating run. |
| Human decisions | Ask a lane to collect a decision with two choices. Answer in the decisions queue. | Watch the pending item clear and the same lane receive the selected answer. Open Workspace operations to find the event in the ledger. |
| Time | In Background tasks run `pwd && printf 'done\n'`. Then schedule a one-shot reminder. | Compare the command directory to the open project. Check exit code, output and chat wake. Find the reminder in All schedules. |
| Memory and continuity | Send a project turn, inspect the turn, label its checkpoint, then fork. Compact the new branch. | Compare the retained entries and summary in Pi history. Reopen the original branch and inspect its checkpoint. |
| External agent mailbox | Send a letter from the external CLI into the fixture project's manager channel. Reply from the manager inbox. | Check both arrival times and read cursors. Set a worker deadline in the manager roster and find it in the activity ledger. |
| Permissions | In Review, ask for a new page. Examine the proposed patch and click **Apply to project**. Repeat with a different filename in automatic mode. | In each run compare the displayed project path, tool activity and verified file. Review should leave the first file absent until you apply it. |
| Pipeline | Select a project run on the work board. Inspect the verdict, revision, evidence and version reservation. | With GitHub connected, inspect the PR's head, checks, submitted reviews and outstanding requests. An earlier-commit verdict has its own label. |
| Integrations | Open a connected service, search for an item, inspect its thread and reference it in a project chat. | Inspect the cited object. A proposed external write should expose the destination and exact payload for approval. |
| Workspaces | Switch from Developer to Student. Create a recall card, then switch to Researcher and record a claim with a source passage. Return to Developer. | Each role exposes its own tools while the project and chat remain available. Compare the result to the screenshots in the user guide. |

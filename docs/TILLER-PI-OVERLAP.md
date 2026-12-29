# Tiller engine and Pi overlap audit

> Historical record. Screens, commands and outstanding work reflect the revision discussed here. For current instructions, see the [user guide](USER-GUIDE.md) and [development guide](DEVELOPMENT.md).

Audited 7 December 2026 against the bundled `@earendil-works/pi-coding-agent` 1.4.0 and Tiller commit `dcd4244`. This is a source audit, not a claim that every path has passed a live subscription or desktop acceptance test. Pi's example extensions are examples; their presence in the bundle does not mean that a session loaded or enabled them.

**Uses Pi** means Pi owns the behavior and Tiller is an adapter or view. **Duplicates Pi, delete** identifies a specific implementation to replace, not permission to drop data, security checks, or user features. **Keep** means Tiller's product, service, policy, or integration behavior; it may invoke Pi hooks and tools. Some rows deliberately cover different layers of one feature.

| Engine feature | Disposition | Evidence and required action |
|---|---|---|
| Agent loop, messages, tool execution and streaming | Uses Pi | `crates/providers/src/pi_worker.rs`, `assets/native-writer.mjs`; Pi RPC `prompt`, streaming events and `agent_settled`. The desktop sends to the managed writer. |
| Legacy automatic task routing and copied chat/run execution | Duplicates Pi, delete | `crates/server/src/chat_workflow.rs`, `run_queue.rs`, `run_inputs.rs` and legacy `deliver_message`/run execution in `lib.rs` overlap Pi's conversational loop. Retain legacy records readable and migrate each active entry point to Pi before removing the corresponding execution path; do not delete team orchestration, audit records or history. |
| Available model catalog | Duplicates Pi, delete | `Engine::subscription_models` parses `--list-models` output and filters two providers. Replace the parser with Pi RPC `get_available_models`, preserving provider identity, configured extension models and accurate unavailability. |
| Hard-coded team starter model IDs | Duplicates Pi, delete | `crates/teams/src/templates.rs` hard-codes `gpt-5-codex` and `sonnet`. Resolve starters against Pi's actual catalog/configuration and report unavailable choices; never invent a working model. |
| Model profiles and team/lane assignments | Keep | Tiller chooses which Pi model a role uses; `teams.rs::desired_model` and `providers/src/pi_settings.rs` hold user/team policy. Use Pi `set_model` and catalog for the actual model. |
| Subscription sign-in and provider bridge | Uses Pi | `crates/providers` launches Pi and its Claude Code bridge. Pi supplies providers; Tiller supplies desktop sign-in and connection status. A bridge's subscription eligibility remains provider-dependent. |
| Pi settings, retries, compaction and cache | Uses Pi | `providers/src/pi_settings.rs`, `pi_runtime_controls.rs` and `server/src/pi_runtime.rs` adapt Pi settings, RPC and events. Keep UI overrides, diagnostics and usage display; do not add a second agent retry/compaction loop. |
| Native history, tree, fork and checkpoint records | Uses Pi | `assets/pi-session.mjs`, `native_sessions.rs` and `crates/native-sessions` use Pi transcript IDs and Pi session APIs. Pi's `git-checkpoint` example is optional, not guaranteed loaded. |
| Session lease and terminal/desktop handover | Keep | `crates/native-sessions`, `assets/native-writer.mjs`; this provides Tiller's cross-process single-writer policy around Pi history. |
| Legacy copied messages and run histories | Keep | `crates/core`, backup and the legacy views preserve prior user data. Read-only compatibility is not a second source of new Pi transcript truth. |
| Rules, instructions, skills and prompt discovery | Uses Pi | Pi's resource loader and settings are observed through `assets/pi-runtime.mjs`, `pi-inventory.mjs` and `server/src/pi_runtime.rs`. Keep source/diagnostics UI; do not inject duplicate project instructions. |
| Packages and extensions | Uses Pi | `server/src/pi_runtime.rs::packages` and Pi package management. Examples such as subagent and plan mode must be explicitly loaded/configured before relying on their behavior. |
| MCP discovery, tool transport and sign-in | Uses Pi | `assets/mcp-manage.mjs`, `mcp-session.mjs` and `mcp.mjs` wrap Pi MCP internals. Pi owns MCP protocol/config; Tiller provides sandboxing, permissions and UI. Audit the separate `crates/connectors` path for duplicate transport before deletion; preserving user configs and approvals is mandatory. |
| Review-before-write and protected paths | Keep | `assets/native-owner.mjs`, `guard.ts`, `server/src/teams.rs::board_gate`: Tiller's review and project authority use Pi `tool_call` to block before a write. Pi's sample gates are not a substitute without equivalent semantics and tests. |
| Lifecycle hooks and secret redaction | Keep | `server/src/hooks.rs`, `assets/lifecycle.mjs`, `guard.ts`, `crates/channel`; integrate with Pi extension events, preserving protection at the tool boundary. |
| Teams, plans, lanes, board and channel | Keep | `crates/teams`, `server/src/teams.rs`; Pi sessions perform agent work, Tiller owns team coordination and event projection. Channel must stream actual manager/lane output and surface failures, with no goal-form gate. |
| Per-lane Git worktrees and task review | Keep | `project.rs::lane_worktree`, team bindings, `team_pulls.rs`, `reviewer_receipts.rs`. A lane worktree can be shared by multiple tasks: discard must establish exclusive ownership and require confirmation before deletion. |
| Subagents and delegated tasks | Uses Pi | Pi offers extension machinery and an example subagent; `chat_workflow.rs` also has legacy Tiller spawning. Replace overlapping execution only after Pi extension parity for permissions, attribution, fresh reviewers and history; team-specific orchestration stays. |
| Cross-session mail and coordination | Keep | `native_protocol.rs`, `native_sessions.rs`, `assets/native-mail.mjs`, `crates/channel` add durable routing, approval and attribution. Use Pi `steer`/`follow_up` and `agent_settled`; do not copy transcripts. |
| External say/hear bridge and worker roster | Keep | `external_mail.rs`, native protocol and `crates/channel`; Pi does not supply this local cross-harness protocol as a core RPC. |
| Background tasks and wake-up | Keep | `crates/background-tasks`, `server/src/background.rs`, native mail. Pi provides tool/event hooks; durable process ownership, output and routing to the originating session are Tiller service behavior. |
| Schedules, registry, pacing and watchers | Keep | `crates/scheduler`, `session_schedules.rs`, `watchers.rs`, `assets/native-mail.mjs`; Pi delivers events to a session while Tiller persists schedules and observations. |
| Decisions, approvals, freeze and quiet hours | Keep | `decisions.rs`, `operations.rs`, native gates, ledger. Pi extension UI/hooks carry interactions; cross-session queue and authority are Tiller's. |
| Memory, handovers and continuity | Keep | `continuity.rs`, lifecycle extensions and `native_protocol.rs`; project instruction discovery belongs to Pi, while Tiller's durable coordination records and explicit handovers remain. |
| Activity ledger, verdicts and reviewer evidence | Keep | `ledger.rs`, `release_verdict.rs`, `reviewer_receipts.rs`; records are Tiller's and must remain keyed to actual Pi session/entry IDs and exact commits. |
| GitHub watches, PRs and integrations | Keep | `watchers.rs`, `team_pulls.rs`, `crates/integrations`; Pi tools/extensions can invoke these services, but Pi does not supply Tiller's task review and approval state. |
| Backup and legacy import | Keep | `core/src/workspace_backup.rs`, `server/src/workspace_backup.rs`; Pi session storage remains Pi-owned. Export coverage is explicitly exposed and native Pi history is currently excluded. |
| Student and Researcher notebooks | Keep | `server/src/notebook.rs`, `pdf_reference.rs`, report exports. The desks and their durable learning/research data are Tiller product features exposed to normal Pi sessions. |
| Project file tree, editor and PTY | Keep | `project.rs`, `shell.rs`, `crates/terminal`; desktop file navigation and terminal presentation are not a replacement Pi agent. |
| Remote/phone, external service integrations and cluster tools | Keep | `phone.rs`, `crates/integrations`, `cluster.rs`; these are Tiller services. Live OAuth and phone acceptance remain deferred by the user. |
| Resource, model and context diagnostics | Keep | `pi_context.rs`, `pi_runtime.rs`, provider inventory and session metadata present Pi-observed data; avoid claiming resources were loaded when only discovered. |

## Sequencing and checks

1. Replace the model catalog and team starter defaults using Pi's RPC/catalog, without disabling project extensions for a project-specific session. Test unavailable/unknown models, both subscription providers and configured extension providers with disposable fixtures.
2. Publish real team-channel events for manager and lane output and failed runs, preserving Pi session/entry identity and existing board events. Streaming and settled output must not become duplicated chat messages on reconnect.
3. Remove each legacy duplicate only when its active callers have been moved, recorded histories remain readable, and permissions, tool gates, model switching and terminal interoperability are verified. Do not replace Pi extension behavior with an assumption that examples auto-load.
4. HP owns existing `web/` screens and MGR owns previews. No release or full native tour is implied by this audit.

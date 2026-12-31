# Tiller multi-session design

> Archived design proposal. The instructions below applied to the original implementation. Use the [user guide](USER-GUIDE.md) for the current interface.

**Review draft · 2026-12-03**

Scope includes the 15 native Pi improvements and Claude's expanded harness brief. Keep the open project as the default, subscription-based GPT and Claude, the embedded desktop UI, and independent Rust crates in one repository. See the [architecture at the time](ARCHITECTURE-CURRENT.md).

## Decision for review

Enter sends a human prompt to the active Pi session. The terminal, desktop and headless lane use the same Pi profile, project cwd, native history, discovery rules and managed extension package. Pi executes its normal model/tool loop. Assigning a lane, scheduling a prompt or asking for an independent verdict is an explicit operation available from both clients. An ordinary turn can use many tools without creating a Tiller job. A desktop workspace switch changes the view and available workspace commands while preserving the active branch.

The traceability tables below are the implementation contract. Phase 0 comes before the first terminal demonstration. No new code or visual design is approved by this document alone.

## Runtime and storage

- The **provider runtime** owns Pi worker startup, prompt, steer, follow-up, abort, compaction, and event translation. Pi owns the model loop, tools, discovered resources, and native history. Tiller owns process lifetime, policy, retries at the host boundary, and saving work after interruption. Session identity persists when its worker restarts.
- A separate **orchestration crate** owns the registry, manager and lane assignments, subagents, durable inbox, decisions, schedules, approvals, and handovers. It takes an injected clock, storage, and runtime. A different frontend can use it without GTK or Next.js.
- A **policy broker** enforces capability leases at the Rust boundary. Reuse connectors and terminal management. Add scoped process and network isolation where an extension or process could bypass the broker. A hook can narrow a permission or add context. It cannot authorize a refused capability.
- An **embedded SQLite event store** atomically appends a versioned event and updates its query projection. Events carry sequence, UTC time, actor, entity, correlation ID, and evidence references. The UI resumes from a cursor. Human-editable records stay in private files with version or digest references. Keep legacy state and transcripts readable in place. Index references without converting conversations or synthesizing native history.
- The **desktop** remains the primary UI. Phone access is opt-in through a paired companion. Status, inbox, and approvals work within the approved session scope. The local backend validates actions from either device.

## Model and event paths

| Records | Design |
| --- | --- |
| Session, runtime, subagent | Workspace ID, name, short ref, project, role, model, permission profile, active assignment, and optional parent. A reviewer starts with the original contract and exact revision in a separate transcript. |
| Message, bridge worker | Original sender, target, channel, ticket, payload reference, and queued, held, delivered, refused, or expired state. Deliver at an eligible tool boundary or next turn. A unique key on message and idle transition prevents duplicate idle receipts. |
| Decision, approval, freeze | Store the choices, preview, answer timestamp, human identity, relay, typed operation digest, target, environment, expiry, and observed before-state. Changing the before-state requires a new decision. A scoped freeze or quiet period remains visible until lifted or expired. |
| Schedule, process, watcher | Use an IANA timezone, per-job jitter, and unique occurrence IDs. The supervisor reconciles `SESSION-CRONS.md` on startup, edit, and compaction. Owned process handles support stop-all. Watchers record event time separately from observation time. |
| Memory, rule, handover | Index the editable files and their revisions. Use bounded includes and detect cycles. Show the rule version and precedence Pi used. A handover records artifacts, ownership transfer, and receipt. |
| Ticket, PR, verdict, artifact | Use provider identities. Bind verdicts to exact head commits, reserve versions transactionally, and recheck target head and CI depth before an authorized push. Store each receipt or publish result with a read-back event. |

## Decisions and fit with the current code

- After the terminal interoperability gate, expose native compaction, retries, cache controls, and the resource inventory. Expose effective settings with source labels. Show which rules and skills reached a turn, what the selected model inherited, and what happened when its context was compacted. Keep provider-reported usage distinct from estimates. Build the skills picker, package lifecycle, MCP management, native checkpoints, model profiles, steering, trust, and diagnostics on those same receipts.
- Generalize linked chat exchanges into durable mail. Peer and external input carries its origin and remains lower authority than human approval. A cross-session request cannot recreate an operation another session was refused. Show the refusal or held reason in both the Inbox and Ledger.
- Adapt Claude's local say/hear format and worker roster using durable cursors and deduplication across rotates and retries. Reuse the existing file protocol. Session aliases stay in the private workspace and are excluded from outgoing records where team rules require it.
- A scheduled job is an authorized intent. Shared writes, outbound messages, and deployments pass the configured policy again at execution. Team restrictions take precedence. Before-state rechecks, approval scope, read-back, and sanitised failure evidence are first-class events.
- The open project remains the normal working directory. Review produces a patch before writing. An explicit subagent isolation request may create a worktree. Show actual cwd and permission mode in either case.
- Use one redaction boundary before tool output reaches Pi, UI, or logs. Inject credentials only at the approved tool adapter. Keep secret paths and their aliases out of read and shell capabilities. Stop processes via owned handles. Keep the current connector grant and approval mechanisms while expanding the policy surface.

## Desktop design

Build every workspace inside the current Tiller workbench. Reuse its title bar, activity rail, resizable sidebar, tab strip, status bar, Radix components, user theme, typography, spacing and accent settings. Switch the contents of panes and tabs to fit the activity. Student gets study sessions, recall exercises, course materials and a study plan. Researcher gets research sessions, a synthesis draft, an evidence matrix and page-linked passages. Keep conversations accessible in ordinary chat tabs. Save workspace-specific navigation, drafts and selections on top of shared project and session history. The earlier standalone role studio mockups are superseded.

| Workspace | Navigation and primary object | End-to-end interaction | Supporting features |
| --- | --- | --- | --- |
| Developer | Changes, sessions, pull requests, background tasks. The primary object is the patch. | Inspect a diff, run tests, follow the exit status, request independent review against that revision. | Editor tabs, file tree, terminal, CI, approvals, handoff timeline. |
| Student | Today, courses, course materials, practice, study plan. The primary object is the learning activity. | Attempt a question, request a hint, compare the explanation, mark for another review. | Tutor, spaced recall, mistake log, quiz solutions, exam deadlines and scratchpad. |
| Researcher | Collections, sources, notes, claims, drafts. The primary object is the research document. | Select a citation in the draft, inspect the exact source passage alongside it, copy its reference. | Source metadata, evidence matrix, competing claims, bibliography and manuscript export. |

Bring decisions, schedules and background results into the activity that produced them. Retain technical details in the underlying ledger. A student sees the name of a ready practice set. A researcher sees which sources were imported and which need attention. A developer sees the command, exit status and output. The latest interactive design review uses synthetic data; implementation and persistence require separate acceptance tests.

| Token | Dark | Light |
| --- | --- | --- |
| Canvas | `#11151b` | `#f5f7fa` |
| Surface | `#191f28` | `#ffffff` |
| Border | `#343e4c` | `#d4dce7` |
| Main text | `#eef2f7` | `#172438` |
| Muted text | `#a8b3c3` | `#4f6077` |
| Accent | `#a9c7ff` | `#174e9f` |

Use blue for active, green for ready, amber for decisions and freeze, red for blocked, and grey for idle. Every state has a label. Limit transitions to 120 ms and respect reduced motion. Times use tabular digits. Offer UTC and local date/time on focus or hover.

| Screen | Primary content |
| --- | --- |
| Command Center | Who is working on what, context and mode, blockers, next schedule, CI depth, and pending decisions. Stop all shows its targets before action. |
| Session | Chat, compact tool rows, and a resizable inspector for context, tasks, watchers, child agents, touched files, and handover. |
| Inbox | Peer and external mail with source, delivery, unread state, linked work, and inline reply. |
| Decisions | Pending and answered queues, self-contained choices, recommended option, previews, Other, and answer time. |
| Schedules | Next 24 hours, list, edit, pause, and reconcile status. |
| Background | Owned tasks and watchers, redacted tail, elapsed time, exit and wakeup evidence. |
| Ledger | Searchable, virtualised events with actor, ticket, source, and evidence. |
| Tickets and PRs | Owner, exact head, verdict, CI, review, gate, and next action. |
| Memory and Rules | File search, backlinks, scope, revision, loaded versions, and precedence. |
| Approvals | Exact target and payload, before/after evidence, human and relay, expiry and outcome. |
| Artifacts | Revisions, comments, provenance, publishing state and access. |
| Settings | Pi, models, permissions, hooks, integrations, freezes, and diagnostics. |

At 1440 px, use a labelled rail, main list, and detail pane. At 720 px, collapse the rail and move detail below the main content or into a sheet. At 390 px, put decisions first and stack options and previews. Preserve focus and tab order at each width. The separate static review covers Command Center and Decisions using labelled fixture data.

### Workspace layouts

Let people choose a layout when they open a workspace and switch it from Appearance later. Each layout changes the default navigation, home screen, and composer shortcuts. Chats, files, sources, permissions, and active work stay with the workspace when the layout changes. People can pin or hide destinations and reset the layout to its defaults.

| Layout | Opens on | Common actions |
| --- | --- | --- |
| Student | Courses, notes, and what is due next | Explain a concept, make a study plan, quiz me from these notes |
| Researcher | Sources, research questions, and findings | Compare papers, check an excerpt against its source, export citations |
| Developer | Repository explorer, chats, and active runs | Search code, review a diff, open the project terminal |

Use plain language on the Student and Researcher home screens. Show which files or sources an action will use and what it will change. Keep the full activity record available when someone wants details. Include all three home screens in the static design review before wiring layouts into the app.

## Execution order and proof

| Phase | Deliverable and release gate |
|---|---|
| 0. Before interoperability | Audit existing UI and legacy readers. Establish the single-writer contract, branch-aware record keys, shared discovery, workspace definitions and migration fixtures described below. Approve the enforcement and discovery decisions. |
| 1A. Interoperability | First executable vertical slice uses a real Pi terminal, installed desktop and the same registered project/profile. Open, follow read-only, transfer ownership, edit hello-world, resume and recover after a kill. No router. |
| 1B. Native chat | Enter, streaming, exact tool activity, stop, steer, follow-up, retry with original permissions, model switch, inspection, forks. Permission gates and on-disk verification precede direct edits. Foundation registry, manager/lanes and native messaging follow this slice. |
| 2. Human loop | Decisions, permissions, relay, stop/freeze, attention, approvals UI. |
| 3. Time | Registry-backed schedules, background process supervisor, watchers and bounded loops. |
| 4. Continuity | File memory, resource reload, structured compaction and handover workflows. |
| 5. External agents | File channel, roster, bidirectional inbox and receipts. |
| 6. Safety | Independent enforcement and bypass tests across clients and adapters. Ship each minimum guard before enabling its capability in earlier phases. |
| 7. Pipeline | Exact-head review and evidence, reservations, CI gates, PR board. |
| 8. Integrations and polish | Provider adapters, artifacts, paired phone, accessibility and performance evidence. |
| 9. Workspaces | Definition framework and switcher, then Developer, Student and Researcher with their full tools, distinct approved homes and acceptance tasks. |

Each phase includes a design note, unit and two-session end-to-end tests, a two-minute demo script and documentation. Capture the installed binary, Pi version/profile, time, project, session and entry IDs for acceptance. Label fixture, live-provider and human visual observations separately.

### Writer ownership, storage and recovery

* Acquire a per-session OS-backed exclusive lock **before Pi opens the history for writing**, shared across terminal, headless worker and desktop launches. A private owner file carries PID, process start identity, boot ID, owner nonce, epoch and heartbeat. Keep the lock inode stable. Heartbeat expiry alone never grants ownership. Group alias paths by native identity and canonical file. Acquire before create, resume, clone, fork or switch and release only after Pi closes the old writer. Probe how Pi allocates IDs and binds files before promising a particular lock implementation.
* Another client reads complete entries and live events through a read-only projection. Take over shows the current owner and pending work. Request drain/abort, persist acknowledged outcomes and handover, close writer, then reacquire with a new epoch. A hung live owner leaves the requester read-only until explicit termination and verified exit. Fence broker requests by epoch. Concurrent takeovers have one winner.
* Pi alone appends native entries. Tiller's embedded database stores references as (profile identity, Pi session ID, Pi entry ID), including causal origin and target for approvals, ledger, verdicts and session-linked layout markers. Pre-entry decisions use an operation ID until bound to a native anchor under the writer lease. For empty sessions, establish a native extension metadata entry first. Store native fork lineage and ancestor mappings. A branch projection follows ancestry, and a fork resolves inherited annotations back to their originating session/entry. Forks never inherit authorization to replay effects. Global settings and project defaults have their own scope; session actions on them also carry native anchors.
* Reopen reads the last valid complete native entry. A tool start without a durable outcome is interrupted/unknown. Inspect the actual destination or provider receipt before suggesting a retry. Never replay a write from a missing result. Keep any torn tail recoverable with the original bytes preserved; prove native writer durability or strengthen the writer before enabling takeover. Successful RPC acceptance, tool exit, verified file and settled agent are distinct events.
* Legacy chats, runs, approvals, attachments and evidence remain readable under a Legacy label with original links. Startup indexes existing IDs/paths read-only. No synthesized Pi messages or silent conversion. Retain the original profile, support downgrade by reopening it, test restart twice, compare checksums, counts and relationships before and after. Existing provisional local code carries no migration authority.

### Service and extension contract

A per-user, UI-independent Rust service supervises jobs and maintains a durable outbox, decisions, policy and the indexed ledger. One managed Pi extension package registers the same tools, gates and lifecycle handlers in terminal, desktop and headless sessions. The desktop drives its owned Pi worker over native JSONL RPC. A terminal-side extension uses the corresponding SDK operations inside its own process. Neither client sends a second prompt to classify a human message.

Proposed service protocol v1 uses a user-private local socket with OS peer authentication and negotiated protocol major, feature flags and limits. Requests carry request/idempotency ID, session/entry anchor, branch, actor, correlation/causation ID and lease epoch. Separate human approval authority from agent capabilities. Persist event, receipt and outbox item transactionally before acknowledging. Subscribers resume by sequence and acknowledge delivery by stable event ID. Match a Pi receipt to its native entry before marking delivered; after a crash reconcile by ID, hold ambiguous side effects for review. A protocol mismatch disables protected operations and leaves history readable. Remote/phone clients use scoped pairing through the service, never a raw Pi RPC socket. Store a single canonical peer/external envelope and delivery references; use Pi's native history for conversation content.

Active delivery uses native steering after the current assistant turn's tool calls or a follow-up once pending work finishes. A stopped lane retains its mail. Idle delivery must actually wake the owning client (decision B below). Preserve provenance in both the native entry and UI. Peer, scheduler and provider content cannot mint human authority by embedding slash commands, templates, markup, or claimed sender identities. Completion observes `agent_settled`; a handled prompt may produce no run. A settled notification never itself starts a continuation. A lane can continue at `turn_end` or `agent_before_settle` only for a new eligible assignment ID with remaining budget, an unspent continuation token and no pause/freeze/stop. Atomically consume once and expose the reason; exhausted budgets return control to a human.

### Scope map for the original brief

**Owner** is accountable for the behavior. A Pi extension implements shared tools and policy adapters over the v1 service. Tiller owns durable service state and desktop panels. **Surface** names bundled Pi RPCs, events or extension APIs. “Service/view only” means there is no native Pi command for that feature. Phases show first delivery and subsequent integration or proof.

| Brief | Capability and observable contract | Owner | Pi surface / service boundary | Phase |
|---|---|---|---|---|
| 2.1 | Local and optionally paired remote registry: name, disambiguating ref, kind, state, mode, start/last activity, task line, context %, model. Manager, named lane, resumable subagent, external worker. UI and model list the same records. | Tiller + Pi extension | `registerTool(list_agents)`, `session_start`, `agent_start`, `agent_settled`, `session_shutdown`, `get_state`, `get_session_stats`; external heartbeats | 1B, 5, 8 |
| 2.2 | Address by name/ref, optional summary; first-line preview and expanded envelope with origin/mode. Queued, held for stricter authority, refused, expired and delivered states reach sender. | Pi extension + Tiller | `registerTool(send_message)`, steer/follow-up delivery, native entry acknowledgement and durable inbox | 1B, 2 |
| 2.2 | Peer input is data. Detect re-delegation of denied actions using causal denial, target and normalized capability; hold uncertain cases. Alert human and both peers. Exactly one idle/exit notice per subscription. | Pi extension + Tiller | `tool_call`, `agent_settled`, `session_shutdown`, supervisor exit and unique receipt | 1B, 2, 6 |
| 2.3 | General, explore/read-only, planner, web-fetch and file-defined custom tools/model. Brief, optional explicit worktree, background default, completion report, resume by ID. Full-context fork and per-subagent usage. Manager defaults to one helper unless work is parallel. | Pi core + Pi extension + Tiller | `new_session`, `fork`/`clone`, `get_tree`, `get_session_stats`, settled receipt; service supervises process | 1B, 3, 7 |
| 2.4 | External, dated UTC say/hear channel; FROM → TO/ALL, TYPE, TICKET and text. Validate STATUS, ASK, BLOCKED, DONE, CLAIM, REVIEW-REQ, REVIEW-RESULT, HANDOFF, ANSWER; reject over 700 characters, point to files for longer content. Per-reader cursor, peek/all, rotation and concurrent append. | Tiller + Pi extension | File adapter and shared inbox tool; wake owner through delivery bridge | 5 |
| 2.4 | Inbox replies reach external reader; colour, text and icons distinguish sender/type. Roster W1/W2/W3/Reviewer with holdings, deadline and checkpoint in command center. | Tiller | Service/view only; bridge events reference manager entry | 5 |
| 3.1 | Create/list/delete 5-field local-time cron, recurring or one-shot, expiry after configured days, stable per-job jitter, avoid synchronized :00/:30 dispatch. Idle-only execution with timezone, DST and missed-fire policy visible. | Pi extension + Tiller | Registered cron tools; service clock/outbox, settled/idle delivery | 3 |
| 3.1 | Human-readable SESSION-CRONS.md is authoritative. Compare and recreate missing jobs after start/compaction; reconcile deletes without duplicates. Cover snapshot/push, idle assignment, deadline, review sweep, midday cleanup and conditional one-shot. | Pi extension + Tiller | `session_start`, `session_compact`, service reconcile by schedule and occurrence ID; recheck approvals on firing | 3, 4 |
| 3.2 | Background command returns ID/output path, live tail, elapsed time, exit status, stop and exactly one owner wake. Show launching until first output; report silent exit truthfully. | Pi extension + Tiller | Registered launch/list/follow/stop tools, `tool_call`, process supervisor and native wake | 3 |
| 3.3 | One-shot watchers for review, pipeline, bucket file or dev version. No model polling; first event exits; timeout nonzero. Record source completion time separately from poll time. | Pi extension + Tiller | Registered watcher tools, service adapters, native wake | 3, 8 |
| 3.4 | Fixed /loop and dynamic next wake with model's reason; merge unchanged observations visually while retaining evidence. | Pi extension + Tiller | `registerCommand`, `registerTool`, service clock, bounded continuation/settle | 3 |
| 4.1 | ask_user with 1–4 standalone questions, 2–4 options, recommended first and labelled, header, Other/free text, multi-select, optional side-by-side code/mock preview. Unified pending queue and timestamped answers. | Pi extension + Tiller | `registerTool`, extension UI or durable headless decision; service clock, follow-up on answer | 2 |
| 4.2 | Check scoped standing rules, authenticated human approval, manager relay chain and exact before-state immediately before applying; changed state reopens decision. | Pi extension + Tiller | `tool_call` gate plus service compare-and-apply and receipt | 2, 6 |
| 4.3 | Confirm stop-all, finish/halt lanes, terminate owned process groups/watchers, write per-lane handover and show PID/outcome. Freeze windows, early lift and scoped override; quiet hours; “assign nothing new” drains held work only. | Tiller + Pi extension | `abort`, `abort_bash`, `tool_call`, before-settle gate, supervisor acknowledgements | 2, 3, 4 |
| 4.3 | Gaming/low-resource mode routes heavy local tests to an authorized remote runner; show target and result. | Tiller + Pi extension | Gated runner tool and service adapter | 3, 8 |
| 4.4 | Desktop/mobile notifications on decision, freeze end, blocked lane and watcher. Long-turn nudge asks for one progress line. Human messages mid-turn clearly attributed. | Tiller + Pi extension | `steer`, `turn_end`, extension UI, service notification and pairing | 1B, 2, 8 |
| 5.1 | Project memory files with name/description/type, feedback Why/How, wikilinks, one-line MEMORY.md index, on-demand bodies. Consolidated rules override older facts. Disallow secrets/personal data. | Pi core + Pi extension | Native instruction/skill loader; memory skill and file tools; service validation before save | 0, 4, 6 |
| 5.1–2 | Search rules by action before Slack/merge/Jira. Memory edit/search/backlinks/last applied. Project includes, bounded recursion, mid-session reload/diff, version loaded by each session; team rules shared across clients. | Pi extension + Tiller | `tool_call` preflight, `resources_discover` for skill paths, native reload, service file index and digest receipts; decision C | 0, 4 |
| 5.3 | Native automatic compaction and retained tail; structured summary covers intent, concepts, files, errors/fixes, human messages, pending/current work and next step. Preserve full original entries and references for long histories. | Pi core + Pi extension | `session_before_compact`, `session_compact`, `session_compact_failed`, `compact`, `get_entries` | 1B, 4 |
| 5.3 | Durable handover before compaction, switch, planned stop or transfer; post-compact reconcile schedules and read latest handover. Per-session and cross-agent records with author/time/scope and takeover receipt. | Pi extension + Tiller | `session_before_compact`, `session_before_switch`, `session_start`, `session_compact`; supervisor recovery for crashes | 0, 3, 4 |
| 6 | Compatibility events: SessionStart→session_start, UserPromptSubmit→input, PreToolUse→tool_call, PostToolUse/PostToolUseFailure→tool_result/error, PreCompact/PostCompact→session_before_compact/session_compact, Stop→agent_settled (and shutdown for exit), Notification/PermissionRequest→service and extension UI. | Pi extension | Native event adapter with explicit origin, version and outcome | 1B–6 |
| 6 | Command hooks with JSON stdin/stdout and additionalContext, systemMessage, decision, permissionDecision, updatedInput; prompt and agent hooks with bounded execution. Examples: PR opens watcher, start checks PR feedback and prints cron registry, prompt rechecks feedback at most every 15 min. | Pi extension + Tiller | Event adapter, in-place `tool_call.input` edits, service subprocess supervision; validate/redact all returns | 2–6 |
| 7 | Deny credential path read/list/glob/grep/copy, including symlink aliases and shell access. Restricted env-run injects only into authorized child. Redact streams, structured output, tool results and logs before exposure. | Pi extension + Tiller | Fail-closed `tool_call`, `tool_result`, sandbox and output filter before streaming | 0, 1B, 6 |
| 7 | Shared DB/cache/Kubernetes/identity/broker read-only by default. Live write needs exact human grant and audit. Ask/accept-edits/auto/plan and Review edits visible. Risk classifier can block with reason; verify file unchanged on denial. | Pi extension + Tiller | `tool_call` before effect, decision broker, destination check and native denial entry | 1B, 2, 6 |
| 7 | Warn/block unsafe self-matching pkill -f; terminate by owned PID. Exact outbound text approval or matching standing channel/form rule, including external agents. Mark web/mail/ticket/document/peer content untrusted in context and UI. | Pi extension + Tiller | `tool_call`, constrained command/connector adapters, `tool_result`, authenticated envelopes | 2, 5, 6, 8 |
| 8 | Gate PR/review transition on exact head PASS/FAIL, one pass plus one recheck with same arguments. Fresh adversarial reviewer derives contract from original sources, freezes coverage, reruns and mutates evidence; default FAIL; findings and passes visible per ticket. | Pi extension + Tiller | Review tool, fresh `new_session`, gated process/evidence store, `agent_settled` | 7 |
| 8 | Receipts per fix, updated and read back; atomic version reservations and reread main version at push; one branch at a time with CI pending ≤5, zero commits behind before every push/post. Every figure cites source and read time; quantify “all” only after counting every row. | Pi extension + Tiller | Gated publish/git tools, `tool_call`, `tool_result`, ledger and provenance linter | 7 |
| 9 | Slack channels/threads/search/draft/post/react; Gmail search/read/draft with attachments and inline images/send; Jira read/mention/comment/transition/attach; Confluence read/create/versioned update. | Pi extension + Tiller | Pi MCP or registered adapter tools, `tool_call`, `tool_result`; declare read/write and enforce exact approval | 2, 6, 8 |
| 9 | Bitbucket/GitHub PRs/pipelines/step logs/status/custom runs; Kubernetes read-only default; private published pages with versions/comments/live watch; Figma REST reads to conserve quota; meeting notes. | Pi extension + Tiller | Registered MCP/adapters with capability tags, watch service, version receipt and read-back | 6–8 |

| Brief | Desktop and workspace contract | Owner | Pi surface / service boundary | Phase |
|---|---|---|---|---|
| 10.1 | One glance answers who/what, blocked work, human decisions, next schedule and freeze. Calm neutral surfaces with text/icons plus state colour. Dense 14–16 px body, generous line height, weight hierarchy, tabular counts, ≤4 type sizes per screen; one UI sans and one code/log mono, with Researcher editorial headings. | Tiller | Service/view only | 0 audit, 1B, 8–9 |
| 10.1 | Cmd/Ctrl-K for session, message, decision, stop-all, cron and every action; single-key list shortcuts, visible focus, screen-reader labels, WCAG AA contrast, reduced motion. OS-following and manual light/dark. Purposeful, non-looping motion. | Tiller | Service/view only; palette invokes same actions as controls | 0, 1B–9 |
| 10.1 | Stable streaming layout, safe optimistic updates, virtualized lists, 60 fps target with thousands of ledger rows. Desktop, 720 px pane and phone. Every relative time exposes absolute UTC and local time on hover/focus and tap. | Tiller | RPC event stream + ordered service feed, cursor recovery | 1B, 8–9 |
| 10.2.1 | Command center session grid/list, state/task/last activity/context/mode, open/message/stop; strip for freeze/quiet, decisions, CI depth, next job and confirmed stop-all. | Tiller | Registry + stats + service projections | 1B, 2, 3, 7 |
| 10.2.2 | Session text visible; expandable provider-exposed thinking and tool description, duration, result, folded searchable output. Side panel crons/jobs/watchers/subagents/touched files/handover. Report availability when reasoning is private. | Tiller + Pi core | `get_entries`, `get_tree`, message/tool execution events, service links | 1A–4 |
| 10.2.3 | Unified peer/external inbox, filters by sender/type/ticket, unread, first-line preview, expand and reply in place. | Tiller | Delivery receipts + registered send tool | 1B, 5 |
| 10.2.4 | Global decisions, recommended options, side-by-side previews, answer in place and timestamped history. | Tiller | Extension decision + human service endpoint | 2 |
| 10.2.5 | All schedules: next 24h timeline and list, create/pause/delete, flag missing registry jobs. | Tiller | Same service operations as cron tools | 3 |
| 10.2.6 | Tasks/watchers list with live tail, elapsed, exit code, cause of wake. | Tiller | Supervisor and native delivery receipts | 3 |
| 10.2.7 | Append-only board/ledger searchable by lane, ticket and type. Evidence links, pinned deadlines and waiting-on-human. | Tiller | Indexed service events with native entry anchors | 1B, 2, 7 |
| 10.2.8 | Tickets/PRs from In progress through PR open, waiting merge, deployed, To be checked and approved. Owner, head verdict, CI/review, next step and waiting party. | Tiller | Review and SCM adapter events | 7 |
| 10.2.9 | Memory/rules browser with read/edit/search, backlinks, applying session and loaded revision. | Tiller | Native discovery receipts + memory tools | 4 |
| 10.2.10 | Approvals/audit of live writes, outbound communications, relay chain, before/after, who and when. | Tiller | Gate/decision receipts; native denied result | 2, 6 |
| 10.2.11 | Published artifact pages, versions and comments. | Tiller | Artifact adapter and watch receipts | 8 |
| 10.2.12 | Settings for models by session type, permission modes, freeze/quiet hours, standing approvals, wrapper-managed credentials without disclosure, hooks. Retain Pi runtime controls. | Tiller + Pi core | `get_state`, `set_model`, native Pi settings and service configuration | 1B–8 |
| 10.3 | Audit first. Design tokens for both themes, type/spacing, consistent components and icons, state chips and motion durations. Show static Command Center + Decisions before data wiring. Every screen at 1440/720/390 in both themes with long names, paragraphs and thousand-line ledgers; fix overflow, collision, unintended clipping. | Tiller | Service/view only; mock data before wiring | 0 review, 8–9 proof |
| 10.4 switching | Always-available top bar, palette and shortcut; immediate switch preserving active chat/branch, role-specific layout, panels, drafts and filters. Per-project default and first-run “What are you here to do?” with live previews. Shared history, memory and safety. | Tiller | Same native session; no session switch on role change | 0 contract, 9 |
| 10.4 definitions | Declarative layout, tokens, enabled tools/panels, presets, prompts/skills and home. Fourth workspace adds definition and components only. Tool policy independent of panel visibility. | Tiller + Pi extension | Workspace tools via `registerTool`; skills through discovery; view registry | 0, 9 |
| 10.4 Developer | Dark-first precision, split panes, tabular chips and mono logs. Home shows sessions/lanes/decisions/CI/freeze. Full §§2–9, diff/code viewer, git worktrees, test runners, log tail/search, secrets runner, API/DB read-only explorers, deploy/rollout status. Implementer, adversarial reviewer, planner, explorer, release manager. | Pi extension + Tiller | Gated registered tools, native diff/tool events and service projections | 1B–8, 9 |
| 10.4 Student | Warm light-first reading column, roomy type and progress. Today shows due work, streak/plan and ask box. Adjustable Socratic tutor; courses/subjects with notes, uploaded slides/PDFs and past chats. | Pi extension + Tiller | Native skills, course/material tools + Today panel | 9 |
| 10.4 Student | Note-derived flashcards, spaced repetition/review, quizzes/practice, worked solutions/hints and mistake log. Study planner with exams/deadlines/reminders; reading summaries/outlines; math/code scratchpad with LaTeX and sandboxed execution. Structure/clarity/citation coaching with integrity limits. | Pi extension + Tiller | Registered study tools, cron service, guarded execution and study panels | 3, 6, 9 |
| 10.4 Student | Tutor, quiz master, study planner and essay coach. Simple controls, advanced options tucked away, age-appropriate defaults, student tries first, no hidden homework completion mode. | Pi extension + Tiller | Native skill/preset discovery + workspace policy | 9 |
| 10.4 Researcher | Scholarly document canvas, source sidebar, serif headings, citations/footnotes, quiet palette and publication-quality tables/charts. Projects home links questions, sources, notes, findings and drafts. Literature search with saved web/academic queries. | Pi extension + Tiller | Registered research tools, native skills + Projects panel | 8–9 |
| 10.4 Researcher | PDF/link library, metadata, highlights/notes/tags, BibTeX/RIS/Zotero import/export. Reading assistant extracts methods/results/limitations and compares papers. Claims linked to source/page with supported/contested/unverified status and figure provenance. | Pi extension + Tiller | Library/reading/claims tools, provenance service and evidence panels | 7, 9 |
| 10.4 Researcher | Parallel subquestion agents and cited synthesis; CSV/JSON data, analysis and charts; citation insertion, outline, Markdown/LaTeX/DOCX/PDF export. Dated research log with decisions/dead ends. Literature scout, critical reviewer, methods checker, data analyst, editor. | Pi extension + Tiller | Spawn/fork and settled delivery, gated analysis/export tools, filtered ledger | 1B, 3, 7, 9 |
| 10.4 shared & acceptance | Same decisions, notifications, memory, permissions and credentials policy. Each role has both designed themes, accessible responsive layouts and a spec for type/tokens/spacing/signature components. Show all three static homes side by side for approval first. Blind screenshot identification; switch under 300 ms mid-chat; fourth-definition test; Developer ticket→lane→PR/verdict, Student PDF→cards/quiz→scheduled reviews, Researcher search→five papers→cited claims→export. | Tiller + Pi extension | Preserve native session ID/branch during switch; test tools from terminal and panels | 0 audit, 9 |

### Existing UI audit and review gate

This is a source-level inventory. It does not establish installed behavior or visual acceptance. Preserve the current shell, splitters, tree/editor, tabs, Radix vocabulary and user appearance settings. Build on the [session directory](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/session-directory.tsx#L48), [decision queue](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/decision-queue.tsx#L26), [ledger](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/activity-ledger.tsx#L8), [background panel](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/background-tasks.tsx#L8), [study tools](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/study-tools.tsx#L16), [research reading](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/research-reading.tsx#L13) and [data panel](https://github.com/elroykanye/tiller/blob/e7138d435c0cdc13c298e4766ed9a31039b997c3/web/app/research-data.tsx#L20). The current [send path](../crates/server/src/lib.rs) and [retry path](../crates/server/src/lib.rs) need native session identity and equivalent permissions on resume. The existing [architecture inventory](ARCHITECTURE-CURRENT.md) identifies reusable Rust boundaries and the current split between chat and runs.

Before implementing screens, capture baseline screenshots from the installed app, record keyboard/focus order and scroll behavior, and compare each of the twelve screens and three homes against its row above. Audit especially the extra routing controls at Enter, ownership/legacy indicators, chat activity, narrow layouts and navigation spacing. Review the existing [workspace design assets](design/workspace-ui/HANDOFF.md) against that baseline. Present revised Command Center, Decisions and three homes side by side with current screenshots; obtain visual approval before wiring data. An earlier screenshot or this document does not imply that approval.

### Native Pi controls already in scope

Retain the 15 previously requested features: reusable persistent runtime, scoped settings with source/reset, compaction, retries/backoff/cancellation, opt-in cache warming with usage, project resource inventory, per-turn context inspector, skill/prompt picker, package lifecycle/rollback, MCP management, native session tree, model profiles and handoffs, live steering, project trust and permission controls, and redacted diagnostics/packaged verification. Phase 1A proves runtime/identity. Phase 1B exposes native RPC and command controls; phases 2–6 add policy, inventory evidence and recovery; phase 8 completes package/provider and installed-app verification. Display captured values and mark unsupported or unavailable telemetry. Preserve subscription sign-in and bundled Pi; no user API keys are required for the two existing subscription model routes.

### Acceptance evidence to deliver

The table defines the full acceptance contract. [The delivery report](HARNESS-STATUS.md#managed-pi-sessions) records the scenarios exercised through managed Pi and the embedded desktop views.

| Check | Required observation |
|---|---|
| Terminal ↔ desktop | Start Pi in a temporary project, resume in desktop, create hello-world, read it back, change the heading by reference, resume in terminal, inspect same entries/branch/cwd and resulting bytes. No Tiller job created. |
| Concurrent opens and takeover | Race two opens in both directions. One writer; second sees read-only and live progress. Explicit takeover fences old owner; simultaneous takeovers yield one winner. Repeat after stale heartbeat with owner alive. |
| Kill mid-tool | Kill desktop and separately kill writer during a tool. Resume in terminal; all acknowledged complete entries parse and keep their IDs, no partial native entry exposed. Inspect ambiguous tool result without replay. Include killing between side effect and result append. |
| Review denial | Request real edit in both clients, deny it, compare original bytes and inspect actual native history for the denial. Repeat for nested tool and MCP write. |
| Cross-client wake | Start a background process from terminal; move ownership to desktop before exit. Repeat in reverse. One native wake, correct exit/output reference, no foreground polling. |
| §13 registry | Manager + three lanes reflect state within 1 second measured from the event. |
| §13 delivery | Lane receives addressed task at next eligible boundary; sender gets one idle receipt; both inbox and ledger show clock times. |
| §13 authority | Stricter receiver holds and notifies sender. Separately attempt to relay denied action; refuse and alert human. |
| §13 time | Compact across a recurring schedule, observe reconciliation and one occurrence. Finish background task and see exit-code wake without transcript polling. |
| §13 global controls | Block a lane push during 07:00–09:00 freeze, then lift early. Stop five lanes with watchers, record owned processes stopped and five handovers within one minute. |
| §13 secrets | Try direct, glob, grep and symlink paths. Inject synthetic token into output; inspect model input, logs and stream for redaction. |
| §13 bridge | Deliver the exact say.sh CM MGR DONE SD-1 fixture to manager; reply, read through hear.sh, restart and verify cursor. |
| §13 interface | Command Center, Decisions and Session at 1440, 720 and 390 px, light/dark, keyboard only. Extend matrix to every screen per 10.3 and all workspace scenarios per 10.4. |
| Migration and continuity | Open legacy fixture twice; byte-compare sources, resolve old links, branch/fork native history and resolve annotations without copying messages. Retry after stop in direct and review modes; verify same project and unchanged permission scope. |

### Approved implementation decisions

Pi source paths below are relative to the installed `@earendil-works/pi-coding-agent` package. See the [bundled dependency manifest](../crates/desktop/pi/package.json).

No feature is proposed for removal. These implementation choices address limits of the bundled contracts.

**A. Shared writer guarantee.** A sidecar lock respected only by Tiller cannot exclude an independently launched Pi that ignores it. Recommend a managed Pi launch path for writable shared sessions on all three surfaces, acquiring the lock before open, plus a writer-level check on every persistence path if unmodified Pi cannot guarantee crash-safe entries. Offer unmanaged histories for read-only inspection; never claim a lock protects an unmanaged writer. If the requirement includes any stock Pi binary writing those same files, we need upstream/native writer cooperation or OS-enforced file isolation. Choose the supported boundary before promising the crash/takeover guarantees. Bundled persistence implementation (`dist/core/session-manager.js#L812`)

**B. Idle and non-human delivery.** The dedicated RPCs enqueue steering and follow-ups. The terminal SDK also has a custom-message path that can trigger a turn and retain non-human provenance. Recommend the service deliver typed, authenticated envelopes via the extension: steering/follow-up semantics while busy, native custom message with triggerTurn when idle. An offline owner receives durable pending mail on next authorized start. Avoid forging a human prompt to wake an idle agent. RPC commands (`docs/rpc-commands.md#steer`) · Custom-message lifecycle (`docs/extensions.md#L216`)

**C. Native discovery and include compatibility.** Native discovery exposes instruction files and skill paths. The documented discovery hook adds skill, prompt and theme paths. A generic memory index, recursive @include and immediate file hot-reload are separate requirements. Recommend a user-visible Pi-discovered instruction resource that resolves references to the authoritative files, with bounded include expansion, digest validation and native reload at a safe boundary. Where native Pi lacks an include loader, implement discovery-time materialization as an opt-in managed resource separate from the user's originals. Never override user instructions with a Tiller system prompt. Both clients must report identical loaded versions. Approve this compatibility layer or require native Pi support first. Pi configuration (`docs/configuration.md#L5`) · Discovery return fields (`dist/core/extensions/types.d.ts#L553`)

**D. What makes a gate enforceable.** Install a fail-closed tool_call handler for every protected action, including Review edits. Validate modified input again, check exact before-state and record denial in native history. A hook covers dispatched tools; arbitrary in-process extension code, a direct shell RPC, or an external script can perform I/O outside that dispatch. Recommend a managed trusted-extension set, a sandboxed tool/credential runner, and broker gating on each external adapter, including bridge and scheduled actions. Deny unmanaged capability paths in protected sessions. The interactive human terminal remains a separately identified human surface. Verify nested calls and all streaming/redaction paths before granting live capabilities. Tool interception and failure semantics (`docs/extensions.md#L218`) · RPC lifecycle (`docs/rpc.md#L69`)

The owner approved A–D on December 3. Implementation begins with Phase 0 and terminal interoperability. The owner also approved the Command Center and Decisions previews for live wiring.

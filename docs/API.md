# Tiller API

The desktop sends requests directly to the Rust router. A normal desktop launch does not start an HTTP listener. The optional [standalone runner](../crates/server/src/main.rs) exposes a subset on loopback. The [router](../crates/server/src/lib.rs) registers additional [desktop services](#desktop-services) when the host supplies Pi and the desktop origin.

## Read a workspace snapshot

In a development checkout with the [source prerequisites](DEVELOPMENT.md#local-setup), start the runner with a new state directory. An existing directory can contain queued work that starts when the runner opens. Keep this service local and use fictional data.

```sh
profile_root=$(mktemp -d) && WORKBENCH_ROOT="$profile_root" cargo run --locked -p tiller-server
```

Wait for `Tiller runner listening on http://127.0.0.1:8791`. From another terminal, request the initial state with curl.

```sh
curl --fail --silent --show-error \
  -H 'Origin: http://127.0.0.1:8790' \
  -H 'Content-Type: application/json' \
  --data '{}' http://127.0.0.1:8791/api/workspace/changes
```

Expect a `snapshot` with `projects`, `chats` and `runs`, plus a `cursor`. On the next request pass the entire returned cursor in the JSON body and set `wait_ms` to at most 12000. Apply `changes` in order. If the runner restarts or the cursor falls behind retained history, replace the local copy with the new snapshot. See the [change feed](../crates/server/src/workspace_sync.rs) for the edit format.

Stop the runner with Ctrl+C. The directory in `$profile_root` contains a `runtime/` profile. Remove this disposable profile after the runner exits. Do not share it or start two runners on one profile. Embedding hosts call `Runner::start_queued().await` from their Tokio runtime to resume waiting runs.

## Route reference

These tables cover selected requests. Replace braces with IDs returned by the service. A registered route may still require a provider, project or signed-in account. For writes, send JSON and the configured browser origin. For a local Next.js client, use `npm run dev --prefix web -- --port 8790` and open `http://127.0.0.1:8790` so the [development proxy](../web/next.config.ts) and the runner agree on the origin.

Model selectors for legacy GPT and Claude operations accept `GPT` or `Claude`. Run modes are `Build`, `Plan` and `Review`.

## Workspace and connections

| Method and path | Request or response |
| --- | --- |
| `GET /api/state` | Projects, chats, runs, and retained evidence |
| `GET /api/settings/pi/models` | Pi RPC's available models. `gpt` and `claude` retain subscription-specific IDs; `available` includes sanitized model metadata for all configured providers. |
| `GET /api/settings/pi/chat-model/{provider}` | Returns the Pi-available chat model, its configured `requested_model`, optional `fallback_from`, reported context, and `unavailable_reason` if no model can be verified. |
| `POST /api/workspace/changes` | Send the previous response’s `cursor` and optional `wait_ms` up to 12,000. Returns a current cursor with a full `snapshot` or ordered `changes`. Omit the cursor to request a snapshot. |
| `GET /api/integrations` | Connection status for supported services |
| `POST /api/integrations/{tool}` | `start` browser authorization, `list` read-only items, or `disconnect` a service |
| `GET /api/connections` | Subscription readiness |
| `POST /api/connect/{provider}` | Starts provider sign-in |
| `GET /api/connect/{provider}` | Polls sign-in, including the provider authorization URL when available |

## Project files and verification

| Method and path | Request or response |
| --- | --- |
| `POST /api/projects/{id}` | `rename` with `name`, `relocate` with `path`, `archive` with `archived`, `move` with `direction`, or `routing` with a `routing` object containing `switch_on_limit` and optional `token_budget` |
| `POST /api/projects` | Register or update a Git `path` with optional `check`, `verification_setup`, and `verification_runtimes` version pins. |
| `POST /api/verification/preflight` | Local Git `path`, optional `revision`, and optional `command`. Returns the resolved commit, sandbox and runtime readiness, and matching presets. |
| `GET /api/projects/{id}/git` | Current branch, commit, branches, and working-folder changes |
| `GET /api/projects/{id}/search` | `query` and optional `path` substring filter. Returns matching lines in browsable text files. |
| `GET /api/projects/{id}/files` | Lists up to 4,000 paths with `truncated` and `incomplete` flags. Use the folder tree for complete browsing. Pass `path` to preview a file and optional `run_id` to use the run's checkout. |
| `GET /api/projects/{id}/reference` | Previews a working-project text excerpt by `path` and optional `start_line` and `end_line`. Returns an excerpt version for submission. |
| `POST /api/projects/{id}/reference` | Confirm a previewed PDF excerpt with its `path`, `start_line`, `end_line`, and `version`. |
| `GET /api/projects/{id}/editor` | Opens a UTF-8 project file by `path` and returns its version for saving. |
| `POST /api/projects/{id}/editor` | Saves `path`, `version`, and `text` to the working project when the file version matches. |
| `GET /api/projects/{id}/image` | Image data for `path`, with optional `run_id` to use the run's checkout. |
| `POST /api/projects/{id}/terminal` | Run a read-only `command` in the working project |

## Chats and recovery

A stop request can return before cleanup finishes. Refresh the chat before enabling another attempt. If a delivery is uncertain, inspect the saved attempt and its effects before continuing. Continuing without replay lets you send a new message without repeating the previous request.

| Method and path | Request or response |
| --- | --- |
| `POST /api/chats/{id}` | `rename` with `title`, `pin` with `pinned`, `archive` with `archived`, `mode` with `allow_all`, `allow_edits`, or `plan_first`, or `model` with `provider` (`GPT` or `Claude`) and a Pi-listed `model_id`. Model changes apply on the next turn; mode changes apply to subsequent Pi tool calls, including during a turn. Team model and lane mode changes use team or lane settings; older lanes may also report their `ask_edits` policy. |
| `POST /api/chats` | Optional `project_id`, `model` and Pi-listed `model_id`. With managed Pi available, omitting the project starts a chat without a project. |
| `POST /api/chats/{id}/project` | Attach an idle independent chat to an open `project_id`. Returns `chatId`, `sourceChatId`, and `forked`; Pi forks existing history into the project and retains the original chat. Read the linked history through the native project session endpoint. |
| `POST /api/chats/{id}/messages` | `text`, `chat_model`, `run_model`, `auto`, `manual`, optional `mode`, `review_model`, project file `references`, and an optional `request_id` with 32 hex digits for idempotent submissions |
| `POST /api/chats/{id}/context/preview` | Preview the text Tiller will pass to Pi for `text`, `model`, and optional `references`. Pass the returned `version` as `context_version` with `auto: false` and `manual: false` when sending the reviewed draft. |
| `POST /api/chats/{id}/context/trim` | Start a fresh chat session and `keep` up to 16 recent eligible messages as seed context. The chat transcript stays visible. |
| `GET /api/chats/{id}/live` | Read the live reply, steering availability, and the scheduled agent retry, if present |
| `POST /api/chats/{id}/live-input` | Send `steer`, `follow_up`, or `abort_retry`. Pass the scheduled `retry_id` to bind a cancellation to that attempt. Success confirms the Pi queue or cancellation event. |
| `POST /api/chats/{id}/reply` | Use `action: "stop"` to interrupt a reply. For `retry`, supply `model` and bind `expected_retry_identity` to the displayed attempt. For `continue_without_replay`, supply `expected_dispatch_id` from the pending attempt. |
| `POST /api/chats/{id}/messages/{index}` | `save` with `saved` or `branch` from a zero-based model reply index |

## Runs and handoff

| Method and path | Request or response |
| --- | --- |
| `POST /api/runs/{id}` | `action` of pause, resume, or cancel. Resume accepts a `model`. |
| `POST /api/runs` | `task`, `model`, optional `model_id`, `project` and `permission`. With a project, starts a project run; without one, starts a managed Pi chat and returns `chatId` with `runId: null`. No project files are created. |
| `POST /api/projects/{id}/runs` | `task`, `model`, optional Pi `model_id`, work `mode`, `review_model`, `base_revision`, and `permission` (`allow_all`, `allow_edits`, or `plan_first`). Supplying `permission` or `model_id` binds a managed Pi chat and direct project delivery; the response reports the selected model and applied permission. |
| `GET /api/projects/{id}/runs/{run}/conversation` | Returns the recorded run mode, starting `baseBranch` and `baseRevision` when known, messages and a verified Pi session mapping. In the desktop service, `nativeEvents` and `nativeUnresolved` contain Pi tool events when available; `nativeEventsError` explains when they cannot be read. |
| `GET /api/runs/{id}/evidence` | Exports the run record as versioned JSON, including its measured phases, failures, checks, and patch. |
| `POST /api/projects/{id}/runs/preview` | Prepare the first input from the task, model, mode, and current project revision. Use the returned `version` as `preview_version` when creating the reviewed run. |
| `GET /api/runs/{id}/live-retry` | Read the active run’s scheduled agent retry, including its reason and next attempt time |
| `POST /api/runs/{id}/live-retry` | Cancel an active run’s scheduled agent retry by `retry_id` |
| `POST /api/runs/{id}/approve` | Approve a completed Plan with `plan`, a build `model`, and an optional `review_model` |
| `POST /api/runs/{id}/instructions` | Queue `text` for the next model turn in an active or paused run |
| `POST /api/runs/{id}/terminal` | Isolated `command` for a paused or finished run |
| `GET /api/runs/{id}/changes` | Proposed or delivered files, or the Git patch for a selected `path` |
| `GET /api/runs/{id}/handoff` | Agent working directory, project path, proposed files, verified outputs, and recorded checks. `workspace_run` identifies runs started in the working project. |
| `GET /api/runs/{id}/checkout` | Checkout location, allocated disk bytes when available, and available storage actions |
| `POST /api/runs/{id}/checkout` | Preserve or restore a settled checkout. Deletion uses `action: "delete", confirm: true` and requires a preserved, completed or cancelled run. |
| `POST /api/runs/{id}/changes` | Apply and verify the saved output with `all: true`, `destination`, and the handoff’s `manifest_version`. For selected files, pass a `reviewed` object mapping paths to diff versions. |
| `POST /api/runs/{id}/revise` | Send `feedback` and a `model` to a run that is ready and still awaiting application. |

## Desktop services

These require the embedded desktop router. See the [teams contract](TEAMS-API.md) for revision checks, command retries and approval rules.

| Method and path | Request or response |
| --- | --- |
| `GET /api/v1/projects/{id}/teams` | Desktop team snapshot. `channel` includes Pi-linked completed assistant/error entries and, while text arrives, transient entries with `streaming: true`, a stable live `id` and `sessionId`, increasing `sequence`, and null `entryId`. Poll the snapshot for live updates; the final Pi-linked entry replaces the transient item. `modelCatalogError` explains unavailable starter choices. Team `capacity.limit` is null because lanes have no team-wide concurrency limit; each Pi session still has a single writer. |
| Team `limits.managerCheckSeconds` | Sets the manager's periodic check interval from 30 to 86,400 seconds; the default is 300. The `idle` standing job enables checks while there is work to follow up on. Pending checks resume after restart, and consumed timer spool files are pruned. |
| Pi `team_plan` task | A task can include `sourceRef`, `acceptanceCriteria`, `definitionOfDone`, and an RFC 3339 `deadline`. The lane receives those values with its project, working folder and verified Git branch; missing details remain empty. A deadline triggers a manager request for a status update. |
| `POST /api/v1/projects/{id}/teams/commands` | Team commands carry `requestId`, `teamId`, `revision`, and `command`. A new team's spec may use `source: {"kind":"conversation"}`: the manager starts without a goal form, and its plans start immediately unless the manager is in Plan mode. Plans proposed in Plan mode require `approve_plan`; existing work can continue while a new proposal waits. Each lane may specify an open `projectId`; its Pi session runs in that project or its worktree. `create` may include `managerSession`, and `add_lane` may include `chatSession`, to adopt an idle independent Pi chat in the selected project while keeping its history. Existing goal, Jira, and picked-task teams retain their prior planning behavior. |
| `GET /api/workspace/backup/coverage` | Desktop-only description of the v1 backup format, included and excluded data, and size limit. |
| `GET /api/activity` | Read up to 100 journal entries, newest first. Filter by `project`, `chat`, `entity` or `q`. Pass the returned `before` cursor for the next page. The response also includes pending human decisions and worker deadlines for the requested scope. |
| `GET /api/schedules/timeline` | Read due and overdue prompts across active chats for the next 24 hours. Events include the owning chat, schedule ID, due time in Unix milliseconds and a prompt excerpt. A `truncated` flag marks results beyond the first 500. Registry diagnostics identify orphaned cursors. |
| `GET /api/projects/{id}/pull-checks/{number}` | Inspect the open project's GitHub pull request. Returns the exact head SHA, checks, submitted reviews with commit IDs and timestamps, and remaining user or team review requests. Requires a connected GitHub account. |
| `GET /api/chats/{id}/background` | Desktop session tasks owned by this chat, including project folder, status, elapsed time and output path. |
| `POST /api/chats/{id}/background` | Desktop actions: `start` with `command`, or `stop` / `output` with `task_id`. Output returns `text` and `truncated` for the last 16 KiB. Completion enters the workspace change feed as a chat turn keyed by `background:<task_id>`. |
| `GET /api/chats/{id}/image-reference` | In the desktop app, open a saved approved image by `version`. |
| `POST /api/chats/{id}/context/compact` | Start native Pi compaction for the saved project session and record the summary and available token figures in the chat |
| `POST /api/chats/{id}/context/history` | Read the native session tree, cache usage and current compaction checkpoint, or label and fork a checkpoint. A tree request accepts `retained_offset` to page through retained messages. |
| `GET /api/projects/{id}/pi/cache` | Read the project’s latest Pi worker cache decision, refresh activity and reported refresh tokens |
| `GET /api/settings/pi/diagnostics` | Redacted Pi readiness and aggregate information from the latest resource inventory |
| `GET /api/projects/{id}/pi/resources` | Project Pi trust decision and observed runtime resource inventory |
| `POST /api/projects/{id}/pi/resources/preview` | Bounded text preview of a reported skill or prompt |
| `POST /api/projects/{id}/pi/packages` | List declarations or change a project package using `install`, `remove`, `set_enabled`, `update`, `change_version`, or `rollback` |

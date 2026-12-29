# Teams API v1

These routes belong to the [desktop service](API.md#desktop-services). The board, lane inspector, wizard and channel share one project snapshot. The wire types are in [teams-api.ts](../web/lib/teams-api.ts). Coordinates, open panels, wizard progress and drag state belong to the frontend. One Pi session owns each lane's conversation. Tiller owns the scheduling and policy records.

## Endpoints

| Method and route | Meaning |
| --- | --- |
| GET /api/v1/projects/{project}/teams | Return Snapshot, including the committed event cursor and team templates. |
| POST /api/v1/projects/{project}/teams/commands | Accept CommandRequest from the local desktop, return Receipt after the state transition is durable. |
| GET /api/v1/projects/{project}/teams/events?after={cursor} | Return EventPage in sequence order. Refetch the snapshot after events, or when reset is true. An empty page keeps the caller's cursor. |

Use a fresh requestId per human intent and reuse it on retries. Creation has null teamId and revision. Other commands require the team ID and last observed revision. A repeated identical request returns its original receipt. A different payload with the same key or a stale revision returns 409. Missing project, team, lane or task returns 404. Invalid commands return 400 and prohibited operations return 403. Failures have an error string. A request ID, inbox item, and approval belong to their originating project.

## Example of a command retry

Suppose the operator pauses a fictional team at revision 7. The desktop sends this body to `POST /api/v1/projects/{project}/teams/commands` using the project, team ID and revision from the same snapshot.

```json
{
  "requestId": "4654486be4c547eda47a1d39890ae9b1",
  "teamId": "demo-team",
  "revision": 7,
  "command": { "kind": "pause_team" }
}
```

If the connection drops before the receipt arrives, resend the same body. A fresh request ID would describe another command. On a revision conflict, reload the snapshot and let the operator decide whether to pause the updated team. An acknowledged pause can still leave a running turn finishing its current step.

## UI requests

- Wizard and empty board: list templates, collect a TeamSpec, then create. For a conversation source, a manager outside Plan mode can start work immediately. When approval is required, show the proposed plan and submit `approve_plan` against its revision.
- Board and rail: display Team, Lane, Task and Budget from a single snapshot. Distinguish queued work from an active writer. Show pausing until the running turn acknowledges its boundary. Tasks stay attributable to their original history across lane moves. Both menu moves and drag-and-drop submit move_task.
- Lane inspector: edit name, scope, environment, exact model or permission, toggle status, set deadlines and token caps. Stop now requires explicit confirmation. Handover and stop preserves a checkpoint. Remove becomes available only after work is quiescent.
- Team controls: pause/resume, stop a specific provider, stop all lanes in this team, save as template, handover or delete. Show the affected team before confirmation. A team deletion preserves task evidence.
- Inbox: present pending Ask decisions, what was tried, the recommended option and the exact proposed action. Bind answers to itemId and a supplied choiceId. Prior approval does not transfer to changed content.
- Channel: resolve recipients to IDs. Mentioning @Name selects a lane; a name is not an identity or permission grant. Show manager, lane and service updates with timestamps. Display overdue status from deadlines in the configured timezone.
- Runtime: report real provider usage in raw tokens; flag estimates. Smaller-model fallback requires a configured exact model. Unavailable providers or execution environments surface a reason; a Docker lane must not silently execute on the host.

## Engine requirements

Slot ownership, budget exhaustion, plan approval and permissions are enforced when the service dispatches an effect. Session ownership and task ownership are independent. A coordinator may not grant authority by putting a command in channel text. Live writes and messages to people require a specific human decision or a denial. Credential-file reads are always denied. The opposite-vendor selector resolves against the author being reviewed. Tickets and external effects retain provenance and request identity through retries and restart.

C1–C7 cover creation and plan approval. C8–C10 cover controls and reassignment. C11–C12 cover inbox and channel. C13–C15 cover dispatch, budgets, refill and overdue work. C16–C17 distinguish prototype fixtures from real provider and process evidence. The API contract is a client target; it does not assert that these runtime flows have passed acceptance.

## Task and review fields

| UI surface | Source and behavior |
| --- | --- |
| 1. Task changes | On native settlement, `task.changes` gives added and removed lines across verified Pi file edits during this assignment, plus the distinct path count. Repeated edits can count the same line twice. `task.branch` is the Git branch observed at settlement. Detached HEAD, missing evidence and older tasks can have null or absent fields. Show the measure as “Applied edits.” |
| 2. Ready for review | A lane can report `ready_for_review` via `team_finish`. It becomes the task state only after Pi settles. Send `review_task` with the task ID and `accepted` boolean. Pass the displayed checkpoint’s `entryId` to reject a stale review. An optional `note` on a return travels with the next assignment. Accept completes the task, and return queues it for another pass. `task.reviews` retains the decision, Pi entry, lane and Git commit recorded at settlement, including when later work replaces the current checkpoint. Neither action merges a Git branch. |
| 3. Task progress | `task.progress` records the latest assignment or settlement summary. It remains available after the lane takes another task. Use `task` events to refresh the snapshot. Older tasks may have no progress line. |
| 4. Conversation | Read `GET /api/v1/projects/{session.projectId}/sessions/{session.id}` for native entries, tool calls, results, and verified edit details. A verified patch is included for team edits up to 64 KiB. Poll with `?revision=...` for owner and prompt changes. A worktree lane uses its own session project ID. Team plans come from `team.plan` with proposed tasks. Submit `approve_plan` with its revision. |
| 5. Decision time and edit preview | `InboxItem.at` is the creation timestamp for new team decisions. For the “Apply edit” card, `snapshot.pendingEdits` supplies the exact pending diff, native entry, timestamp and epoch. Post `EditAnswer` to `/api/v1/projects/{projectId}/sessions/{sessionId}/edits/{id}`. The writer checks the file again before applying. Poll for native edit prompts independently of the team event cursor. |
| 6. Solo tasks | `snapshot.soloTasks` projects real project runs with their chat IDs and native run status. Create one through `POST /api/projects/{project}/runs` with task text and model. `archivedTasks` preserves read-only tasks from deleted teams. Neither consumes a team slot. |
| 7. Money | Omit money from the UI. Subscription token usage does not establish a billed amount. Use the daily raw-token budget and estimate flag. |

A command receipt confirms the state transition. To verify an edit, follow the checkpoint to the session and compare its recorded changes with the resulting files.

If a manager receives the planning request and exits without submitting a proposal, the team channel records the failure. Send `retry_plan` to issue a fresh planning request. The server rejects proposals from superseded turns. Pausing a team during planning and resuming it returns it to planning.

An addressed message reserves its lane for delivery. To count active lanes, include those with a task ID or a `mailSlot`. The reservation lasts until native settlement or loss of that writer’s lease. Manager notifications do not consume a lane slot.

## Docker lanes

The lane editor can request `GET /api/v1/projects/{project}/docker-images`. Show the local image tag and store its full image ID in `LaneSpec.dockerImage`. Docker must be available through the local Unix socket. An unavailable daemon or image returns a diagnostic. Images require a POSIX shell and tar, and must have no declared persistent volumes.

Pi and subscription sign-in run on the host. A Docker lane owns a Git branch and worktree for persistent file edits. Each shell command receives a filtered snapshot in a disposable container using the selected image, without a host workspace mount, network access, or account credentials. Command output goes back to Pi. To keep an edit, the lane uses Pi’s file tools in the worktree.

The team’s command rule applies at dispatch. With Ask, the lane uses `team_decide` with the exact command. The decision card includes the working folder, image ID and command. Approval can be consumed once by the same task and lane. The inspector can link `consumedEntryId` to the Pi entry. Check Docker execution and provider sign-in separately.

Folder and worktree lanes use Tiller’s local project command sandbox. Their command prompts follow the same Ask, Manager and Never rules. A null image in an approved command identifies the local sandbox. The grant remains bound to the displayed command, task, lane and working directory.

A team snapshot exposes `capacity.occupied` and `capacity.limit`. The limit is null. Legacy `limits.slots` values no longer cap concurrent lanes. Each Pi session still has a single writer. Explicit lane assignments take precedence over unassigned backlog work.

Removing an idle lane returns its queued tasks to the backlog and expires its pending decisions. Historical reviews and messages retain their IDs, and `removedLanes` supplies the former name and session. Returning a reviewed task whose lane was removed puts it in the backlog.

After an assignment settles, its checkpoint identifies the source Pi session, claim, entry and working directory. The next assigned lane can use `team_handover` to inspect verified edits from that turn, including paginated patch text when captured. This tool reads the original history and grants no access to other folders.

## Budget changes and interactive turns

Changing a team's time zone recalculates the current local day's token count from timestamped Pi usage receipts. Changing a limit applies to the next dispatch and provider request. The service preserves an operator pause. Resuming a team leaves any individually exhausted lanes paused.

The Pi writer checks the team budget before each provider request. A chat turn also reserves its lane, including when started from the terminal. An in-flight provider request may still return billable usage after a limit changes. The manager and lane counts use the usage Pi reports.

Changing an idle lane’s environment keeps its lane ID, task assignments and token budget. The next Pi session opens in the new working directory. Use the lane ID to address team messages and the session ID to open a conversation. The lane inspector can list earlier conversations from `previousSessions`. Each retains its original working directory and Pi history. A running assignment or occupied message slot must finish or hand over before the environment can change.

## Conversation controls

| Request | API and rendering |
| --- | --- |
| 8. Tools and approvals | The conversation supplies `unresolved` tool calls on the current branch, `owner.active_tools` from the live writer, `approvals` for edit review, `held` mail, and `live_inputs` receipts. Command decisions use the team inbox. A revision poll omits unchanged history, unresolved calls and input receipts. Retain those fields until replaced. |
| 9. Send, steer, queue and stop | POST `/api/v1/projects/{pid}/sessions/{id}/input` with a `SessionInput`. Use a stable 32-character lowercase hex request ID per submission. Send starts a desktop turn. Steer and follow_up address the current desktop turn and return a conflict if it cannot accept the instruction. Esc posts the observed writer epoch to `/stop` under the same session URL. A successful stop request is acknowledged before Pi settles. Poll the conversation for state and lease ownership. |
| 10. Context usage | Read `context.tokens`, `window`, `percent` and `model`. A live measurement comes from Pi's context API. After the writer exits, the last settled sample carries its timestamp and source. Display unknown values as unavailable. |

For a live conversation response use `NativeSessionInspection`. The broader `NativeConversation` type also describes existing histories and the empty state before inspection. Tool call entries include Pi’s `calls[].call`; a tool result’s `toolCallId` identifies the matching call even when multiple reads of the same path finish out of order. Cross-session entries expose the source session and source entry IDs for navigation.

## Connectors and pull requests

For Jira issue creation, `POST /api/v1/projects/{pid}/teams/jira-create-options` accepts a connected Jira Cloud site and project key. Select an issue type from the first page, then send its ID to discover required fields and allowed values. Use `nextStartAt` for later pages. The Pi tool `team_jira_options` reads the same metadata. A `jira_create` draft includes the site, project, issue type, summary, description and additional fields. The confirmed outbox receipt supplies the issue key and browse URL.

Team connector drafts appear in `snapshot.pendingOutbound`. Display the destination, exact message, account state, attachment digests, session and task, alongside what the agent tried and recommends. Approve or decline through `POST /api/chats/{sessionId}/outbox` with `{"action":"approve","id":"…"}` or `{"action":"decline","id":"…"}`. Read the resulting outbox status for the delivery receipt. A provider failure after dispatch requires reconciliation. The team live-write rule requires individual approval even for bare PR links.

The task’s **Open PR** control uses `POST /api/v1/projects/{pid}/teams/{teamId}/tasks/{taskId}/pull`. Send a `TeamPullRequest` with the displayed checkpoint entry and ticket. Check the target first. Show the returned repository, branches, commits, queue status and verdict. On the operator’s push or open action, pass the five `ReleaseBranch` fields from that check. Both actions require the checkpoint’s branch and commit, a clean checkout and a passing verdict for that ticket. Opening creates a draft PR. A changed team policy, task checkpoint or remote target can invalidate a previously displayed check.

For an operator merge, request the check with `for_merge: true` so the team’s merge authority applies independently of its PR-creation rule. Show the independent reviewer session and entry, the passing ticket verdict, and the source and target commits. Submit `action: "merge"` with the pull number and inspected branch fields. A successful response contains the GitHub merge commit. GitHub performs its own final head check and enforces repository rules. Repositories requiring a merge queue use GitHub’s queue workflow.

The manager’s `team_pull` tool uses the same checkpoint checks as the operator. With **Ask me**, the inbox includes `pullInput` with the exact repository, refs and commits, plus the title and body for an open request or the PR number for a merge. The usual `answer` command approves or denies it. Approval sends the saved action ID back to the manager. With **Manager**, the operation can proceed directly. Inspect `team.pullActions` for its receipt. An operation interrupted during dispatch stays marked `dispatching`; inspect the remote repository to reconcile it. The engine never automatically resends a claimed operation.

An operator can reconsider a denied or expired pull proposal with `reopen_pull` and its action ID. Tiller checks the original task checkpoint and current policy again. With Ask me, it creates a new decision and keeps the old answer visible. With Manager authority, it notifies the manager to continue the saved action. An operation already sent to GitHub is ineligible for this command.

## Desktop acceptance checklist

Use a disposable project. Record the installed build and which provider or fixture handled each check. These scenarios describe expected behavior. Record the result separately.

| Contract | What to verify in the combined app |
| --- | --- |
| C1–C2 | Start New team from the board, the keyboard command menu and the empty board. Select the five-lane template. Compare its persisted manager and lane names with the wizard preview after reopening. |
| C3–C4 | Create teams with a written goal, picked tasks and a Jira query. Confirm the manager receives the selected source. Change a lane’s name, scope, model, environment and edit mode. Inspect its next Pi session and revisit its earlier conversation. |
| C5 | Set a manager action to each authority in turn. Inspect the Ask decision and its resulting receipt. Revoke a rule while a decision waits. Try a forbidden operation from native Pi and confirm that the tool returns the denial. Exercise connector and publication effects on test accounts only when authorized separately. |
| C6–C7 | Select Plan mode for the manager and set a daily budget. Wait for a real manager plan. Before approval, check the project and the lane sessions. Approve, then inspect the lane’s first assignment and resulting file. The offline desktop scenario is named `team_planning_assignment_edit_and_operator_review_use_native_pi_sessions`. |
| C8–C10 | Pause, resume, message and hand over a working lane. Move a task through both the menu and drag interaction. Inspect the receiving lane’s checkpoint. Stop one provider while a lane on the other provider continues. Remove the idle lane and confirm its old messages still identify it. |
| C11–C12 | Ask for an exact command and check the lane, prior attempt, recommendation and target directory in the inbox. Deny one request and allow another. Send a direct team message and inspect the linked reply in each participating conversation. |
| C13–C15 | Give two idle lanes independent assignments. Confirm each can start without waiting for the other and that a second writer cannot take over an occupied session. Observe reported tokens and budget handoff. Leave a task unassigned, then check its assignment and channel notice. Set a deadline and inspect the manager’s overdue reminder. |
| C16–C17 | On the desktop board, confirm that absent provider usage or disconnected resources appear unavailable. Verify that the frame reads the registered project’s teams endpoint before treating it as a live demo. |

The offline fixture substitutes a loopback provider for upstream model calls and uses native Pi for the session and tool lifecycle. Subscription readiness, remote service delivery and GUI interactions require separate evidence. Packaging derives its version from the desktop binary and checks it against the release tag.

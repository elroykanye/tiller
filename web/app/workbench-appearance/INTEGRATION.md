# Mounting the role workflows in Tiller

The approved Developer, Student and Researcher references are in `docs/design/workspace-ui/`. The parent owns the desktop shell, runner routes, preview and packaging. The old dashboard and its screenshots are superseded.

## Mount points in `web/app/page.tsx`

```tsx
import {
  DeveloperVerification, ResearchEvidence, StudentPractice,
  WorkspaceRolePicker, WorkspaceInbox, WorkspaceDecisions, workspaceDefinitions,
} from './workbench-appearance';
```

- Keep the existing Radix Theme, project toolbar, activity rail, panel groups, WorkspaceTabs, conversation composer and status bar. Do not mount the legacy WorkbenchFrame. Put WorkspaceRolePicker beside the project picker and add role entries to the existing command palette. Use `firstRun` only for installations with no prior role preference or existing selection to migrate. Existing installations default to Developer. Map the lowercase IDs to the existing title-case `Preferences.workspaceRole` values in one adapter.
- In the primary workspace, preserve the existing SettingsWorkspace, connectors, integrations, FileEditor, file preview and conversation branches. Add a host-owned activity tab to the existing tab strip. Replace only the central scrollable body when this tab is selected. Keep the active chat composer as a sibling, with the existing student or researcher shortcuts and normal conversation tab available.
- Developer starts in the normal chat/editor. Mount DeveloperVerification from Changes or Background tasks. Supply the selected patch ID and revision, changed paths, controlled file/task IDs and task receipts. Use existing RunChanges or the host's selected diff as `diff`, and pass its authorized Review Apply control as `apply`. Reuse RunActivity, the inspector, FileTree, and terminal dock (InteractiveShell/TerminalSessions) at their current mount points. Use `openChat` with the task's owner chat ID.
- Student mounts StudentPractice from Practice. Supply the current deck and attempt, draft state keyed by project/attempt/card, acknowledged grade receipts, generation status and the study plan and materials slots. Open notes through the host file/PDF preview using the stable document, version and locator. Resolve the version before showing a current file.
- Researcher mounts ResearchEvidence from Claims. Keep selected source, draft text and mutation status in the host keyed by project and claim ID. Scope sources and citations to the selected claim. Keep the draft keyed by claim even when `onSelect` changes versions, when switching role, and when saving fails. Resolve `onOpenSource` to a version-aware host file/PDF preview. The existing `readFile(path, runId?, line?)` is a read entry for paths and lines. Exact PDF page navigation needs a native or preview adapter.
- Use the activity rail for WorkspaceInbox and WorkspaceDecisions. For `onOpen`, resolve the session then focus/scroll to the source message by stable message ID. Existing linked exchange cards and SettingsWorkspace/PiProjectInventory should stay in the shell. Scope decisions and inbox filtering upstream.
- Persist split sizes, filters and selected destinations by project and role. Keep project, chat, tabs, pending operations and unsent conversation text in their existing stores. Reuse F6 pane navigation, Ctrl/Cmd-K commands and Enter/Shift+Enter behavior. Confirm available bindings before adding a role shortcut.

The sample-data harness is `WorkspaceWorkflowReview` from `./workbench-appearance/workflow-review`. Fixtures must not be imported from a production entry point. The legacy fixture board remains available by its direct `appearance-review` path.

## Adapter requirements

| Workflow | Intent and acknowledged result | Reconnect and conflicts |
| --- | --- | --- |
| Verify patch | `onVerify({projectId,sessionId,patchId,revision})` authorizes the reviewed patch revision and returns created task ID, owner chat, command and working directory. Review Apply stays with the existing authorized patch operation. | Reconcile by task ID and owner. Map TaskManager Starting/Running to running and Exited/ExitedSilent only with receipt data. Distinguish signal exits, stopped, terminal receipt pending and unavailable output. Map a redacted empty output to the empty string only after output was read or a silent exit is observed. |
| Stop task | `onStopTask({projectId,sessionId,taskId,ownerChatId})` targets that task. Reply with accepted or rejected plus current task state. | Subscribe to task starts, output and completions by cursor with task ID and owner. Refetch the authorized owner list and replay cleanly on a gap. A stop-accepted response leaves the task active until its receipt arrives. TaskManager exists. Native route registration, scope checks, output retrieval/redaction and feed integration belong to the parent. |
| Student grade | `onGrade({projectId,sessionId,deckId,revision,attemptId,cardId,answer,assessment})` returns the saved GradeReceipt and any scheduled review date. Deduplicate by attempt and card. Deck generation needs a source-version request and an operation with generating, ready or failed state. | Subscribe to grade/attempt updates or reload the persisted attempt by ID. Ignore grades for a different attempt or deck. Failed/conflicting saves retain the local answer and do not advance. A retry should return the existing receipt after an acknowledged commit. |
| Link source | `onLink({projectId,sessionId,claimId,revision,source,idempotencyKey})` checks claim revision and source document/version/locator. Return saved citation plus resulting claim revision. Uniqueness should include claim ID, document ID, version, page and span. | Replay the acknowledged citation slice and source-version updates. Keep stale or missing citations on the claim. A retry returns the saved citation. Present stale conflicts with the host's operation error. |
| Save synthesis | `onSaveDraft({projectId,sessionId,claimId,revision,draft})` returns saved text and resulting revision or a conflict and current revision. | Refetch authoritative text and keep local edits if a conflict occurs. Clear the dirty flag only when the saved text matches the draft snapshot submitted by the caller. |
| Answer decision | Submit decision ID, revision and option ID or custom answer. Return answered/stale state, answer and timestamp with origin session/message identity. | Replay the decision feed or refetch by ID. Preserve the custom answer on failure. Inbox entries need stable source message IDs and delivery-state updates. |

Pass write callbacks only for advertised capabilities and appropriate scoped objects. Feed command/receipt failure into the matching operation prop. The UI makes no requests directly. Broader Student and Researcher tabs, bibliography/export, annotations, shared schedules, watchers, approvals, handovers and Stop all need host surfaces or adapters before they can ship.

## Verification and demos

- **Fixture browser verified**. Developer selects the changed file, starts a run, switches roles while it is active, records a failed exit and a silent exit, and opens the owning chat. Student attempts both questions, opens a hint from the keyboard, retries a rejected grade, marks a card for review and recovers the completed result on returning to Student. Researcher links the two differing follow-up passages, opens the first via its citation, replaces its source version, removes the second source and retains the unsaved draft.
- **Fixture browser responsive check**. Each role was checked for document horizontal overflow at 1440, 720 and 390 px in the dark theme. The harness exercises the same panes inside a test shell. Verify the actual shell in the parent's build in both themes.
- **Fixture screenshots**. [Developer](screenshots/workflow-developer.png), [Student](screenshots/workflow-student.png) and [Researcher](screenshots/workflow-researcher.png) at 1440 px in the isolated browser harness. The supplied design screenshots remain the reference for the production shell.
- **Scoped checks**. Run `npm --prefix web run check -- --incremental false` and `node --test web/app/workbench-appearance/*.test.mjs`. Workflow tests exercise task receipts, attempt scope and citation identity. Inbox and Decisions have typecheck coverage and await browser exercise once mounted.
- **Integrated/native pending**. Production mounts, real adapters, persisted grade recovery after restart, real source navigation, terminal dock and native resizing, full light/dark desktop matrix and release verification belong to the parent. No native acceptance claimed.

Changed paths are under `web/app/workbench-appearance/`. Production entries are `index.ts`, `role-workflows.tsx`, `role-workflows.module.css`, `workflow-state.ts`, `role-picker.tsx`, `workspace-definitions.ts` and `shared-activity.tsx`. Fixture entries are `workflow-review.tsx` and `workflow-review.module.css`. The scoped regression cases live in `workflows.test.mjs`.

## Register another workspace

Add one entry to `workspaceDefinitions` with a stable kind, label, layout, navigation labels, presets, shortcuts and composer actions. For a workspace with its own home, select the custom layout and supply its panel component. The switcher, keyboard cycling, first-run choices and settings read the registry. Switching preserves the selected conversation and project.

# Tiller workspace UI implementation brief

> Archived design proposal. The instructions below applied to the original implementation. Use the [user guide](../../USER-GUIDE.md) for the current interface.

Implement the role-specific UI inside the current Tiller desktop workbench. The user approved the revision rendered inside Tiller's own Next.js frontend. Use the three screenshots alongside this file as visual references. The separate “role studios” HTML and the earlier three-home dashboard are superseded. The screenshots use sample data.

## File ownership in the shared checkout

Own components, types, styles, component-level tests and integration notes **only under `web/app/workbench-appearance/`**. Inspect the existing files there first. Extend useful pieces and preserve exports other callers use. You may read the rest of the repo. The parent owns the production mount in `web/app/page.tsx`, shared UI, global styles, Next configuration, dependency manifests, Cargo registration and lockfiles, Rust APIs, preview process and packaging. Leave unrelated dirty changes intact.

Record what the parent needs in `web/app/workbench-appearance/INTEGRATION.md` in this checkout. Include exact imports, mount points, props, callbacks, event subscriptions and any missing endpoint or registration. The other window cannot send a message. Use installed dependencies. Keep fixture exports separate from production entry points. Supply a review harness that exercises the same components using sample data. The parent supplies real adapters.

## What must feel like Tiller

Start from the desktop window. Keep the project picker, activity rail, resizable sidebar, tab strip, composer, status bar and theme preferences recognizable. Use the current Radix Themes components, Lucide icons, menu spacing, typography and semantic colors. Introduce scoped CSS only for layout the library cannot express. Reuse existing file, chat, run and terminal views through slots and callbacks.

Switch the **work** inside that frame. Each role needs its own destinations, terms, tools, primary object and keyboard actions. A workspace switch retains the project, shared conversation, unsent messages, open files and active work. Remember split widths, selected destination and filters per project and role. Restore them on return. Design first-run role selection and a reachable toolbar/palette switcher. Have the parent bind persistence and shortcuts after checking existing bindings. Keep Developer as the migration default for existing installations.

## 1 · Developer — deliver a change

Preserve the familiar coding workspace. Keep sessions, files, changes, pull requests and background tasks directly reachable. Anchor the main pane on the selected chat, editor tab or diff. Use the existing inspector for verification, handoff and tool details. Keep terminal tabs in the dock with the active project cwd visible. Show the actual file path for reads/writes, test command, status and exit code. Surface Review's Apply action beside the patch. Represent completion only from verified backend evidence.

Build a task list with chat ownership, running/finished state, elapsed time and an output viewer. Distinguish silent success from missing output. Stop targets one owned task. Link a completion to its originating chat. The reusable Rust TaskManager already exists; the parent owns permissions, redaction, event delivery and native routes. Never infer success from a stopped spinner.

Demo: select a patch, inspect a changed file, follow a test to exit, navigate from its receipt to the owning chat. Also exercise failed and silent tasks.

## 2 · Student — learn and practice

Use “Study sessions”, “Courses”, “Course materials”, “Practice”, “Review list” and “Study plan”. Keep a normal conversation tab one click away. Make the primary tab a learning activity. Put the current question, learner's attempt and hint in the central pane. Place plan and materials alongside it when space allows. The composer asks the tutor about this lesson. Keep engineering controls behind advanced settings.

Implement the attempt → hint → reveal → self-assess → next-question sequence. Keep the learner’s own answer visible beside the explanation. Show progress and a summary of questions marked for review. Give each card a stable ID and a link back to the source page. Wire grading through a parent callback and show a saved grade or future review date only after acknowledgement. Add course/lesson browsing, due practice, mistake history, quiz solutions, a reading outline, writing coaching and a math/code scratchpad in staged tabs. Model-generated materials need explicit generating, ready and failure states.

Demo: start a two-question deck from course notes, type an answer, request a hint, mark one question for review, finish, and recover the result after switching roles. For persistence tests use the parent’s adapter; identify fixture-only evidence.

## 3 · Researcher — trace a claim back to evidence

Use “Collections”, “Sources”, “Notes”, “Claims”, “Drafts” and “Bibliography”. Put the synthesis draft and evidence matrix in the main tab. The source pane displays the selected excerpt, file and page. Use the real file/PDF preview for open-source actions. Keep research conversations available as regular tabs.

Selecting a source row updates the passage. Linking a passage creates a citation on the relevant claim. Selecting the citation reopens the same passage. Key links by stable document/version and page or span. Multiple citations can coexist; retries must not duplicate them. Show missing sources, changed versions, conflicting findings and evidence gaps. Draft editing must preserve unsaved text while inspecting a source. Provide source import status, annotation, bibliography and export affordances as their backend operations become available. A missing page number must remain visibly unknown.

Demo: compare two sources with different follow-up periods, link both, revisit the first via its citation, then replace one source version and surface the stale link.

## 4 · Shared agent controls

Keep linked questions and replies visible in both sessions. An inbox entry should open its source message. Decisions need a recommended choice, alternatives, origin, and answered/stale history. Show schedules, watchers, approvals and handovers on the activity that produced them. Render Stop all with a target preview and per-target results once supported. Preserve project, permission mode, model, context usage and handoff details in the existing developer surfaces and role-appropriate details panels. Keep role presets, model profiles, prompts and enabled Pi resources discoverable in Settings.

## Integration contract and failure behavior

Use controlled components with typed data and callbacks. The host supplies project, session, role, active object IDs, layout and operation status. Return user intent with the relevant IDs and revisions. In the handoff list each required mutation, its response, and how the view reconciles it after reconnect. Include task ID/owner for background events, card and attempt ID for grades, and claim/source version plus locator for citations. Derive permission-sensitive actions from advertised capabilities. If a capability is missing, explain it or omit the action. Preserve a user's draft when a save fails or conflicts. Keep real paths, tokens and private project data out of fixtures.

## Delivery order and acceptance

1. Ship role definitions and controlled pane components. Capture each inside the existing shell with representative content. Keep the coding workbench as the visual regression baseline.
2. Complete one interactive workflow per role using the same components in the fixture harness. Exercise keyboard navigation, empty and error states before expanding feature breadth.
3. Supply parent mounting instructions and adapter requirements as soon as each workflow works. The parent wires one workflow at a time. Mark every item as fixture-tested, integrated, native-verified or pending.
4. Expand secondary destinations, inbox/decisions and role preferences. Verify switching while a task is active, saving fails, a source disappears, or a draft is in progress.
5. Review the native build at 1440, 720 and 390 px in light and dark. At narrower widths move secondary content into a reachable tab or drawer. Prose wraps; only code, terminal output and genuinely wide tables scroll horizontally. Verify vertical scrolling, pane resizing, menu hit targets, close button placement, keyboard focus restoration, Enter/Shift+Enter, source navigation and long file/session names.
6. Update INTEGRATION.md with changed paths, checks actually run, screenshot paths, pending API work and a short demo script per role. Run the frontend type check and scoped tests. Leave publishing, signing and release verification with the parent.

Done means a student can finish practice, a researcher can trace a claim and a developer can verify a change from the same familiar Tiller window. Every displayed result must be traceable to fixture state during design review or a real backend receipt in production.

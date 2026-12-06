# Tiller appearance checkpoint

Status: static review mocks only. All visible records are synthetic and marked as fixtures. No production request, route, or entry point imports this folder yet.

## Layout and focus

- Desktop uses a 48 px top bar, 46 px activity rail, 180–320 px navigation, flexible primary pane, optional 250–420 px inspector, optional bottom terminal, and 23 px status bar.
- The primary task keeps at least 320 px. At 720 px the navigation collapses and an integrating parent should expose navigation and inspector as focus-restoring drawers. At 390 px the activity rail hides, workspace switching takes a full row, and decisions stack options before secondary detail.
- Pane separators are keyboard-focusable through `react-resizable-panels`. `F6`/`Shift+F6`, drawer focus restoration, per-workspace layout persistence, and reset behavior stay with the parent shell so existing keyboard behavior remains intact.
- Vertical scrolling belongs to every pane. Horizontal scrolling is reserved for supplied code, diff, grid, and terminal slots. Prose and paths wrap or use a titled single-line ellipsis only where density requires it.

## Visual systems

| Workspace | Type and density | Signature structure | Accent |
| --- | --- | --- | --- |
| Developer | 14 px system sans, monospace for paths/logs, compact 12 px metadata | lane table, exact state chips, terminal console, delivery steps | fern ready, amber human wait, red blocked |
| Student | 15–16 px system sans, Georgia headings, roomy 16–28 px spacing | reading-width Today story, tutor prompt, course cards, progress | leaf green on warm paper |
| Researcher | 14–16 px sans, Georgia editorial headings, medium density | document canvas, source shelf, claims with page evidence | muted teal and umber |

The core scale is 11, 14, 16, and 24–32 px; spacing is 4, 8, 12, 16, 24, and 32 px. Controls use Lucide only. Motion is at most 120 ms and removed under reduced-motion preferences.

## Semantic tokens and states

Dark uses canvas `#10151a`, surface `#171d23`, raised `#1d252d`, border `#34404a`, text `#eef2f3`, muted `#a8b3b7`, fern `#8eb897`, warm `#d39b6a`, amber `#e9b86c`, danger `#ef8a86`.

Light uses canvas `#f5f6f3`, surface `#ffffff`, raised `#edf0ec`, border `#cbd2ce`, text `#1b2924`, muted `#586860`, fern `#35684b`, warm `#925d3b`. Student and Researcher locally adjust paper and editorial surfaces without changing state meaning.

Every busy, idle, blocked, waiting, failed, frozen, stale, and ready state needs a text label plus icon or shape. Loading preserves the final layout with muted skeleton rows; unavailable explains the missing capability; stale shows the last observation time; failed includes a retry or next action; empty states name the first useful action.

## Interaction contract

- Workspace switching preserves the conversation ID and delegates persistence to `onWorkspaceChange`. The target is under 300 ms; measure after production integration rather than against static JSX.
- Buttons render only when a corresponding callback exists in production. These review fixtures intentionally show the planned controls.
- Decision cards present context, source session, recommendation, parallel outcome previews, Other, and explicit answer callbacks.
- Relative times carry a tooltip string containing local WAT and UTC absolute time.
- Visible focus is a 2 px blue ring. Color always pairs with labels or icons. Narrow layouts preserve a logical DOM and tab order.


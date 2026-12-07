// Sample data in the engine's wire shape (lib/teams-api.ts, contract v1 at engine commit 1c6a983). It mirrors the
// prototype's sprint board. Shown on screen only with the "Sample data" label.
import type { EditPrompt, Budget, Lane, LaneSpec, Rules, Session, Snapshot, Team } from '../../lib/teams-api';

const day = '2026-12-06';
const budget = (used: number, limit: number): Budget => ({ day, used, limit, estimated: false });
const session = (id: string, provider: string, model: string, status: Session['status']): Session =>
  ({ id, model: { provider, id: model }, cwd: `/work/${id}`, status, entryId: null, lastError: null });

export const sampleRules: Rules = {
  routine: 'manager', next: 'manager', move: 'manager', cmd: 'ask', pr: 'manager', merge: 'ask',
  live: 'ask', msg: 'ask', product: 'ask', ticket: 'ask', secret: 'never',
};

const spec = (name: string, provider: string, model: string, scope: string, deadline: string | null): LaneSpec => ({
  name, model: { provider, id: model }, scope, environment: 'worktree', mode: 'ask_edits', dailyTokens: 400_000, deadline, showStatus: true,
});

const lanes: Lane[] = [
  { ...spec('Platform', 'openai', 'gpt-5-codex', 'Rust crates and the desktop shell', '2026-12-06T16:00:00+01:00'), id: 'ln-platform',
    session: session('s-platform', 'openai', 'gpt-5-codex', 'working'), budget: budget(182_000, 400_000), taskId: 'restore',
    state: 'needs_you', status: 'restore fix at turn 3, tests next', handover: null },
  { ...spec('Data', 'anthropic', 'claude-sonnet', 'storage and migrations', '2026-12-06T17:00:00+01:00'), id: 'ln-data',
    session: session('s-data', 'anthropic', 'claude-sonnet', 'idle'), budget: budget(41_000, 400_000), taskId: null,
    state: 'idle', status: 'idle', handover: null },
  { ...spec('Frontend', 'openai', 'gpt-5-codex', 'web/ and the Calm UI', null), id: 'ln-frontend',
    session: session('s-frontend', 'openai', 'gpt-5-codex', 'working'), budget: budget(96_000, 400_000), taskId: 'cal',
    state: 'needs_you', status: 'calendar export waits for a dependency decision', handover: null },
  { ...spec('Review', 'anthropic', 'claude-opus', 'reviews other lanes', null), model: { strategy: 'opposite_vendor' }, id: 'ln-review',
    session: session('s-review', 'anthropic', 'claude-opus', 'working'), budget: budget(120_000, 400_000), taskId: 'rev-icon',
    state: 'running', status: 'reading the diff', handover: null },
];

const team: Team = {
  id: 'team-sprint', projectId: 'pi-workbench', revision: 7, name: 'Release sprint', state: 'active',
  managerModel: { provider: 'anthropic', id: 'claude-opus' }, manager: session('s-manager', 'anthropic', 'claude-opus', 'working'),
  source: { kind: 'jira', query: 'assignee = currentUser() AND sprint in openSprints()' }, jobs: ['hourly', 'idle', 'handover'],
  rules: sampleRules,
  limits: { slots: 3, dailyTokens: 2_000_000, exhaustion: 'pause', smallerModels: {}, timezone: 'Africa/Lagos' },
  budget: budget(439_000, 2_000_000), lanes,
  plan: { revision: 2, text: 'Platform takes session restore, Frontend the calendar export, Review the icon fallback.', approved: true },
  tasks: [
    { id: 'restore', title: 'Fix session restore', sourceRef: 'TIL-12', laneId: 'ln-platform', state: 'blocked', checkpoint: null },
    { id: 'cal', title: 'Calendar export', sourceRef: 'TIL-15', laneId: 'ln-frontend', state: 'blocked', checkpoint: null },
    { id: 'tests', title: 'Write restore tests', sourceRef: 'TIL-13', laneId: 'ln-platform', state: 'queued', checkpoint: null },
    { id: 'rev-icon', title: 'Review: Desktop icon fallback', sourceRef: null, laneId: 'ln-review', state: 'running', checkpoint: null },
    { id: 'icon', title: 'Desktop icon fallback', sourceRef: 'TIL-9', laneId: 'ln-review', state: 'ready_for_review', checkpoint: { entryId: 'v-icon', commit: null, cwd: '/work/s-icon', sessionId: 's-icon' },
      progress: 'Finished: falls back to the bundled PNG when the theme icon is missing', branch: 'tiller/lane-review', changes: { added: 6, removed: 1, files: 2 } },
    { id: 'png', title: 'Bundle PNG icon', sourceRef: 'TIL-8', laneId: 'ln-platform', state: 'complete', checkpoint: null, branch: 'tiller/lane-platform', changes: { added: 6, removed: 0, files: 1 } },
    { id: 'docs', title: 'Install guide for Fedora', sourceRef: 'TIL-20', laneId: null, state: 'backlog', checkpoint: null },
  ],
  inbox: [
    { id: 'ib-npm', laneId: 'ln-frontend', taskId: 'cal', kind: 'cmd', title: 'Allow npm install ics?',
      proposed: 'npm install ics@3.8 (one dependency, no install scripts)', tried: 'Looked for a date-export helper already in the tree; none.',
      recommendation: 'Allow once. Small, well-known package.', choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
      status: 'pending', answer: null },
    { id: 'ib-edit', laneId: 'ln-platform', taskId: 'restore', kind: 'routine', title: 'Apply edit to session.rs',
      proposed: 'Edit crates/desktop/src/session.rs (+5 −1)', tried: 'Read session.rs and tabs.rs; saved_active() returns None.',
      recommendation: 'Allow. The change is local to restore.', choices: [{ id: 'allow', label: 'Allow' }, { id: 'reject', label: 'Reject' }],
      status: 'pending', answer: null },
  ],
  channel: [
    { id: 'l1', from: 'ln-platform', to: 'team', at: '2026-12-06T15:00:00+01:00', text: 'Status: restore fix at turn 3, tests next. On track for 16:00.', taskId: 'restore', entryId: null },
    { id: 'l2', from: 'service', to: 'ln-frontend', at: '2026-12-06T15:36:00+01:00', text: 'No status line at your 15:30 deadline.', taskId: null, entryId: null },
  ],
};

export const RESTORE_PATCH = `diff --git a/crates/desktop/src/session.rs b/crates/desktop/src/session.rs
--- a/crates/desktop/src/session.rs
+++ b/crates/desktop/src/session.rs
@@ -44,4 +44,5 @@ pub fn restore_after_load(state: &mut AppState) -> Result<()> {
         state.tabs.open(tab.clone());
     }
-    state.active = saved.first().map(|t| t.id);
+    let wanted = saved_active(&state.project);
+    state.active = saved.iter().find(|t| Some(t.id) == wanted).map(|t| t.id);
     state.mark_restored();
`;

const pendingEdits: EditPrompt[] = [
  { id: 'ed-restore', teamId: 'team-sprint', laneId: 'ln-platform', sessionId: 's-platform', projectId: 'pi-workbench',
    entryId: 'a2', epoch: 'ep-1', atMs: Date.parse('2026-12-06T15:58:00+01:00'), path: 'crates/desktop/src/session.rs', patch: RESTORE_PATCH },
];

export const mockSnapshot: Snapshot = { cursor: 42, teams: [team], templates: [], pendingEdits };

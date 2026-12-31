// The sidebar's view of a team comes from the engine contract (lib/teams-api.ts) through one adapter, so swapping the mock
// for the real snapshot is mechanical.
import { describe, expect, it } from 'vitest';
import type { Snapshot, SoloConversation, SoloTask } from '../../lib/teams-api';
import { changesFromSnapshot, conversationsFromSnapshot, soloChanges, soloConversations, workspaceFromSnapshot, formatTokens } from './teams-adapter';
import { mockSnapshot } from './teams-mock';

const team = () => structuredClone(mockSnapshot.teams[0]);
const snap = (t = team()): Snapshot => ({ ...mockSnapshot, teams: [t] });
const task = (ws: ReturnType<typeof workspaceFromSnapshot>, id: string) => ws.tasks.find((t) => t.id === id)!;

describe('workspaceFromSnapshot', () => {
  it('marks a task with a pending inbox item as waiting on you, with the item as its note', () => {
    const t = team();
    const ws = workspaceFromSnapshot(snap(t), { project: 'pi-workbench', sample: true });
    const item = t.inbox.find((i) => i.status === 'pending' && i.taskId)!;
    expect(task(ws, item.taskId!)).toMatchObject({ state: 'needs', note: item.title });
  });

  it('does not count an answered inbox item as waiting', () => {
    const t = team();
    for (const i of t.inbox) i.status = 'answered';
    // Nothing waiting: no pending inbox item and no pending edit (an edit prompt also needs you).
    const ws = workspaceFromSnapshot({ ...snap(t), pendingEdits: [] }, { project: 'p', sample: true });
    expect(ws.tasks).toHaveLength(t.tasks.length);
    expect(ws.tasks.some((x) => x.state === 'needs')).toBe(false);
  });

  it('gives a running task its lane name and the lane status line as its note', () => {
    const t = team();
    const running = t.tasks.find((x) => x.state === 'running' && x.laneId)!;
    const lane = t.lanes.find((l) => l.id === running.laneId)!;
    const ws = workspaceFromSnapshot(snap(t), { project: 'p', sample: true });
    expect(task(ws, running.id)).toMatchObject({ state: 'running', lane: lane.name, note: lane.status });
  });

  // Sweep T10: Code for a lane task reads the lane's worktree, which is a project of its own (the lane session's project).
  it('names the lane worktree as the project Code reads, from the live session or the last one', () => {
    const t = team();
    const running = t.tasks.find((x) => x.state === 'running' && x.laneId)!;
    const lane = t.lanes.find((l) => l.id === running.laneId)!;
    lane.session = { ...lane.session!, projectId: 'lane-wt' };
    expect(task(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }), running.id).codeProject).toBe('lane-wt');
    lane.previousSessions = [{ ...lane.session, projectId: 'lane-old' }];
    lane.session = null;
    expect(task(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }), running.id).codeProject).toBe('lane-old');
    // A lane that runs in the project itself has no worktree project: Code reads the team's project.
    lane.previousSessions = [];
    expect(task(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }), running.id).codeProject ?? null).toBeNull();
  });

  it('names a lane task’s model the way the Board does (sweep T2)', () => {
    const t = team();
    const running = t.tasks.find((x) => x.state === 'running' && x.laneId)!;
    const lane = t.lanes.find((l) => l.id === running.laneId)!;
    lane.session = { ...lane.session!, model: { provider: 'openai', id: 'gpt-5.6-luna' } };
    expect(task(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }), running.id).laneModel).toBe('gpt-5.6-luna');
  });

  it('maps every contract task state to a sidebar state', () => {
    const t = team();
    const states = ['backlog', 'queued', 'running', 'blocked', 'complete', 'stopped'] as const;
    t.inbox = [];
    t.tasks = states.map((s, n) => ({ id: `t${n}`, title: s, sourceRef: null, laneId: null, state: s, checkpoint: null }));
    const ws = workspaceFromSnapshot(snap(t), { project: 'p', sample: true });
    expect(ws.tasks.map((x) => x.state)).toEqual(['backlog', 'queued', 'running', 'blocked', 'done', 'stopped']);
    expect(ws.tasks.every((x) => x.lane === null)).toBe(true);
  });

  it('shows the team budget in raw tokens, flagging an estimate, never as money', () => {
    const t = team();
    t.budget = { day: '2026-12-06', used: 439_000, limit: 2_000_000, estimated: false };
    expect(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }).spendToday).toBe('439k of 2M team budget');
    t.budget.estimated = true;
    expect(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }).spendToday).toBe('~439k of 2M team budget');
  });

  it('does not present a finite combined budget when a team has no local limit', () => {
    const limited = team();
    const unlimited = structuredClone(limited);
    unlimited.id = 'unlimited';
    unlimited.budget.limit = 0;
    const snapshot = snap(limited);
    snapshot.teams.push(unlimited);
    const ws = workspaceFromSnapshot(snapshot, { project: 'p', sample: true });
    expect(ws.budget?.limit).toBe(0);
    expect(ws.spendToday).toMatch(/at least one team has no overall cap/);
  });

  it('carries the measured budget numbers for the title-bar meter, and none without a team', () => {
    const t = team();
    t.budget = { day: '2026-12-06', used: 439_000, limit: 2_000_000, estimated: false };
    expect(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }).budget).toEqual({ used: 439_000, limit: 2_000_000, estimated: false });
    const none = team(); none.budget = { day: '2026-12-06', used: 0, limit: 0, estimated: false };
    expect(workspaceFromSnapshot({ ...snap(none), teams: [] }, { project: 'p', sample: true }).budget).toBeNull();
  });

  it('formats token counts compactly', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(41_000)).toBe('41k');
    expect(formatTokens(1_500_000)).toBe('1.5M');
  });

  it('carries no diff counts for tasks the engine has not measured', () => {
    const ws = workspaceFromSnapshot(snap(), { project: 'p', sample: true });
    expect(ws.tasks).toHaveLength(mockSnapshot.teams[0].tasks.length);
    const unmeasured = mockSnapshot.teams[0].tasks.filter((t) => !t.changes).map((t) => t.id);
    expect(unmeasured.length).toBeGreaterThan(0);
    expect(ws.tasks.filter((x) => unmeasured.includes(x.id)).every((x) => x.added === undefined && x.removed === undefined)).toBe(true);
  });

  it('keeps the sample label from the caller', () => {
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: true })).toMatchObject({ sample: true, project: 'p' });
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: true }).tasks.length).toBeGreaterThan(0);
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: false }).sample).toBe(false);
  });
});

describe('the fields the engine added for HP (contract at 7e0e8a5)', () => {
  const ws = (edit: (t: ReturnType<typeof team>) => void) => { const t = team(); for (const i of t.inbox) i.status = 'answered'; edit(t); return workspaceFromSnapshot({ ...snap(t), pendingEdits: [] }, { project: 'p', sample: true }); };

  it('shows a task the lane finished as ready to review', () => {
    expect(task(ws((t) => { t.tasks.find((x) => x.id === 'icon')!.state = 'ready_for_review'; }), 'icon').state).toBe('review');
  });

  it('carries applied-edit totals and the branch when the engine has them, and nothing when it does not', () => {
    const w = ws((t) => { Object.assign(t.tasks.find((x) => x.id === 'icon')!, { changes: { added: 31, removed: 4, files: 2 }, branch: 'tiller/lane-review' }); });
    expect(task(w, 'icon')).toMatchObject({ added: 31, removed: 4, files: 2, branch: 'tiller/lane-review' });
    const bare = task(w, 'docs');
    expect([bare.added, bare.removed, bare.files, bare.branch]).toEqual([undefined, undefined, undefined, null]);
  });

  it('uses the task progress line as its note, ahead of the lane status and the source reference', () => {
    const w = ws((t) => { t.tasks.find((x) => x.id === 'restore')!.progress = 'Edit applied; running the restore tests'; t.tasks.find((x) => x.id === 'docs')!.progress = 'Drafted the dnf steps'; });
    expect(task(w, 'restore').note).toBe('Edit applied; running the restore tests');
    expect(task(w, 'docs').note).toBe('Drafted the dnf steps');
  });
});

describe('conversationsFromSnapshot', () => {
  it('gives each task the native conversation of the lane session working on it, with its pending edits', () => {
    const t = team();
    for (const i of t.inbox) i.status = 'answered';
    const s = snap(t);
    const lane = s.teams[0].lanes.find((l) => l.taskId === 'restore')!;
    const natives = { [lane.session!.id]: { version: 1 as const, session: lane.session!.id, revision: 'r', entries: [] } };
    const pendingEdits = [{ id: 'ed1', teamId: s.teams[0].id, laneId: lane.id, sessionId: lane.session!.id, projectId: 'p', entryId: 'none', epoch: 'e', atMs: 1, path: 'a.rs', patch: 'diff --git a/a.rs b/a.rs\n@@ -1 +1 @@\n-a\n+b\n' }];
    const out = conversationsFromSnapshot({ ...s, pendingEdits }, natives);
    expect(Object.keys(out)).toEqual(['restore']);
    expect(out.restore.entries.map((e) => [e.kind, e.id])).toEqual([['ask-edit', 'ed1']]);
  });
});

describe('conversationsFromSnapshot with inbox commands and untyped running calls', () => {
  it('gives a task its pending command even before its session is read, and marks unresolved calls running', () => {
    const s = snap();
    const lane = s.teams[0].lanes.find((l) => l.taskId === 'restore')!;
    const raw = { version: 1 as const, session: lane.session!.id, revision: 'r', unresolved: [{ entry: 'a', call: 'k', tool: 'bash', path: null }],
      entries: [{ entry: 'a', type: 'message', role: 'assistant', text: '', model: null, tool: null, error: null, calls: [{ name: 'bash', path: null }] }] };
    const out = conversationsFromSnapshot(s, { [lane.session!.id]: raw });
    expect(out.restore.entries.filter((e) => e.kind === 'tool').map((e) => e.kind === 'tool' && e.running)).toEqual([true]);
    expect(out.cal.entries.map((e) => [e.kind, e.id])).toEqual([['ask-command', 'ib-npm']]);
  });
});

describe('changesFromSnapshot and the checkpoint entry', () => {
  it('reads the verified edits of the session working on each task, and carries the checkpoint entry on the task', async () => {
    const { changesFromSnapshot, workspaceFromSnapshot: ws } = await import('./teams-adapter');
    const { mockSnapshot } = await import('./teams-mock');
    const native = { version: 1 as const, session: 's-platform', revision: 'r', entries: [
      { entry: 'w1', type: 'message', role: 'toolResult', text: '', model: null, tool: 'write', error: false, calls: [],
        verified: { cwd: '/w', path: 'tests/restore.test.ts', sha256: 'h', patch: '@@ -0,0 +1,1 @@\n+test()\n' } },
    ] };
    const c = changesFromSnapshot(mockSnapshot, { 's-platform': native });
    expect(c.restore.files.map((f) => [f.path, f.added])).toEqual([['tests/restore.test.ts', 1]]);
    expect(c.cal).toBeUndefined();
    const icon = ws(mockSnapshot, { project: 'p', sample: true }).tasks.find((t) => t.id === 'icon');
    expect(icon?.checkpointEntry).toBe('v-icon');
  });
});

describe('which session a task reads (checkpoint.sessionId at 22eac8a)', () => {
  it('reads a settled task from its checkpoint session when no lane works on it, and a lane task from the lane session', async () => {
    const { changesFromSnapshot, sessionRefs } = await import('./teams-adapter');
    const { mockSnapshot } = await import('./teams-mock');
    const v = (path: string) => ({ entry: path, type: 'message', role: 'toolResult', text: '', model: null, tool: 'edit', error: false, calls: [],
      verified: { cwd: '/w', path, sha256: 'h', patch: '@@ -1,1 +1,1 @@\n-a\n+b\n' } });
    const icon = mockSnapshot.teams[0].tasks.find((t) => t.id === 'icon')!;
    const ck = icon.checkpoint!.sessionId!;
    const c = changesFromSnapshot(mockSnapshot, { [ck]: { version: 1, session: ck, revision: 'r', entries: [v('src/icon.rs')] }, 's-platform': { version: 1, session: 's-platform', revision: 'r', entries: [v('a.rs')] } });
    expect(c.icon.files.map((f) => f.path)).toEqual(['src/icon.rs']);
    expect(c.restore.files.map((f) => f.path)).toEqual(['a.rs']);
    const refs = sessionRefs(mockSnapshot);
    expect(refs).toContainEqual({ projectId: 'pi-workbench', sessionId: ck });
    expect(refs).toContainEqual({ projectId: 'pi-workbench', sessionId: 's-platform' });
    expect(new Set(refs.map((r) => r.sessionId)).size).toBe(refs.length);
  });
});

describe('solo tasks', () => {
  it('lists project runs outside teams in the sidebar, with their engine status as the state', () => {
    const solo = (id: string, status: string, reviewPending = false) => ({ id, chatId: 'c-' + id, title: 'Task ' + id, status, reviewPending });
    const ws = workspaceFromSnapshot({ cursor: 1, teams: [], templates: [], soloTasks: [
      solo('a', 'Queued'), solo('b', 'Running'), solo('c', 'Checking'), solo('d', 'Completed', true), solo('e', 'Completed'),
      solo('f', 'Paused'), solo('g', 'Blocked'), solo('h', 'Cancelled'),
    ] }, { project: 'p1', sample: false });
    expect(ws.tasks.map((t) => [t.id, t.state])).toEqual([
      // A pending review is the engine's own independent review, so d keeps its status state, never Ready to review (#6).
      ['a', 'queued'], ['b', 'running'], ['c', 'running'], ['d', 'done'], ['e', 'done'], ['f', 'paused'], ['g', 'blocked'], ['h', 'stopped'],
    ]);
    expect(ws.tasks[1]).toMatchObject({ title: 'Task b', project: 'p1', lane: null, note: 'Solo · Running' });
  });

  it('shows Delivering as running with the status word', () => {
    const ws = workspaceFromSnapshot({ cursor: 1, teams: [], templates: [], soloTasks: [{ id: 'x', chatId: 'c', title: 'X', status: 'Delivering', reviewPending: false }] }, { project: 'p1', sample: false });
    expect(ws.tasks[0]).toMatchObject({ state: 'running', note: 'Solo · Delivering' });
  });
});

describe('a task whose lane waits on an edit', () => {
  it('needs you, with the edit as its note, so the sidebar and the bell show it', () => {
    const snap = { ...mockSnapshot, teams: mockSnapshot.teams.map((t) => ({ ...t, inbox: t.inbox.filter((i) => i.taskId !== 'restore') })) };
    expect(task(workspaceFromSnapshot(snap, { project: 'pi-workbench', sample: false }), 'restore'))
      .toMatchObject({ state: 'needs', note: 'Apply edit to crates/desktop/src/session.rs' });
  });
});

describe('the permission a task runs under', () => {
  it('is the mode of the lane the task is on, read from the engine', () => {
    const t = team();
    const lane = t.lanes.find((l) => l.id === 'ln-platform')!;
    lane.mode = 'allow_edits';
    const conv = conversationsFromSnapshot(snap(t), { 's-platform': { version: 1, session: 's-platform', revision: 'r', entries: [] } });
    expect(conv.restore.policy).toEqual({ mode: 'allow_edits', lane: lane.name, laneId: 'ln-platform', teamId: t.id });
    expect(conv.restore.nativeSession).toEqual({ projectId: t.projectId, sessionId: 's-platform' });
  });
});

describe('each task sees only its own part of a shared lane session', () => {
  // Audit (4a4824d): "Give tasks separate attributable entry sets ... A task review must show only its own changes."
  const say = (entry: string) => ({ entry, type: 'message', role: 'assistant', text: 'Output ' + entry, model: null, tool: null, error: false, calls: [] });
  const edit = (entry: string, path: string) => ({ entry, type: 'message', role: 'toolResult', text: '', model: null, tool: 'edit', error: false, calls: [],
    verified: { cwd: '/w', path, sha256: 'h', patch: `@@ -1,1 +1,1 @@\n-a\n+${entry}\n` } });
  const setup = () => {
    const t = team();
    const lane = t.lanes.find((l) => l.id === 'ln-platform')!;
    const base = t.tasks[0];
    t.tasks = [
      { ...base, id: 'a', laneId: lane.id, state: 'complete', checkpoint: { entryId: 'e2', commit: null, cwd: '/w', sessionId: 's-platform' } },
      { ...base, id: 'b', laneId: lane.id, state: 'ready_for_review', checkpoint: { entryId: 'e4', commit: null, cwd: '/w', sessionId: 's-platform' } },
      { ...base, id: 'c', laneId: lane.id, state: 'running', checkpoint: null },
      { ...base, id: 'd', laneId: lane.id, state: 'queued', checkpoint: null },
    ];
    lane.taskId = 'c';
    for (const i of t.inbox) i.status = 'answered';
    const native = { version: 1, session: 's-platform', revision: 'r', entries: [say('e1'), edit('e2', 'a.txt'), say('e3'), edit('e4', 'b.txt'), say('e5'), edit('e6', 'c.txt')] };
    return { snap: { ...snap(t), pendingEdits: [] } as Snapshot, natives: { 's-platform': native } as unknown as Parameters<typeof conversationsFromSnapshot>[1] };
  };

  it('splits the conversation at each task checkpoint, and the running task gets what follows the last one', () => {
    const { snap: s, natives } = setup();
    const conv = conversationsFromSnapshot(s, natives);
    const said = (id: string) => conv[id]?.entries.filter((e) => e.kind === 'say').map((e) => (e as { text: string }).text) ?? [];
    expect(said('a')).toEqual(['Output e1']);
    expect(said('b')).toEqual(['Output e3']);
    expect(said('c')).toEqual(['Output e5']);
    expect(said('d')).toEqual([]);
  });

  it('shows each task only the edits it made in Changes', () => {
    const { snap: s, natives } = setup();
    const changes = changesFromSnapshot(s, natives);
    expect(changes.a.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(changes.b.files.map((f) => f.path)).toEqual(['b.txt']);
    expect(changes.c.files.map((f) => f.path)).toEqual(['c.txt']);
    expect(changes.d?.files ?? []).toEqual([]);
  });
});

describe('a solo task has its own conversation and changes (audit #6)', () => {
  // Audit (4a4824d) #6: "Start two solo tasks, open each, send a follow-up, inspect its changes and reopen it after
  // restart. Verify the correct run and chat IDs throughout."
  const solo = (id: string, extra: Partial<SoloTask> = {}): SoloTask => ({ id, chatId: `chat-${id}`, title: `Task ${id}`, status: 'Running', reviewPending: false, ...extra });
  const read = (id: string, text: string, file: string): SoloConversation => ({
    runId: id, chatId: `chat-${id}`, status: 'Running', reviewPending: false, review: null, model: 'GPT',
    patch: `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-old\n+${text}\n`,
    messages: [{ speaker: 'You', text: `Do ${id}`, runId: id }, { speaker: 'GPT', text, runId: id }],
  });
  const snapshot = (...s: SoloTask[]) => ({ cursor: 1, teams: [], templates: [], soloTasks: s }) as Snapshot;

  it('does not attach a different chat to a solo task', () => {
    const wrong = read('a', 'other conversation', 'a.txt');
    wrong.chatId = 'wrong-chat';
    expect(soloConversations(snapshot(solo('a')), { a: wrong }).a).toBeUndefined();
    expect(soloChanges(snapshot(solo('a')), { a: wrong }).a).toBeUndefined();
  });

  it('reports an active initial run separately from a later chat reply', () => {
    const active = read('a', 'x', 'a.txt');
    expect(soloConversations(snapshot(solo('a')), { a: active }).a.initialRunActive).toBe(true);
    const completed = { ...active, status: 'Completed', chatBusy: true };
    const result = soloConversations(snapshot(solo('a', { status: 'Completed' })), { a: completed }).a;
    expect(result.running).toBe(true);
    expect(result.initialRunActive).toBe(false);
  });

  it('shows interrupted imported work as needing attention before its conversation loads', () => {
    const snap = snapshot(solo('a', { status: 'Imported', importedInterruption: true }));
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }).tasks[0])
      .toMatchObject({ state: 'needs', note: 'Solo · check imported work' });
  });

  it('uses only a native session identity supplied by the engine for a solo task', () => {
    const result = read('a', 'did a', 'a.txt');
    result.nativeSession = { projectId: 'p1', sessionId: 'native-a' };
    const conv = soloConversations(snapshot(solo('a')), { a: result });
    expect(conv.a.nativeSession).toEqual({ projectId: 'p1', sessionId: 'native-a' });
  });

  it('shows only approvals for the solo chat’s verified session', () => {
    const result = read('a', 'working', 'a.txt');
    result.nativeSession = { projectId: 'p1', sessionId: 'native-a' };
    result.nativeApprovals = [{ id: 'approval', session: 'native-a', entry: 'e', epoch: 'epoch', call: 'call', tool: 'write',
      path: 'new.txt', patch: '--- new.txt\n+++ new.txt\n@@ -0,0 +1,1 @@\n+hello\n', requested_ms: 1, input: {} },
    { id: 'other', session: 'native-b', entry: 'e', epoch: 'other', call: 'call', tool: 'write',
      path: 'other.txt', patch: '--- other.txt\n+++ other.txt\n@@ -0,0 +1,1 @@\n+other\n', requested_ms: 1, input: {} }];
    const snap = snapshot(solo('a'));
    expect(soloConversations(snap, { a: result }).a.entries.filter((entry) => entry.kind === 'ask-edit'))
      .toMatchObject([{ id: 'approval', file: { path: 'new.txt', status: 'added' } }]);
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: result }).tasks[0].state).toBe('needs');
    const later = { ...solo('b'), chatId: 'chat-a' };
    const laterRead = { ...result, runId: 'b', chatId: 'chat-a' };
    const two = snapshot(solo('a'), later);
    const conversations = soloConversations(two, { a: result, b: laterRead });
    expect(conversations.a.entries.some((entry) => entry.kind === 'ask-edit')).toBe(false);
    expect(conversations.b.entries.some((entry) => entry.kind === 'ask-edit')).toBe(true);
    const recovering = soloConversations(two, {
      a: { ...result, activeRecoveryRunId: 'a' }, b: { ...laterRead, activeRecoveryRunId: 'a' },
    });
    expect(recovering.a.entries.some((entry) => entry.kind === 'ask-edit')).toBe(true);
    expect(recovering.b.entries.some((entry) => entry.kind === 'ask-edit')).toBe(false);
  });

  // Walk of 17 Dec: the list and the header said "done" while a follow-up was working and waiting for an approval.
  it('lists a finished task as running while its chat works on a follow-up', () => {
    const snap = snapshot(solo('a', { status: 'Completed' }), solo('b', { status: 'Completed' }));
    const reads = { a: { ...read('a', 'x', 'a.txt'), status: 'Completed', chatBusy: true }, b: { ...read('b', 'y', 'b.txt'), status: 'Completed', chatBusy: false } };
    const { tasks } = workspaceFromSnapshot(snap, { project: 'p', sample: false }, reads);
    // The chat's id is how an approval says who asks.
    expect(tasks.map((t) => t.chatId)).toEqual(['chat-a', 'chat-b']);
    expect(tasks.map((t) => [t.state, t.note])).toEqual([['running', 'Solo · working'], ['done', 'Solo · Completed']]);
  });

  it('shows a recovered follow-up while retaining the original blocked run outcome', () => {
    const snap = snapshot(solo('a', { status: 'Blocked' }));
    const result = { ...read('a', 'recovered', 'a.txt'), status: 'Blocked', chatBusy: false, recoveryEntry: 'u2',
      nativeEvents: [
        { entry: 'u1', role: 'user' }, { role: 'assistant', stopReason: 'error' },
        { entry: 'u2', role: 'user' }, { role: 'assistant', stopReason: 'stop' },
      ] };
    const { tasks } = workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: result });
    expect(tasks[0]).toMatchObject({ state: 'idle', note: 'Solo · reply completed · original run blocked' });
    const failed = { ...result, nativeEvents: [...result.nativeEvents.slice(0, 3), { role: 'assistant', stopReason: 'error' }] };
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: failed }).tasks[0].state).toBe('blocked');
    const steering = { ...result, recoveryEntry: null };
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: steering }).tasks[0].state).toBe('blocked');
  });

  it('uses the receipt for the specific run when two runs share a chat', () => {
    const snap = snapshot(solo('a', { chatId: 'shared', status: 'Blocked' }), solo('b', { chatId: 'shared', status: 'Blocked' }));
    const a = { ...read('a', 'recovered', 'a.txt'), chatId: 'shared', status: 'Blocked', chatBusy: false, recoveryCompleted: true };
    const b = { ...read('b', 'failed', 'b.txt'), chatId: 'shared', status: 'Blocked', chatBusy: false, recoveryCompleted: false };
    const tasks = workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a, b }).tasks;
    expect(tasks[0]).toMatchObject({ state: 'idle', note: 'Solo · reply completed · original run blocked' });
    expect(tasks[1]).toMatchObject({ state: 'blocked', note: 'Solo · Blocked' });
    const active = workspaceFromSnapshot(snap, { project: 'p', sample: false }, {
      a: { ...a, chatBusy: true, activeRecoveryRunId: 'a' },
      b: { ...b, chatBusy: true, activeRecoveryRunId: 'a' },
    }).tasks;
    expect(active[0].state).toBe('running');
    expect(active[1].state).toBe('blocked');
  });

  it('shows a successful retry as ready while retaining the stopped run outcome', () => {
    const snap = snapshot(solo('a', { status: 'Cancelled' }));
    const result = { ...read('a', 'recovered', 'a.txt'), status: 'Cancelled', chatBusy: false, recoveryCompleted: true };
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: result }).tasks[0])
      .toMatchObject({ state: 'idle', note: 'Solo · reply completed · original run stopped' });
    expect(workspaceFromSnapshot(snap, { project: 'p', sample: false }, { a: { ...result, recoveryCompleted: false } }).tasks[0].state)
      .toBe('stopped');
  });

  it('shows each solo run only its own messages', () => {
    const conv = soloConversations(snapshot(solo('a'), solo('b')), { a: read('a', 'did a', 'a.txt'), b: read('b', 'did b', 'b.txt') });
    expect(conv.a.entries.map((e) => [e.kind, (e as { text: string }).text])).toEqual([['you', 'Do a'], ['say', 'did a']]);
    expect(conv.b.entries.map((e) => (e as { text: string }).text)).toEqual(['Do b', 'did b']);
    expect(conv.a.running).toBe(true);
    expect(conv.a.nativeSession).toBeNull();
  });

  it('shows a terminal-owned session as running even when its earlier project run is done', () => {
    const item = { ...read('a', 'did a', 'a.txt'), status: 'Completed', chatBusy: true };
    expect(soloConversations(snapshot(solo('a', { status: 'Completed' })), { a: item }).a.running).toBe(true);
  });

  it('names the model the engine recorded on the run, and the model it was handed over from (audit #13)', () => {
    const conv = soloConversations(snapshot(solo('a'), solo('b')), {
      a: { ...read('a', 'did a', 'a.txt'), runModel: 'Claude', fallbackFrom: null },
      b: { ...read('b', 'did b', 'b.txt'), runModel: 'Claude', fallbackFrom: 'GPT' },
    });
    expect(conv.a.model).toBe('Claude');
    expect(conv.b.model).toBe('Claude, handed over from GPT');
  });

  it('names the exact model Pi reported and its context share, over the subscription (Manager on 7f5bbd1)', () => {
    const conv = soloConversations(snapshot(solo('a'), solo('b')), {
      a: { ...read('a', 'did a', 'a.txt'), runModel: 'GPT', modelId: 'gpt-5.5', contextPercent: 24 },
      b: { ...read('b', 'did b', 'b.txt'), runModel: 'GPT' },
    });
    expect([conv.a.model, conv.a.contextPercent]).toEqual(['gpt-5.5', 24]);
    expect([conv.b.model, conv.b.contextPercent]).toEqual(['GPT', null]);
  });

  it('shows each solo run only the files in its own patch', () => {
    const changes = soloChanges(snapshot(solo('a'), solo('b')), { a: read('a', 'did a', 'a.txt'), b: read('b', 'did b', 'b.txt') });
    expect(changes.a.files.map((f) => [f.path, f.added, f.removed])).toEqual([['a.txt', 1, 1]]);
    expect(changes.b.files.map((f) => f.path)).toEqual(['b.txt']);
  });

  it('shows successful direct writes when the solo task has no patch', () => {
    const result = { ...read('a', 'did a', 'a.txt'), patch: '', directEditPaths: ['index.html', 'style.css'] };
    const changes = soloChanges(snapshot(solo('a')), { a: result });
    expect(changes.a.files.map(({ path, added, removed }) => ({ path, added, removed }))).toEqual([
      { path: 'index.html', added: null, removed: null },
      { path: 'style.css', added: null, removed: null },
    ]);
  });

  it('includes verified later chat edits without duplicating files already recorded by the run', () => {
    const result = { ...read('a', 'did a', 'a.txt'), patch: '', directEditPaths: ['index.html'], chatEditPaths: ['index.html', 'followup.txt'] };
    const changes = soloChanges(snapshot(solo('a')), { a: result });
    expect(changes.a.files.map(({ path }) => path)).toEqual(['index.html', 'followup.txt']);
    expect(changes.a.files.map(({ status }) => status)).toEqual(['changed', 'changed']);
  });

  it('says what the automatic review is and whether it passed, and never offers a team review', () => {
    const tasks = (s: SoloTask) => workspaceFromSnapshot(snapshot(s), { project: 'p', sample: false }).tasks[0];
    expect(tasks(solo('a', { status: 'Checking', reviewPending: true }))).toMatchObject({ state: 'running', note: 'Solo · Checking · independent review running' });
    expect(tasks(solo('a', { status: 'Completed', review: 'Passed' }))).toMatchObject({ state: 'done', note: 'Solo · Completed · independent review passed' });
    expect(tasks(solo('a', { status: 'Blocked', review: 'Failed' }))).toMatchObject({ state: 'blocked', note: 'Solo · Blocked · independent review failed' });
  });

  // Manager on tour run 2 frame 005: a patch waiting for a person to apply it is "Ready to review" (the prototype's group),
  // never filed under Blocked.
  it('files a run that is ready to apply under Ready to review, with the engine word as its note', () => {
    const tasks = (s: SoloTask) => workspaceFromSnapshot(snapshot(s), { project: 'p', sample: false }).tasks[0];
    expect(tasks(solo('a', { status: 'Ready to apply' }))).toMatchObject({ state: 'review', note: 'Solo · Ready to apply' });
  });
});

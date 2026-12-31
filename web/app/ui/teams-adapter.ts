// One adapter from the engine contract (lib/teams-api.ts) to the frame's view model. When the real snapshot replaces the
// mock, only the caller's data source changes.
import type { EditPrompt, NativeConversation, Snapshot, SoloConversation, SoloTask, Task, Team } from '../../lib/teams-api';
import { changesFromNative, type TaskChanges } from './changes';
import { readSteps } from './steps';
import { conversationFromNative, parseUnifiedDiff, type ChatEntry, type Conversation } from './conversation';
import type { CalmTask, CalmWorkspace, TaskState } from './sample';
import { laneModelName } from './team-model';
import { gitApprovalTitle, isGitApproval } from './git-approval';

export function formatTokens(n: number): string {
  // Only abbreviate when it preserves the exact count; rounding can make a budget
  // below its limit look exhausted (or hide how far it has exceeded the limit).
  if (n >= 1_000_000 && n % 100_000 === 0) return `${n / 1_000_000}M`;
  if (n >= 1_000 && n < 1_000_000 && n % 1_000 === 0) return `${n / 1_000}k`;
  return n.toLocaleString('en-US');
}

const STATE: Record<Task['state'], TaskState> = {
  backlog: 'backlog', queued: 'queued', running: 'running', blocked: 'blocked', ready_for_review: 'review', complete: 'done', stopped: 'stopped',
};

function taskView(team: Team, task: Task, edits: EditPrompt[]): CalmTask {
  const lane = task.laneId ? team.lanes.find((l) => l.id === task.laneId) ?? null : null;
  // Applied-edit totals and the branch come from the engine at settlement; absent stays absent (no zero standing in).
  const measured = task.changes ? { added: task.changes.added, removed: task.changes.removed, files: task.changes.files } : {};
  // Code reads the lane's own worktree, a project of its own named by the lane's session (sweep T10); the last session's
  // when the lane is stopped. A lane working in the team's project has none, and Code reads the team's project.
  const laneProject = lane ? (lane.session ?? lane.previousSessions?.at(-1))?.projectId ?? null : null;
  const codeProject = laneProject && laneProject !== team.projectId ? laneProject : null;
  const base = { id: task.id, title: task.title, project: team.projectId, team: team.id, lane: lane?.name ?? null, branch: task.branch ?? null, where: lane?.environment ?? null, checkpointEntry: task.checkpoint?.entryId ?? null, ...(codeProject ? { codeProject } : {}), ...(lane ? { laneModel: laneModelName(lane) } : {}), ...measured };
  if (team.inbox.some((i) => i.taskId === task.id && i.reviewRecovery))
    return { ...base, state: 'needs', note: 'Check the interrupted review' };
  const asking = team.inbox.find((i) => i.status === 'pending' && i.taskId === task.id);
  if (asking) return { ...base, state: 'needs', note: asking.title };
  // A lane working on this task that waits on an edit prompt also needs you, until the edit is answered.
  const edit = lane && lane.taskId === task.id ? edits.find((e) => e.teamId === team.id && e.laneId === lane.id) : undefined;
  if (edit) return { ...base, state: 'needs', note: isGitApproval(edit.tool) ? gitApprovalTitle(edit.tool) : `Apply edit to ${edit.path}` };
  // The task's own progress line first; else the lane's status while it works on this task; else the source reference.
  const laneNote = lane && lane.taskId === task.id && lane.status ? lane.status : null;
  const note = task.progress || laneNote || task.sourceRef || '';
  return { ...base, state: STATE[task.state], note };
}

// A solo task is a project run outside any team; its engine status word decides the state and is shown as its note.
const SOLO: Record<string, TaskState> = {
  Queued: 'queued', Running: 'running', Checking: 'running', Delivering: 'running', Paused: 'paused', Blocked: 'blocked',
  'Ready to apply': 'review', Completed: 'done', Imported: 'done', Cancelled: 'stopped',
};
// A solo run's review is the engine's own independent review, not one a person answers: the note says whether it is
// running or how it ended (audit 4a4824d #6). A patch waiting for a person to apply it is Ready to review (the
// prototype's group; Manager on tour run 2), whatever the automatic review said.
// The status is the run's, which stays Completed while its chat works on a follow-up; the chat's own report wins then.
function ownsSoloApproval(snapshot: Snapshot, solo: SoloTask, read: SoloConversation): boolean {
  if (read.activeRecoveryRunId) return read.activeRecoveryRunId === solo.id;
  return [...(snapshot.soloTasks ?? [])].reverse().find((task) => task.chatId === solo.chatId)?.id === solo.id;
}

function soloView(solo: SoloTask, project: string, read?: SoloConversation, snapshot?: Snapshot): CalmTask {
  if (read && (read.runId !== solo.id || read.chatId !== solo.chatId)) read = undefined;
  if (solo.importedInterruption || read?.unknownRecovery?.imported) {
    return { id: solo.id, chatId: solo.chatId, title: solo.title, state: 'needs', note: 'Solo · check imported work', project, lane: null, branch: null };
  }
  const chatBusy = read?.chatBusy === true && (!read.activeRecoveryRunId || read.activeRecoveryRunId === solo.id);
  if (read && snapshot && ownsSoloApproval(snapshot, solo, read)
    && read.nativeApprovals?.some((approval) => approval.session === read.nativeSession?.sessionId)) {
    return { id: solo.id, chatId: solo.chatId, title: solo.title, state: 'needs', note: 'Solo · needs your approval', project, lane: null, branch: null };
  }
  if (chatBusy && SOLO[solo.status] !== 'running') {
    return { id: solo.id, chatId: solo.chatId, title: solo.title, state: 'running', note: 'Solo · working', project, lane: null, branch: null };
  }
  // A later reply may succeed even though the original run remains blocked or stopped. Preserve that history in the note.
  const events = read?.nativeEvents;
  const latestUser = events ? events.length - 1 - [...events].reverse().findIndex((entry) => entry.role === 'user') : -1;
  const recoveryWasLatest = latestUser >= 0 && !!read?.recoveryEntry && events?.[latestUser]?.entry === read.recoveryEntry;
  const latestAssistant = events?.slice(latestUser + 1).reverse().find((entry) => entry.role === 'assistant');
  if (!chatBusy && (solo.status === 'Blocked' || solo.status === 'Cancelled') && (read?.recoveryCompleted || (recoveryWasLatest && latestAssistant?.stopReason === 'stop'))) {
    return { id: solo.id, chatId: solo.chatId, title: solo.title, state: 'idle', note: `Solo · reply completed · original run ${solo.status === 'Cancelled' ? 'stopped' : 'blocked'}`, project, lane: null, branch: null };
  }
  const state = SOLO[solo.status] ?? 'blocked';
  const review = solo.reviewPending ? ' · independent review running' : solo.review ? ` · independent review ${solo.review.toLowerCase()}` : '';
  return { id: solo.id, chatId: solo.chatId, title: solo.title, state, note: `Solo · ${solo.status}${review}`, project, lane: null, branch: null };
}

/** Each solo task's conversation: the messages of its own run's chat, read by run id. */
/** A saved reply's steps as a spread: present only when the engine sent some. */
const stepsOf = (raw: unknown) => { const steps = readSteps(raw); return steps?.length ? { steps } : {}; };

export function soloConversations(snapshot: Snapshot, reads: Record<string, SoloConversation>): Record<string, Conversation> {
  const out: Record<string, Conversation> = {};
  for (const solo of snapshot.soloTasks ?? []) {
    const read = reads[solo.id];
    if (!read || read.runId !== solo.id || read.chatId !== solo.chatId) continue;
    const entries: ChatEntry[] = read.messages.map((m, i) => m.speaker === 'You'
      ? { kind: 'you', id: `${solo.id}:${i}`, text: m.text }
      : { kind: 'say', id: `${solo.id}:${i}`, by: m.speaker, text: m.text, ...stepsOf(m.steps) });
    for (const approval of ownsSoloApproval(snapshot, solo, read) ? read.nativeApprovals ?? [] : []) {
      if (approval.session !== read.nativeSession?.sessionId) continue;
      if (approval.tool === 'write' || approval.tool === 'edit') {
        for (const file of parseUnifiedDiff(approval.patch)) entries.push({ kind: 'ask-edit', id: approval.id, file, answer: null });
      } else {
        const command = typeof approval.input?.command === 'string' ? approval.input.command : null;
        const prefix = command === null ? '' : `Approve ${approval.tool}:\n${command}\n`;
        const explanation = prefix && approval.patch.startsWith(prefix) ? approval.patch.slice(prefix.length) : '';
        entries.push({ kind: 'ask-command', id: approval.id, command: command ?? approval.patch,
          why: explanation || 'This action needs your approval.', answer: null, choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] });
      }
    }
    // The exact model Pi reported wins over the subscription the run was started on (Manager on 7f5bbd1: "GPT" alone).
    const shown = read.modelId || read.runModel;
    const model = shown ? (read.fallbackFrom ? `${shown}, handed over from ${read.fallbackFrom}` : shown) : null;
    out[solo.id] = { running: (read.chatBusy === true && (!read.activeRecoveryRunId || read.activeRecoveryRunId === solo.id)) || SOLO[read.status] === 'running', initialRunActive: ['Queued', 'Running', 'Checking', 'Delivering'].includes(read.status), unknownRecovery: read.unknownRecovery, initialRetryEligible: read.initialRetryEligible === true, initialRetryIdentity: read.initialRetryIdentity, replyRetryEligible: read.replyRetryEligible === true, replyRetryIdentity: read.replyRetryIdentity, replyRetryNotStarted: read.replyRetryNotStarted === true, initialRetryReason: read.initialRetryReason, mailRecovery: read.mailRecovery, policy: null, contextPercent: read.contextPercent ?? null, entries, model, nativeSession: read.nativeSession ?? null, historyChatId: read.nativeSession ? read.chatId : null };
  }
  return out;
}

/** Each solo task's changed files, as recorded on its own run. */
export function soloChanges(snapshot: Snapshot, reads: Record<string, SoloConversation>): Record<string, TaskChanges> {
  const out: Record<string, TaskChanges> = {};
  for (const solo of snapshot.soloTasks ?? []) {
    const read = reads[solo.id];
    if (!read || read.runId !== solo.id || read.chatId !== solo.chatId) continue;
    const files: TaskChanges['files'] = parseUnifiedDiff(read.patch)
      .map((d) => ({ path: d.path, status: d.status, added: d.added, removed: d.removed, edits: [d], uncaptured: 0 }));
    for (const path of [...(read.directEditPaths ?? []), ...(read.chatEditPaths ?? [])]) {
      if (!files.some((file) => file.path === path)) {
        files.push({ path, status: 'changed', added: null, removed: null, edits: [], uncaptured: 1 });
      }
    }
    out[solo.id] = { files };
  }
  return out;
}

export function workspaceFromSnapshot(snapshot: Snapshot, opts: { project: string; sample: boolean }, solos: Record<string, SoloConversation> = {}): CalmWorkspace {
  const tasks = [...snapshot.teams.flatMap((team) => team.tasks.map((task) => taskView(team, task, snapshot.pendingEdits ?? []))),
    ...(snapshot.soloTasks ?? []).map((solo) => soloView(solo, opts.project, solos[solo.id], snapshot))];
  const used = snapshot.teams.reduce((n, t) => n + t.budget.used, 0);
  const hasUncapped = snapshot.teams.some((t) => t.budget.limit === 0);
  const limit = hasUncapped ? 0 : snapshot.teams.reduce((n, t) => n + t.budget.limit, 0);
  const estimated = snapshot.teams.some((t) => t.budget.estimated);
  // The limit is the sum of the teams' daily budgets as set in each team's settings, so the label says whose it is.
  const spendToday = snapshot.teams.length ? (hasUncapped
    ? `${estimated ? '~' : ''}${formatTokens(used)} team tokens · at least one team has no overall cap`
    : `${estimated ? '~' : ''}${formatTokens(used)} of ${formatTokens(limit)} team budget`) : '';
  const budget = snapshot.teams.length ? { used, limit, estimated } : null;
  return { sample: opts.sample, project: opts.project, tasks, spendToday, budget };
}

export type SessionRef = { projectId: string; sessionId: string };

/**
 * The session a task is read from: the lane working on it now, else the session its checkpoint was settled in
 * (TEAMS-API.md request 2). A worktree lane's session carries its own project ID.
 */
export function sessionFor(team: Team, task: Task): SessionRef | null {
  const lane = team.lanes.find((l) => l.taskId === task.id && l.session);
  if (lane?.session) return { projectId: lane.session.projectId ?? team.projectId, sessionId: lane.session.id };
  const ck = task.checkpoint?.sessionId;
  if (!ck) return null;
  const owner = team.lanes.find((l) => l.id === task.laneId)?.session;
  return { projectId: owner?.projectId ?? team.projectId, sessionId: ck };
}

/** Every session the frame needs read, once each. */
export function sessionRefs(snapshot: Snapshot): SessionRef[] {
  const seen = new Map<string, SessionRef>();
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const ref = sessionFor(team, task);
    if (ref && !seen.has(ref.sessionId)) seen.set(ref.sessionId, ref);
  }
  return [...seen.values()];
}

/**
 * The part of a shared lane session that belongs to one task. A lane reuses its session across tasks, so each task
 * owns the entries after the previous task's checkpoint up to its own; the task the lane holds now owns what follows
 * the last checkpoint. A checkpoint missing from the session read leaves the whole session, as before.
 */
export function taskSlice(team: Team, task: Task, native: NativeConversation): NativeConversation {
  const entries = native.entries ?? [];
  const at = (id: string | undefined) => (id ? entries.findIndex((e) => e.entry === id) : -1);
  const marks = team.tasks.filter((t) => t.checkpoint?.sessionId === native.session).map((t) => at(t.checkpoint?.entryId))
    .filter((i) => i >= 0).sort((a, b) => a - b);
  const own = task.checkpoint?.sessionId === native.session ? at(task.checkpoint.entryId) : -1;
  if (own >= 0) {
    const before = marks.filter((i) => i < own).pop() ?? -1;
    return { ...native, entries: entries.slice(before + 1, own + 1) };
  }
  if (team.lanes.some((l) => l.taskId === task.id)) {
    const last = marks.length ? marks[marks.length - 1] : -1;
    return { ...native, entries: entries.slice(last + 1) };
  }
  return native;
}

/**
 * Each task's conversation: its session (sessionFor) with its pending edits, plus the commands waiting in the team
 * inbox for that task.
 */
export function conversationsFromSnapshot(snapshot: Snapshot, natives: Record<string, NativeConversation>): Record<string, Conversation> {
  const out: Record<string, Conversation> = {};
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const ref = sessionFor(team, task);
    const native = ref ? natives[ref.sessionId] : undefined;
    const commands = team.inbox.filter((i) => i.taskId === task.id && i.kind === 'cmd' && i.status === 'pending');
    if (!native && !commands.length) continue;
    const session: NativeConversation = native ? taskSlice(team, task, native) : { version: 1, session: ref?.sessionId ?? '', revision: '', entries: [] };
    const lane = task.laneId ? team.lanes.find((l) => l.id === task.laneId) : undefined;
    out[task.id] = { ...conversationFromNative(session, snapshot.pendingEdits ?? [], { commands }),
      nativeSession: ref ? { projectId: ref.projectId, sessionId: ref.sessionId } : null,
      policy: lane ? { mode: lane.mode, lane: lane.name, laneId: lane.id, teamId: team.id } : null };
  }
  return out;
}

/** Each task's verified edits, from its session (sessionFor). A task whose session was not read has none. */
export function changesFromSnapshot(snapshot: Snapshot, natives: Record<string, NativeConversation>): Record<string, TaskChanges> {
  const out: Record<string, TaskChanges> = {};
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const ref = sessionFor(team, task);
    const native = ref ? natives[ref.sessionId] : undefined;
    if (native) out[task.id] = changesFromNative(taskSlice(team, task, native));
  }
  return out;
}

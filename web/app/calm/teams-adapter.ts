// One adapter from the engine contract (lib/teams-api.ts) to the frame's view model. When the real snapshot replaces the
// mock, only the caller's data source changes.
import type { NativeConversation, Snapshot, Task, Team } from '../../lib/teams-api';
import { changesFromNative, type TaskChanges } from './changes';
import { conversationFromNative, readUntypedSession, type Conversation } from './conversation';
import type { CalmTask, CalmWorkspace, TaskState } from './sample';

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

const STATE: Record<Task['state'], TaskState> = {
  backlog: 'backlog', queued: 'queued', running: 'running', blocked: 'blocked', ready_for_review: 'review', complete: 'done', stopped: 'stopped',
};

function taskView(team: Team, task: Task): CalmTask {
  const lane = task.laneId ? team.lanes.find((l) => l.id === task.laneId) ?? null : null;
  // Applied-edit totals and the branch come from the engine at settlement; absent stays absent (no zero standing in).
  const measured = task.changes ? { added: task.changes.added, removed: task.changes.removed, files: task.changes.files } : {};
  const base = { id: task.id, title: task.title, project: team.projectId, lane: lane?.name ?? null, branch: task.branch ?? null, checkpointEntry: task.checkpoint?.entryId ?? null, ...measured };
  const asking = team.inbox.find((i) => i.status === 'pending' && i.taskId === task.id);
  if (asking) return { ...base, state: 'needs', note: asking.title };
  // The task's own progress line first; else the lane's status while it works on this task; else the source reference.
  const laneNote = lane && lane.taskId === task.id && lane.status ? lane.status : null;
  const note = task.progress || laneNote || task.sourceRef || '';
  return { ...base, state: STATE[task.state], note };
}

export function workspaceFromSnapshot(snapshot: Snapshot, opts: { project: string; sample: boolean }): CalmWorkspace {
  const tasks = snapshot.teams.flatMap((team) => team.tasks.map((task) => taskView(team, task)));
  const used = snapshot.teams.reduce((n, t) => n + t.budget.used, 0);
  const limit = snapshot.teams.reduce((n, t) => n + t.budget.limit, 0);
  const estimated = snapshot.teams.some((t) => t.budget.estimated);
  const spendToday = snapshot.teams.length ? `${estimated ? '~' : ''}${formatTokens(used)} / ${formatTokens(limit)} tokens` : '';
  return { sample: opts.sample, project: opts.project, tasks, spendToday };
}

/**
 * Each task's conversation: the native session of the lane working on it (TEAMS-API.md, request 4) with its pending
 * edits, plus the commands waiting in the team inbox for that task. Sessions are passed as the server returned them, so
 * the untyped running calls are read here through readUntypedSession.
 */
export function conversationsFromSnapshot(snapshot: Snapshot, natives: Record<string, NativeConversation>): Record<string, Conversation> {
  const out: Record<string, Conversation> = {};
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const lane = team.lanes.find((l) => l.taskId === task.id && l.session);
    const native = lane?.session ? natives[lane.session.id] : undefined;
    const commands = team.inbox.filter((i) => i.taskId === task.id && i.kind === 'cmd' && i.status === 'pending');
    if (!native && !commands.length) continue;
    const session: NativeConversation = native ?? { version: 1, session: lane?.session?.id ?? '', revision: '', entries: [] };
    out[task.id] = conversationFromNative(session, snapshot.pendingEdits ?? [], { unresolved: readUntypedSession(native).unresolved, commands });
  }
  return out;
}

/** Each task's verified edits, from the native session of the lane working on it. A task with no session read has none. */
export function changesFromSnapshot(snapshot: Snapshot, natives: Record<string, NativeConversation>): Record<string, TaskChanges> {
  const out: Record<string, TaskChanges> = {};
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const lane = team.lanes.find((l) => l.taskId === task.id && l.session);
    const native = lane?.session ? natives[lane.session.id] : undefined;
    if (native) out[task.id] = changesFromNative(native);
  }
  return out;
}

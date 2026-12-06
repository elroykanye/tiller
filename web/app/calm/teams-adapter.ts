// One adapter from the engine contract (lib/teams-api.ts) to the frame's view model. When the real snapshot replaces the
// mock, only the caller's data source changes.
import type { Snapshot, Task, Team } from '../../lib/teams-api';
import type { CalmTask, CalmWorkspace, TaskState } from './sample';

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

const STATE: Record<Task['state'], TaskState> = {
  backlog: 'backlog', queued: 'queued', running: 'running', blocked: 'blocked', complete: 'done', stopped: 'stopped',
};

function taskView(team: Team, task: Task): CalmTask {
  const lane = task.laneId ? team.lanes.find((l) => l.id === task.laneId) ?? null : null;
  const asking = team.inbox.find((i) => i.status === 'pending' && i.taskId === task.id);
  if (asking) return { id: task.id, title: task.title, state: 'needs', note: asking.title, project: team.projectId, lane: lane?.name ?? null };
  const state = STATE[task.state];
  // The lane's status line describes the task it is working on; other tasks have no progress line in the contract.
  const note = lane && lane.taskId === task.id && lane.status ? lane.status : task.sourceRef ?? '';
  return { id: task.id, title: task.title, state, note, project: team.projectId, lane: lane?.name ?? null };
}

export function workspaceFromSnapshot(snapshot: Snapshot, opts: { project: string; sample: boolean }): CalmWorkspace {
  const tasks = snapshot.teams.flatMap((team) => team.tasks.map((task) => taskView(team, task)));
  const used = snapshot.teams.reduce((n, t) => n + t.budget.used, 0);
  const limit = snapshot.teams.reduce((n, t) => n + t.budget.limit, 0);
  const estimated = snapshot.teams.some((t) => t.budget.estimated);
  const spendToday = snapshot.teams.length ? `${estimated ? '~' : ''}${formatTokens(used)} / ${formatTokens(limit)} tokens` : '';
  return { sample: opts.sample, project: opts.project, tasks, spendToday };
}

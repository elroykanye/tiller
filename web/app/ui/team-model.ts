// Derived values for the team screens (board, lane panel, wizard, channel), read only from the engine contract
// (lib/teams-api.ts). Copy and rules follow the approved prototype (tasks/active/_HARNESS/tiller-redesign/prototype.html).
// Nothing here makes up a number: an unknown stays unknown and the screen says so.
import { counted } from './words';
import { gitApprovalTitle, isGitApproval } from './git-approval';
import type {
  Authority, Budget, Command, EditPrompt, InboxItem, Job, Lane, LaneSpec, ModelChoice, Rule, Rules, Source, Task, Team,
} from '../../lib/teams-api';
import { formatTokens } from './teams-adapter';
import type { TaskState } from './sample';

export type LaneShown = 'running' | 'waiting' | 'queued' | 'paused' | 'pausing' | 'stopped' | 'interrupted' | 'idle';
export type ManagerShown = 'running' | 'idle' | 'starting' | 'unknown' | 'waiting' | 'paused' | 'planning' | 'plan_stopped' | 'stopped';

export function gptUsage(budget: Budget): number {
  const providers = budget.providerUsage?.providers;
  return (providers?.['openai-codex'] ?? 0) + (providers?.GPT ?? 0);
}

/** Accept whole token counts, optionally grouped with commas; never guess decimal amounts. */
export function parseTokenAmount(text: string): number | null {
  const value = text.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)) return null;
  const amount = Number(value.replaceAll(',', ''));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export const STATE_LABEL: Record<LaneShown, string> = {
  waiting: 'waiting on you', running: 'running', idle: 'idle', queued: 'queued', paused: 'paused', pausing: 'pausing',
  stopped: 'stopped', interrupted: 'interrupted',
};
export const MANAGER_LABEL: Record<ManagerShown, string> = {
  paused: 'paused', waiting: 'waiting on you', running: 'working', idle: 'idle', starting: 'starting', unknown: 'status unavailable', planning: 'planning', plan_stopped: 'stopped · no plan', stopped: 'stopped',
};
/** The drawn symbol (DESIGN.md, Shapes) that goes with each lane state; always paired with its word. */
export const LANE_SYMBOL: Record<LaneShown | ManagerShown, TaskState> = {
  running: 'running', waiting: 'needs', queued: 'queued', paused: 'paused', pausing: 'paused', stopped: 'stopped',
  interrupted: 'stopped', idle: 'done', starting: 'queued', unknown: 'queued', planning: 'queued', plan_stopped: 'stopped',
};
export const CARD_LABEL: Record<TaskState, string> = {
  idle: 'Ready', needs: 'Needs you', running: 'Running', review: 'Ready to review', stopped: 'Stopped', done: 'Done', queued: 'Queued',
  backlog: 'Backlog', blocked: 'Blocked', paused: 'Paused',
};

export const MODES: { id: LaneSpec['mode']; label: string }[] = [
  { id: 'ask_edits', label: 'Ask before edits' }, { id: 'allow_edits', label: 'Edit auto' },
  { id: 'plan_first', label: 'Plan' }, { id: 'allow_all', label: 'Full auto' },
];
export const ENVS: { id: LaneSpec['environment']; label: string }[] = [
  { id: 'worktree', label: 'Git worktree' }, { id: 'docker', label: 'Docker' }, { id: 'project', label: 'This folder' },
];
export const WHO: Record<Authority, string> = { manager: 'Manager', ask: 'Ask me', never: 'Never' };
export const JOBS: { id: Job; label: string; detail: string }[] = [
  { id: 'hourly', label: 'Check every lane each hour', detail: 'posts one status line per lane in the channel' },
  { id: 'idle', label: 'Give an idle lane its next task', detail: 'the manager checks for work when lanes are idle' },
  { id: 'morning', label: 'Morning summary for you at 08:00', detail: 'what landed, what is blocked, what needs you' },
  { id: 'handover', label: 'Write a handover before a stop or compaction', detail: 'what is done, what is open, the next step' },
];
/** The Who-decides table. `lock` lists the authorities Tiller refuses for that rule, in code as well as on screen. */
export const AUTH: { k: Rule; label: string; detail: string; lock?: Authority[] }[] = [
  { k: 'routine', label: 'Answer a lane’s routine question', detail: 'which file, which test, how to name a branch' },
  { k: 'next', label: 'Give a lane its next task', detail: 'from the team’s work source' },
  { k: 'move', label: 'Move tasks between lanes', detail: '' },
  { k: 'cmd', label: 'Allow a command the lane’s rules don’t cover', detail: 'for example npm install ics' },
  { k: 'pr', label: 'Push a branch and open a pull request', detail: '' },
  // Merging always needs you, in every mode (TILLER-SPEC-0.1.0 [11]): neither the manager nor a blanket Never decides it.
  { k: 'merge', label: 'Merge a pull request', detail: 'after tests pass and the review agent signs off', lock: ['manager', 'never'] },
  { k: 'live', label: 'Write to a shared store or live infrastructure', detail: 'databases, Kubernetes, Redis, Keycloak', lock: ['manager'] },
  { k: 'msg', label: 'Message a person', detail: 'Slack, email, a Jira comment', lock: ['manager'] },
  { k: 'product', label: 'Make a product decision', detail: 'anything that changes what a customer sees' },
  { k: 'ticket', label: 'Create a ticket', detail: '' },
  { k: 'secret', label: 'Read a credentials file', detail: 'never, for any agent', lock: ['manager', 'ask'] },
];
export const AUTH_DEFAULT: Rules = {
  routine: 'manager', next: 'manager', move: 'manager', cmd: 'ask', pr: 'manager', merge: 'ask', live: 'ask', msg: 'ask',
  product: 'ask', ticket: 'ask', secret: 'never',
};

/** Returns the new rules, or null when Tiller refuses that authority for the rule. */
export function setAuth(rules: Rules, k: Rule, v: Authority): Rules | null {
  const row = AUTH.find((r) => r.k === k);
  if (!row || row.lock?.includes(v)) return null;
  return { ...rules, [k]: v };
}

export const openInbox = (team: Team): InboxItem[] => team.inbox.filter((i) => i.status === 'pending');
export const needsYouCount = (team: Team): number => openInbox(team).length;

/** One thing waiting on a person: a plan, stopped planning, an inbox question or an edit to answer. */
export type Decision = { key: string; teamId: string; title: string; taskId: string | null; kind: 'plan' | 'plan_stopped' | 'inbox' | 'edit' | 'edit_retry' | 'review_recovery' };

/**
 * Everything in a team that waits on a person, as the board's Needs you section shows it. The bell reads this same list,
 * so the two can never disagree (audit 4a4824d #10).
 */
export function teamDecisions(team: Team, pendingEdits: EditPrompt[]): Decision[] {
  const plan: Decision[] = team.plan && !team.plan.approved ? [{ key: `plan:${team.id}`, teamId: team.id, title: 'Approve the plan?', taskId: null, kind: 'plan' }] : [];
  if (teamManagerState(team) === 'plan_stopped') {
    plan.push({ key: `plan_stopped:${team.id}`, teamId: team.id, title: 'Manager stopped without a plan', taskId: null, kind: 'plan_stopped' });
  }
  const inbox = openInbox(team).filter((i) => i.kind !== 'plan')
    .map((i): Decision => ({ key: `inbox:${i.id}`, teamId: team.id, title: i.title, taskId: i.taskId, kind: 'inbox' }));
  const edits = pendingEdits.filter((e) => e.teamId === team.id).map((e): Decision => ({
    key: `edit:${e.id}`, teamId: team.id, title: isGitApproval(e.tool) ? gitApprovalTitle(e.tool) : e.tool === 'script_run' ? `Run script ${typeof e.input?.name === 'string' ? e.input.name : ''}?`.replace(' ?', '?') : `Apply edit to ${e.path}`, kind: 'edit',
    taskId: team.lanes.find((l) => l.id === e.laneId)?.taskId ?? null,
  }));
  const retries = team.tasks.filter((task) => task.editApproval && task.state === 'blocked' && retryTaskCommand(team, task)).map((task): Decision => ({
    key: `edit_retry:${task.id}`, teamId: team.id, title: retryTaskReason(task), taskId: task.id, kind: 'edit_retry',
  }));
  const recoveries: Decision[] = team.inbox.filter((item) => item.reviewRecovery).map((item) => ({
    key: `review_recovery:${item.id}`, teamId: team.id, title: 'Check the interrupted review', taskId: item.taskId, kind: 'review_recovery',
  }));
  return [...plan, ...inbox, ...edits, ...retries, ...recoveries];
}
const savedWithoutReport = (task: Task) => task.state === 'blocked' && task.report == null
  && !!task.checkpoint?.entryId && (task.changes?.files ?? 0) > 0;

export function retryTaskCommand(team: Team, task: Task) {
  if (team.state !== 'active' || !task.laneId || task.waitingForDecision) return null;
  if (task.state !== 'stopped' && !savedWithoutReport(task)
    && !(task.state === 'blocked' && task.editApproval?.reason === 'expired')) return null;
  if (!team.lanes.some((lane) => lane.id === task.laneId)) return null;
  if (task.interruptedClaim) return { kind: 'retry_task' as const, taskId: task.id, interruptedClaim: task.interruptedClaim };
  const entry = task.checkpoint?.entryId ?? task.lastReceivedEntryId;
  return entry ? { kind: 'retry_task' as const, taskId: task.id, checkpointEntryId: entry } : null;
}

export const retryTaskLabel = (task: Task) => task.editApproval ? 'Request fresh edit approval' : 'Retry task';
export function retryTaskReason(task: Task) {
  if (task.editApproval) return `Edit approval expired for ${task.editApproval.path}.`;
  if (savedWithoutReport(task)) return 'Verified edits were saved. Retry to verify the existing files and report the result.';
  return task.progress || 'This task stopped.';
}

/** Use a worktree only when the open project has been verified to support one. */
export function nextLaneSpec(team: Team, worktreeAvailable = false): LaneSpec {
  let n = 1;
  while (team.lanes.some((l) => l.name === `Lane ${n}`)) n++;
  const last = team.lanes[team.lanes.length - 1];
  return {
    name: `Lane ${n}`, model: last?.model ?? team.managerModel, scope: '', environment: worktreeAvailable ? 'worktree' : 'project', dockerImage: null,
    mode: 'ask_edits', dailyTokens: 0, deadline: null, showStatus: false,
  };
}
export const askCount = (team: Team): number => Object.values(team.rules).filter((v) => v === 'ask').length;

export function laneDisplayState(lane: Lane, team: Team): LaneShown {
  switch (lane.state) {
    case 'paused': case 'pausing': case 'stopped': case 'interrupted': case 'queued': return lane.state;
    case 'needs_you': return 'waiting';
    default:
      if (openInbox(team).some((i) => i.laneId === lane.id)) return 'waiting';
      return lane.state === 'running' || lane.session?.status === 'working' ? 'running' : 'idle';
  }
}

/** A failed setup with no session or claim can be started again after its settings are fixed. */
export function laneCanResume(lane: Lane, shown: LaneShown): boolean {
  return shown === 'paused' || shown === 'stopped'
    || (shown === 'interrupted' && !lane.taskId && !lane.mailSlot && !lane.session?.id);
}

export function teamManagerState(team: Team): ManagerShown {
  if (team.state === 'paused') return 'paused';
  if (team.state === 'stopped') return 'stopped';
  if (team.state === 'awaiting_approval' || openInbox(team).some((i) => i.kind === 'plan')) return 'waiting';
  // The engine parked the plan (planningStopped, 699bb00): the chip says what the channel's banner says (MGR 7 Dec).
  if (team.state === 'planning' && !team.plan && team.planningStopped === true) return 'plan_stopped';
  if (team.state === 'planning') return 'planning';
  switch (team.manager?.status) {
    case 'working': return 'running';
    case 'starting': return 'starting';
    case 'idle': return 'idle';
    // A cold Manager in an active team wakes on the next message.
    case 'stopped': return team.manager.lastError ? 'stopped' : 'idle';
    case 'stopping': case 'interrupted': return 'stopped';
    default: return 'unknown';
  }
}

export const modelLabel = (m: ModelChoice): string => ('strategy' in m ? 'Opposite vendor' : m.id);
/** A lane's model as every screen names it (sweep T2): the model its session runs on, the last session's once it stopped,
 *  and the lane's setting only before it ever ran. The setting itself is in Lane settings. */
export const laneModelName = (l: Pick<Lane, 'model' | 'session' | 'previousSessions'>): string => {
  const ran = (l.session ?? l.previousSessions?.at(-1))?.model;
  return ran?.id ? ran.id : modelLabel(l.model);
};
/** The Board's lane line: the same model name as every other screen (laneModelName), plus a note when the lane's model
 *  was picked as the opposite vendor of the manager's. */
export function laneModelText(l: Pick<Lane, 'model' | 'session' | 'previousSessions'>): string {
  const name = laneModelName(l);
  return 'strategy' in l.model && name !== modelLabel(l.model) ? `${name} · opposite vendor` : name;
}
const PROVIDER_NAMES: Record<string, string> = { 'openai-codex': 'ChatGPT', 'claude-code-cli': 'Claude' };
/** A Pi provider id as people know it; ids Tiller does not know are shown as they are. */
export const providerName = (id: string): string => PROVIDER_NAMES[id] ?? id;
/** Whole numbers of five digits or more get thousands separators ("511448" reads "511,448"); dates, times, years and
 *  short ids are left alone. */
export const readableNumbers = (text: string): string =>
  text.replace(/(?<![\d.,:\-/])\d{5,}(?![\d.,:\-/]\d)/g, (n) => Number(n).toLocaleString('en-US'));
export const envLabel = (l: Pick<LaneSpec, 'environment' | 'dockerImage'>): string =>
  ENVS.find((e) => e.id === l.environment)?.label ?? l.environment;
export const modeLabel = (m: LaneSpec['mode']): string => MODES.find((x) => x.id === m)?.label ?? m;
export function sourceLabel(s: Source): string {
  return s.kind === 'jira' ? 'reads Jira' : s.kind === 'goal' ? 'works from your goal'
    : s.kind === 'conversation' ? 'works from your chat' : 'your picked tasks';
}

export function budgetText(b: Budget, label?: string): string {
  const used = `${b.estimated ? '~' : ''}${formatTokens(b.used)}`;
  if (!(b.limit > 0)) return `${used} used · ${label ? 'no overall team cap' : 'no separate lane cap'}`;
  return `${used} / ${formatTokens(b.limit)}${label ? ` ${label}` : ''}`;
}
/** Ten steps of the prototype's budget scale; null when there is no cap to measure against. */
export function budgetSteps(b: Budget): boolean[] | null {
  if (!(b.limit > 0)) return null;
  const pct = Math.round((b.used / b.limit) * 100);
  return Array.from({ length: 10 }, (_, k) => (k + 1) * 10 <= pct + 5);
}
export const budgetHot = (b: Budget): boolean => b.limit > 0 && b.used / b.limit > 0.8;

export function laneName(team: Team, laneId: string | null): string {
  if (!laneId) return 'Manager';
  return team.lanes.find((l) => l.id === laneId)?.name ?? team.removedLanes?.find((l) => l.id === laneId)?.name ?? 'a removed lane';
}
export const inboxWho = (team: Team, item: InboxItem): string => laneName(team, item.laneId);
export function ruleTag(team: Team, item: InboxItem): string {
  if (item.kind === 'plan') return 'plan first';
  if (item.kind === 'budget') return 'budget';
  if (item.kind === 'premium_review') return 'one review';
  return `rule: ${WHO[team.rules[item.kind]]}`;
}

const TASK_STATE: Record<Task['state'], TaskState> = {
  backlog: 'backlog', queued: 'queued', running: 'running', blocked: 'blocked', ready_for_review: 'review', complete: 'done', stopped: 'stopped',
};
export function cardState(team: Team, task: Task): TaskState {
  if (openInbox(team).some((i) => i.taskId === task.id)) return 'needs';
  return TASK_STATE[task.state];
}

export function letterAuthor(team: Team, from: string): string {
  if (from === 'human') return 'You';
  if (from === 'service') return 'Tiller';
  const lane = team.lanes.find((l) => l.id === from) ?? team.removedLanes?.find((l) => l.id === from);
  return lane ? lane.name : 'Manager';
}
export const letterTarget = (team: Team, to: string): string | null => (to === 'team' ? null : letterAuthor(team, to));

/** The channel's @mention: the longest lane name that matches selects that lane; @manager or no mention goes to the team. */
export function parseMention(team: Team, raw: string): { to: string; text: string } | { error: string } {
  const v = raw.trim();
  if (!v.startsWith('@')) return { to: 'team', text: v };
  const low = v.slice(1).toLowerCase();
  const lane = [...team.lanes].sort((a, b) => b.name.length - a.name.length)
    .find((l) => low.startsWith(l.name.toLowerCase()) && /^(\s|$)/.test(low.slice(l.name.length)));
  if (lane) return { to: lane.id, text: v.slice(1 + lane.name.length).trim() };
  if (/^manager(\s|$)/.test(low)) return { to: 'team', text: v.slice(8).trim() };
  const name = v.slice(1).split(/\s/)[0];
  return { error: `There is no lane called “${name}”. Lanes: ${team.lanes.map((l) => l.name).join(', ') || 'none yet'}.` };
}

/** A lane can be removed only when nothing runs on it and nothing it asked is open (TEAMS-API.md, Lane inspector). */
export function removable(team: Team, lane: Lane): boolean {
  return !lane.taskId && !lane.mailSlot && !openInbox(team).some((i) => i.laneId === lane.id)
    && !team.tasks.some((t) => t.laneId === lane.id && t.state === 'running');
}
export function removeBlockedReason(team: Team, lane: Lane): string {
  return team.tasks.some((t) => t.laneId === lane.id && t.state === 'running') || lane.taskId ? 'stop its task first' : 'answer what it asks first';
}

/** Sends a command; a returned promise settles when the engine answered (a rejection carries its reason). */
export type Dispatch = (command: Command) => void | Promise<unknown>;

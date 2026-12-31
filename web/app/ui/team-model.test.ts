// The team screens' derived values, read only from the engine contract (lib/teams-api.ts).
import { describe, expect, it } from 'vitest';
import type { Lane, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import {
  askCount, budgetText, cardState, envLabel, inboxWho, laneDisplayState, laneModelName, letterAuthor, modelLabel, needsYouCount,
  MANAGER_LABEL, openInbox, parseMention, parseTokenAmount, retryTaskCommand, retryTaskReason, ruleTag, sourceLabel, teamManagerState,
} from './team-model';

const team = (): Team => structuredClone(mockSnapshot.teams[0]);
const lane = (t: Team, id: string): Lane => t.lanes.find((l) => l.id === id)!;

it('accepts whole token amounts with optional comma grouping without guessing malformed numbers', () => {
  expect(parseTokenAmount('12,000,000')).toBe(12_000_000);
  expect(parseTokenAmount('12000000')).toBe(12_000_000);
  for (const value of ['1,5', '1.5', '0', '9,00,000', '9007199254740992']) expect(parseTokenAmount(value)).toBeNull();
});

describe('retrying saved work', () => {
  it('retries a legacy blocked task with measured edits and a checkpoint when its result is missing', () => {
    const t = team();
    t.state = 'active';
    const task = {
      ...t.tasks[0], state: 'blocked' as const, laneId: 'ln-review', report: null,
      changes: { files: 2, added: 18, removed: 0 },
      checkpoint: { cwd: '/project', entryId: 'checkpoint', commit: null },
    };
    expect(retryTaskCommand(t, task)).toEqual({ kind: 'retry_task', taskId: task.id, checkpointEntryId: 'checkpoint' });
    expect(retryTaskReason(task)).toMatch(/Verified edits were saved/);
    expect(retryTaskCommand(t, { ...task, report: { outcome: 'blocked', summary: 'Waiting', entryId: 'report' } })).toBeNull();
    expect(retryTaskCommand(t, { ...task, checkpoint: null })).toBeNull();
  });
});

describe('lane display state', () => {
  it('shows a lane working while it answers a message without a task', () => {
    const t = team();
    const l = lane(t, 'ln-data');
    l.session!.status = 'working';
    expect(laneDisplayState(l, t)).toBe('running');
    l.session!.status = 'idle';
    expect(laneDisplayState(l, t)).toBe('idle');
  });
  it('maps the engine states to the prototype labels', () => {
    const t = team();
    expect(laneDisplayState(lane(t, 'ln-platform'), t)).toBe('waiting');
    expect(laneDisplayState(lane(t, 'ln-data'), t)).toBe('idle');
    expect(laneDisplayState(lane(t, 'ln-review'), t)).toBe('running');
    lane(t, 'ln-review').state = 'paused';
    expect(laneDisplayState(lane(t, 'ln-review'), t)).toBe('paused');
    lane(t, 'ln-review').state = 'pausing';
    expect(laneDisplayState(lane(t, 'ln-review'), t)).toBe('pausing');
    lane(t, 'ln-review').state = 'interrupted';
    expect(laneDisplayState(lane(t, 'ln-review'), t)).toBe('interrupted');
  });
  it('a running lane with an open inbox item waits on you; a paused one stays paused', () => {
    const t = team();
    lane(t, 'ln-data').state = 'running';
    t.inbox.push({ ...t.inbox[0], id: 'x', laneId: 'ln-data' });
    expect(laneDisplayState(lane(t, 'ln-data'), t)).toBe('waiting');
    lane(t, 'ln-data').state = 'paused';
    expect(laneDisplayState(lane(t, 'ln-data'), t)).toBe('paused');
  });
});

// Sweep T2 (14 Dec): the Build lane read "gpt-5-codex" on the Board and in the sidebar but "gpt-5.6-luna" in its task, and
// Review read "Opposite vendor" on the Board but "fable" in its task. One name, the model the lane's session runs on.
describe('a lane’s model name', () => {
  it('is the model its session runs on, the last session’s when stopped, and the setting before it ever ran', () => {
    const t = team();
    const l = structuredClone(t.lanes[0]);
    l.model = { strategy: 'opposite_vendor' };
    l.session = { ...l.session!, model: { provider: 'anthropic', id: 'fable' } };
    expect(laneModelName(l)).toBe('fable');
    l.previousSessions = [{ ...l.session, model: { provider: 'openai', id: 'gpt-5.6-luna' } }];
    l.session = null;
    expect(laneModelName(l)).toBe('gpt-5.6-luna');
    l.previousSessions = [];
    expect(laneModelName(l)).toBe('Opposite vendor');
  });
});

describe('labels', () => {
  it('names models, environments and sources from the contract, never a made-up name', () => {
    expect(modelLabel({ provider: 'openai', id: 'gpt-5-codex' })).toBe('gpt-5-codex');
    expect(modelLabel({ strategy: 'opposite_vendor' })).toBe('Opposite vendor');
    expect(envLabel({ environment: 'worktree', dockerImage: null })).toBe('Git worktree');
    expect(envLabel({ environment: 'project', dockerImage: null })).toBe('This folder');
    expect(envLabel({ environment: 'docker', dockerImage: 'sha256:abc' })).toBe('Docker');
    expect(sourceLabel({ kind: 'jira', query: 'x' })).toBe('reads Jira');
    expect(sourceLabel({ kind: 'goal', text: 'x' })).toBe('works from your goal');
    expect(sourceLabel({ kind: 'picked', taskIds: [] })).toBe('your picked tasks');
  });
  it('budget text uses raw tokens, flags an estimate, and never invents a cap', () => {
    expect(budgetText({ day: 'd', used: 182_000, limit: 400_000, estimated: false })).toBe('182k / 400k');
    expect(budgetText({ day: 'd', used: 4_999_999, limit: 5_000_000, estimated: false }, 'today')).toBe('4,999,999 / 5M today');
    expect(budgetText({ day: 'd', used: 5_000_001, limit: 5_000_000, estimated: false }, 'today')).toBe('5,000,001 / 5M today');
    expect(budgetText({ day: 'd', used: 439_000, limit: 2_000_000, estimated: true }, 'today')).toBe('~439k / 2M today');
    expect(budgetText({ day: 'd', used: 5_000, limit: 0, estimated: false })).toBe('5k used · no separate lane cap');
    expect(budgetText({ day: 'd', used: 5_000, limit: 0, estimated: false }, 'team budget today')).toBe('5k used · no overall team cap');
  });
  it('counts the rules that ask you', () => {
    expect(askCount(team())).toBe(6);
  });
});

describe('inbox', () => {
  it('names the asking lane, or the manager, and the rule', () => {
    const t = team();
    expect(inboxWho(t, t.inbox[0])).toBe('Frontend');
    expect(inboxWho(t, { ...t.inbox[0], laneId: null })).toBe('Manager');
    expect(inboxWho(t, { ...t.inbox[0], laneId: 'gone' })).toBe('a removed lane');
    expect(ruleTag(t, t.inbox[0])).toBe('rule: Ask me');
    expect(ruleTag(t, { ...t.inbox[0], kind: 'plan' })).toBe('plan first');
    expect(ruleTag(t, { ...t.inbox[0], kind: 'budget' })).toBe('budget');
  });
  it('needs-you counts open items once, the same way as the frame', () => {
    const t = team();
    expect(openInbox(t).length).toBe(2);
    t.inbox[0].status = 'answered';
    expect(needsYouCount(t)).toBe(1);
  });
  it('a card shows Needs you while its task has an open item', () => {
    const t = team();
    expect(cardState(t, t.tasks.find((x) => x.id === 'cal')!)).toBe('needs');
    expect(cardState(t, t.tasks.find((x) => x.id === 'icon')!)).toBe('review');
    expect(cardState(t, t.tasks.find((x) => x.id === 'png')!)).toBe('done');
  });
});

describe('manager column', () => {
  it('uses the manager session status while the team is active', () => {
    const t = team();
    t.manager!.status = 'working';
    expect(teamManagerState(t)).toBe('running');
    t.manager!.status = 'idle';
    expect(teamManagerState(t)).toBe('idle');
    t.manager!.status = 'starting';
    expect(teamManagerState(t)).toBe('starting');
    t.manager!.status = 'stopped';
    expect(teamManagerState(t)).toBe('idle');
    t.manager!.lastError = 'Could not start';
    expect(teamManagerState(t)).toBe('stopped');
    t.manager = null;
    expect(teamManagerState(t)).toBe('unknown');
  });
  it('is waiting while a plan awaits approval, paused when the team is', () => {
    const t = team();
    expect(teamManagerState(t)).toBe('running');
    t.state = 'awaiting_approval';
    expect(teamManagerState(t)).toBe('waiting');
    t.state = 'paused';
    expect(teamManagerState(t)).toBe('paused');
    t.state = 'planning';
    expect(teamManagerState(t)).toBe('planning');
  });
  // MGR 7 Dec (parked-banner.png): the chip read "planning" while the channel said the Manager stopped. While the engine
  // has the plan parked (planningStopped, 699bb00), the chip says what the banner says.
  it('is stopped with no plan while the engine has the plan parked, and planning again once it is retried', () => {
    const t = team();
    t.state = 'planning'; t.plan = null; t.planningStopped = true;
    expect(teamManagerState(t)).toBe('plan_stopped');
    expect(MANAGER_LABEL[teamManagerState(t)]).toBe('stopped · no plan');
    t.planningStopped = false;
    expect(teamManagerState(t)).toBe('planning');
  });
});

describe('channel', () => {
  it('resolves authors to names', () => {
    const t = team();
    expect(letterAuthor(t, 'human')).toBe('You');
    expect(letterAuthor(t, 'service')).toBe('Tiller');
    expect(letterAuthor(t, 'ln-platform')).toBe('Platform');
    expect(letterAuthor(t, 's-manager')).toBe('Manager');
  });
  it('an @mention selects a lane by its longest matching name; unknown names are refused', () => {
    const t = team();
    expect(parseMention(t, 'hello all')).toEqual({ to: 'team', text: 'hello all' });
    expect(parseMention(t, '@Platform run the tests')).toEqual({ to: 'ln-platform', text: 'run the tests' });
    expect(parseMention(t, '@manager status?')).toEqual({ to: 'team', text: 'status?' });
    expect(parseMention(t, '@Nobody hi')).toEqual({ error: 'There is no lane called “Nobody”. Lanes: Platform, Data, Frontend, Review.' });
    t.lanes.push({ ...lane(t, 'ln-data'), id: 'ln-data2', name: 'Data Two' });
    expect(parseMention(t, '@Data Two go')).toEqual({ to: 'ln-data2', text: 'go' });
  });
});

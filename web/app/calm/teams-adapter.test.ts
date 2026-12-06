// The sidebar's view of a team comes from the engine contract (lib/teams-api.ts) through one adapter, so swapping the mock
// for the real snapshot is mechanical.
import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../../lib/teams-api';
import { workspaceFromSnapshot, formatTokens } from './teams-adapter';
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
    const ws = workspaceFromSnapshot(snap(t), { project: 'p', sample: true });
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
    expect(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }).spendToday).toBe('439k / 2M tokens');
    t.budget.estimated = true;
    expect(workspaceFromSnapshot(snap(t), { project: 'p', sample: true }).spendToday).toBe('~439k / 2M tokens');
  });

  it('formats token counts compactly', () => {
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(41_000)).toBe('41k');
    expect(formatTokens(1_500_000)).toBe('1.5M');
  });

  it('carries no diff counts the contract does not supply', () => {
    const ws = workspaceFromSnapshot(snap(), { project: 'p', sample: true });
    expect(ws.tasks).toHaveLength(mockSnapshot.teams[0].tasks.length);
    expect(ws.tasks.every((x) => x.added === undefined && x.removed === undefined)).toBe(true);
  });

  it('keeps the sample label from the caller', () => {
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: true })).toMatchObject({ sample: true, project: 'p' });
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: true }).tasks.length).toBeGreaterThan(0);
    expect(workspaceFromSnapshot(snap(), { project: 'p', sample: false }).sample).toBe(false);
  });
});

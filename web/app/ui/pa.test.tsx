// PA (TILLER-SPEC-0.1.0 section 3, row 4): your main chat over all teams, with oversight of every team. The engine has
// no PA session yet, so the chat and its team recommendations are shown disabled with the reason; the oversight is
// what every team's own snapshot reports, across every project, never a figure Tiller makes up.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import { renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Snapshot, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { PaScreen, usePaOverview, type PaOverview } from './pa';
import type { TeamsClient } from './teams-client';

const team = (over: Partial<Team> = {}): Team => ({ ...structuredClone(mockSnapshot.teams[0]), ...over });

const overview = (rows: PaOverview['rows'], extra: Partial<PaOverview> = {}): PaOverview =>
  ({ status: 'live', rows, failed: [], reload: () => {}, ...extra });

describe('the PA screen', () => {
  it('lists every team of every project with what its snapshot reports', () => {
    const a = team({ id: 't1', name: 'Release', budget: { day: '2026-12-07', used: 120000, limit: 1000000, estimated: false } });
    const b = team({ id: 't2', name: 'Docs', budget: { day: '2026-12-07', used: 0, limit: 0, estimated: false }, inbox: [] });
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: a }, { projectId: 'p2', projectName: 'site', team: b }])} onOpenTeam={() => {}} />);
    const list = screen.getByRole('list', { name: 'Every team' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Release');
    expect(rows[0]).toHaveTextContent('tiller');
    expect(rows[0]).toHaveTextContent('120k / 1M team budget today');
    expect(rows[1]).toHaveTextContent('Docs');
    expect(rows[1]).toHaveTextContent('site');
    expect(rows[1]).toHaveTextContent('no daily cap');
  });

  it('counts each team’s lanes at work and the decisions waiting for you', () => {
    const t = team({ id: 't1', name: 'Release' });
    const working = t.lanes.filter((l) => l.state === 'running').length;
    const waiting = t.inbox.filter((i) => i.status === 'pending').length;
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: t }])} onOpenTeam={() => {}} />);
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent(`${working} of ${t.lanes.length} lanes working`);
    expect(row).toHaveTextContent(waiting === 1 ? '1 decision for you' : `${waiting} decisions for you`);
  });

  it('opens a team’s board from its row', async () => {
    const onOpenTeam = vi.fn();
    render(<PaScreen overview={overview([{ projectId: 'p1', projectName: 'tiller', team: team({ id: 't1', name: 'Release' }) }])} onOpenTeam={onOpenTeam} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open the Release board' }));
    expect(onOpenTeam).toHaveBeenCalledWith('p1', 't1');
  });

  it('offers a switch for a team in another project, since its board opens only from there', async () => {
    const onSwitch = vi.fn();
    render(<PaScreen overview={overview([{ projectId: 'p2', projectName: 'site', team: team({ id: 't2', name: 'Docs' }) }])} currentProject="p1" onOpenTeam={() => {}} onSwitchProject={onSwitch} />);
    expect(screen.queryByRole('button', { name: 'Open the Docs board' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to site for Docs' }));
    expect(onSwitch).toHaveBeenCalledWith('p2');
  });

  it('names a project it could not read instead of leaving its teams out silently', () => {
    render(<PaScreen overview={overview([], { failed: [{ projectId: 'p3', projectName: 'infra', error: 'HTTP 500' }] })} onOpenTeam={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('infra could not be read: HTTP 500');
  });

  it('says there are no teams yet when no project has one', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} />);
    expect(screen.getByText('No teams yet.')).toBeInTheDocument();
  });

  it('shows the PA chat disabled with the reason until the engine runs a PA session', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} />);
    const box = screen.getByRole('textbox', { name: 'Message PA' });
    expect(box).toBeDisabled();
    // The whole box is greyed with the reason inside it, so it never reads as a live chat whose Send is broken (frame 120).
    const shell = box.closest('.c-pa-box')!;
    expect(shell).toHaveAttribute('data-disabled', 'true');
    expect(shell).toContainElement(document.getElementById('c-pa-why'));
    expect(box).toHaveAccessibleDescription('PA needs its own session in the engine, which is not there yet. Until then this page shows what every team reports.');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('keeps a place for PA’s team recommendations, which need your approval', () => {
    render(<PaScreen overview={overview([])} onOpenTeam={() => {}} />);
    const section = screen.getByRole('region', { name: 'Team recommendations' });
    expect(section).toHaveTextContent('PA recommends a new team here and creates it only when you approve.');
  });
});

describe('reading every project for PA', () => {
  const snap = (teams: Team[]): Snapshot => ({ ...structuredClone(mockSnapshot), teams });
  it('reads each project’s team snapshot and keeps the project with each team', async () => {
    const snapshot = vi.fn(async (p: string) => (p === 'p1' ? snap([team({ id: 'a', name: 'A' })]) : snap([team({ id: 'b', name: 'B' })])));
    const client = { snapshot } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaOverview(client, [{ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' }], true));
    await waitFor(() => expect(result.current.status).toBe('live'));
    expect(result.current.rows.map((r) => [r.projectName, r.team.name])).toEqual([['one', 'A'], ['two', 'B']]);
    expect(snapshot).toHaveBeenCalledTimes(2);
  });

  it('lists a project whose read failed, with the engine’s error', async () => {
    const client = { snapshot: vi.fn(async (p: string) => { if (p === 'p2') throw new Error('HTTP 500'); return snap([team({ id: 'a', name: 'A' })]); }) } as unknown as TeamsClient;
    const { result } = renderHook(() => usePaOverview(client, [{ id: 'p1', name: 'one' }, { id: 'p2', name: 'two' }], true));
    await waitFor(() => expect(result.current.status).toBe('live'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.failed).toEqual([{ projectId: 'p2', projectName: 'two', error: 'HTTP 500' }]);
  });

  it('reads nothing while PA is not open', () => {
    const snapshot = vi.fn();
    renderHook(() => usePaOverview({ snapshot } as unknown as TeamsClient, [{ id: 'p1', name: 'one' }], false));
    expect(snapshot).not.toHaveBeenCalled();
  });
});

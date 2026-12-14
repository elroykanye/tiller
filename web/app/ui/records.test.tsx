// Records (TILLER-SPEC-0.1.0 section 5, row 5): the activity ledger the engine keeps (GET /api/activity), the decisions
// you answered and the handover notes lanes wrote (both from the team snapshots), and your standing rules, whose editor
// waits for the engine to store them. Tiller only reads and shows what the engine recorded.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { RecordsPanel } from './records';

const team = (over: Partial<Team> = {}): Team => ({ ...structuredClone(mockSnapshot.teams[0]), ...over });
const AT = Date.parse('2026-12-07T12:30:00Z');
const page = (entries: object[], before: number | null = null) => ({ entries, before, pending: [], deadlines: [] });

describe('the activity ledger', () => {
  it('lists what the engine recorded for this project, newest first, with when, what and the action', async () => {
    const read = vi.fn(async () => page([
      { at: AT, entity: 'artifact', id: 'doc-1', action: 'created', project: 'p1', offset: 9 },
      { at: AT - 60_000, entity: 'background task', id: 'bg-2', action: 'finished', offset: 8 },
    ]));
    render(<RecordsPanel project="p1" teams={[]} read={read} />);
    const list = await screen.findByRole('list', { name: 'Activity' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('artifact');
    expect(rows[0]).toHaveTextContent('created');
    expect(rows[1]).toHaveTextContent('background task finished');
    expect(read).toHaveBeenCalledWith('activity?project=p1');
  });

  it('says whose activity it lists, so a chat with no folder is not taken for a missing record (preview 14 Dec)', async () => {
    // Preview 3245ba7: a no-folder chat run that morning was in the ledger with project null, and the panel's newest line
    // was from 9 Dec with nothing saying the list covers the open project only.
    const read = vi.fn(async () => page([{ at: AT, entity: 'chats', id: 'c1', action: 'updated', project: 'p1', offset: 1 }]));
    render(<RecordsPanel project="p1" projectName="pi-workbench-int" teams={[]} read={read} />);
    await screen.findByRole('list', { name: 'Activity' });
    expect(screen.getByText('Activity in pi-workbench-int. Chats with no folder are not listed here.')).toBeTruthy();
  });

  it('names the task a line is about, never a raw id', async () => {
    const read = vi.fn(async () => page([
      { at: AT, entity: 'chat', id: 'bb1b7b24-5842-4c1e', action: 'created', chat: 'bb1b7b24-5842-4c1e', offset: 3 },
      { at: AT, entity: 'artifact', id: 'unknown-77aa', action: 'saved', offset: 2 },
    ]));
    render(<RecordsPanel project="p1" teams={[]} titles={{ 'bb1b7b24-5842-4c1e': 'Tour: add a notes file' }} read={read} />);
    const rows = within(await screen.findByRole('list', { name: 'Activity' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Tour: add a notes file');
    expect(rows[0]).not.toHaveTextContent('bb1b7b24');
    expect(rows[1]).not.toHaveTextContent('unknown-77aa');
  });

  it('pages back with the engine’s cursor', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce(page([{ at: AT, entity: 'artifact', id: 'a', action: 'created', offset: 200 }], 101))
      .mockResolvedValueOnce(page([{ at: AT - 1000, entity: 'artifact', id: 'b', action: 'saved', offset: 100 }]));
    render(<RecordsPanel project="p1" teams={[]} read={read} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Older activity' }));
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Activity' })).getAllByRole('listitem')).toHaveLength(2));
    expect(read).toHaveBeenLastCalledWith('activity?project=p1&before=101');
    expect(screen.queryByRole('button', { name: 'Older activity' })).toBeNull();
  });

  it('says the ledger could not be read, with the engine’s error, instead of an empty list', async () => {
    render(<RecordsPanel project="p1" teams={[]} read={vi.fn(async () => { throw new Error('Ledger reader interrupted.'); })} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The activity ledger could not be read: Ledger reader interrupted.');
    expect(screen.queryByText('Nothing recorded yet.')).toBeNull();
  });

  it('says so when nothing is recorded yet', async () => {
    render(<RecordsPanel project="p1" teams={[]} read={vi.fn(async () => page([]))} />);
    expect(await screen.findByText('Nothing recorded yet.')).toBeInTheDocument();
  });
});

describe('the decision log', () => {
  it('lists the decisions you answered, with the answer and the team, so nothing is asked twice', async () => {
    const t = team({ name: 'Release', inbox: [
      { id: 'q1', laneId: null, taskId: null, kind: 'merge', title: 'Merge the restore fix?', at: '2026-12-07T11:00:00Z', proposed: '', tried: '', recommendation: '', choices: [{ id: 'y', label: 'Merge' }], status: 'answered', answer: 'Merge' },
      { id: 'q2', laneId: null, taskId: null, kind: 'merge', title: 'Still waiting', proposed: '', tried: '', recommendation: '', choices: [], status: 'pending', answer: null },
    ] as Team['inbox'] });
    render(<RecordsPanel project="p1" teams={[t]} read={vi.fn(async () => page([]))} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Decisions' }));
    const list = screen.getByRole('list', { name: 'Decisions' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('Merge the restore fix?');
    expect(list).toHaveTextContent('You answered: Merge');
    expect(list).toHaveTextContent('Release');
  });
});

describe('handover notes', () => {
  it('lists each lane’s handover note with its lane and team, and says when there are none', async () => {
    const t = team({ name: 'Release' });
    t.lanes = t.lanes.map((l, i) => ({ ...l, handover: i === 0 ? 'Restore fix at turn 3; tests next.' : null }));
    const { unmount } = render(<RecordsPanel project="p1" teams={[t]} read={vi.fn(async () => page([]))} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Handovers' }));
    const list = screen.getByRole('list', { name: 'Handover notes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent(`${t.lanes[0].name} · Release`);
    expect(list).toHaveTextContent('Restore fix at turn 3; tests next.');
    unmount();
    render(<RecordsPanel project="p1" teams={[team({ lanes: [] })]} read={vi.fn(async () => page([]))} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Handovers' }));
    expect(screen.getByText(/No handover notes yet/)).toBeInTheDocument();
  });
});

describe('your standing rules', () => {
  it('shows the editor disabled with the reason until the engine stores rules', async () => {
    render(<RecordsPanel project="p1" teams={[]} read={vi.fn(async () => page([]))} />);
    await userEvent.click(screen.getByRole('radio', { name: 'Rules' }));
    const editor = screen.getByRole('textbox', { name: 'Your standing rules' });
    expect(editor).toBeDisabled();
    expect(editor).toHaveAccessibleDescription(/The engine does not store a rules file yet/);
  });
});

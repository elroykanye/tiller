// The sidebar's team block (prototype.html teamSide()): always visible under the task groups, it names the team, opens
// and closes the board, lists every lane with its state and model, counts decisions waiting on you, and adds a lane.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import { teamDecisions } from './team-model';

const models = [{ provider: 'openai', id: 'gpt-5-codex' }, { provider: 'anthropic', id: 'claude-opus' }];
const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models };
const nav = () => screen.getByRole('navigation', { name: 'Tasks' });
const block = () => within(nav()).getByRole('region', { name: /^Team/ });

describe('the team block in the sidebar', () => {
  it('names the team and lists every lane with its state and model', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    const b = block();
    expect(within(b).getByRole('heading', { name: /Team · Release sprint/ })).toBeInTheDocument();
    // Lane states come from laneDisplayState over the mock snapshot (teams-mock.ts): Platform needs_you, Data idle, Review running.
    expect(within(b).getByRole('button', { name: 'Platform, waiting on you: open its settings' })).toBeInTheDocument();
    expect(within(b).getByRole('button', { name: 'Data, idle: open its settings' })).toHaveTextContent('claude-sonnet · ');
    expect(within(b).getByRole('button', { name: 'Review, running: open its settings' })).toHaveTextContent('claude-opus') // the model its session runs on (sweep T2), not the setting;
    const waiting = teamDecisions(mockSnapshot.teams[0], []).length;
    expect(within(b).getByRole('button', { name: new RegExp(`^${waiting} waiting in Needs you`) })).toBeInTheDocument();
  });

  it('opens and closes the board from the block', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    // Sweep B14: the link read "Open board" or "Close board" in the same spot; it is one Board toggle that shows when pressed.
    const toggle = within(block()).getByRole('button', { name: 'Team board' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(within(screen.getByRole('main')).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
    expect(within(block()).getByRole('button', { name: 'Team board' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(block()).getByRole('button', { name: 'Team board' }));
    expect(within(screen.getByRole('main')).queryByRole('region', { name: 'Lane Platform' })).not.toBeInTheDocument();
  });

  it('opens a lane\'s settings on the board from its row, and marks the row', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    await user.click(within(block()).getByRole('button', { name: /^Data, idle/ }));
    expect(screen.getByRole('complementary', { name: 'Lane Data settings' })).toBeInTheDocument();
    expect(within(block()).getByRole('button', { name: /^Data, idle/ })).toHaveAttribute('aria-current', 'true');
  });

  it('opens Needs you from the waiting row', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    await user.click(within(block()).getByRole('button', { name: /waiting in Needs you/ }));
    expect(screen.getByRole('dialog', { name: 'Needs you' })).toBeInTheDocument();
  });

  it('adds a lane with the same spec the board uses', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn(() => Promise.resolve());
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand }} />);
    await user.click(within(block()).getByRole('button', { name: 'Add lane' }));
    expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', expect.objectContaining({ kind: 'add_lane', spec: expect.objectContaining({ name: 'Lane 1' }) }));
  });

  it('shows progress and an actionable error while adding a lane', async () => {
    const user = userEvent.setup();
    let reject!: (error: Error) => void;
    const onTeamCommand = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand }} />);
    await user.click(within(block()).getByRole('button', { name: 'Add lane' }));
    expect(within(block()).getByRole('button', { name: 'Adding lane…' })).toBeDisabled();
    expect(onTeamCommand).toHaveBeenCalledTimes(1);
    reject(new Error('Could not add the lane. Try again.'));
    expect(await within(block()).findByRole('alert')).toHaveTextContent('Could not add the lane. Try again.');
    expect(within(block()).getByRole('button', { name: 'Add lane' })).toBeEnabled();
  });

  it('offers to set up a team when there is none, and opens the new-team wizard', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={{ ...teams, teams: [] }} />);
    await user.click(within(block()).getByRole('button', { name: /Set up a manager and lanes/ }));
    expect(screen.getByRole('heading', { name: 'New team' })).toBeInTheDocument();
  });

  it('shows no team block without team data', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    expect(within(nav()).queryByRole('region', { name: /^Team/ })).not.toBeInTheDocument();
  });
});

// Run 4 item 5 (frame 102): a panel picked from the status bar on a task (Today → Usage) was still open when the board
// opened. A status-bar or command-menu pick opens the side panel where you are; the board starts without it.
describe('the board and the side panel', () => {
  it('opens the board without a panel picked on a task', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={{ ...sampleWorkspace, spendToday: '$1.20' }} team={teams} />);
    await user.click(screen.getByRole('button', { name: 'Spend today $1.20' }));
    const side = () => screen.getByRole('complementary', { name: 'Side panel' });
    expect(side().querySelector('h2')).toHaveTextContent('Usage');
    await user.click(within(block()).getByRole('button', { name: 'Team board' }));
    expect(side().querySelector('h2')).toBeNull();
  });
});

// Run 4 item 8 (frames at 1360x860): the team block sat under every group and was cut off at the bottom. The prototype
// draws it first (prototype.html renderSide: html = teamSide(), then the groups).
describe('where the team block sits', () => {
  it('comes before the task groups in the sidebar list', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    const firstGroup = within(nav()).getAllByRole('heading', { level: 2 }).find((h) => !block().contains(h));
    expect(firstGroup).toBeDefined();
    expect(block().compareDocumentPosition(firstGroup!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

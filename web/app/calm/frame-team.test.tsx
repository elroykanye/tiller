// The team screens mounted in the frame: Board in the main pane, the lane panel in the side, the wizard for a new team
// and for Team settings. Board commands go to routes.onTeamCommand; without it (sample data) nothing is sent and the
// frame says so.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [{ provider: 'openai', id: 'gpt-5-codex' }, { provider: 'anthropic', id: 'claude-opus' }] };
const openBoard = async (routes = {}) => {
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={routes} />);
  await user.click(screen.getByRole('button', { name: /^Board/ }));
  return user;
};

describe('the board in the frame', () => {
  it('opens the team board in the main pane from the Board button, and goes back to the task', async () => {
    const user = await openBoard();
    const main = screen.getByRole('main');
    expect(within(main).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Board/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button', { name: /Fix session restore/ })[0]);
    expect(within(screen.getByRole('main')).queryByRole('region', { name: 'Lane Platform' })).not.toBeInTheDocument();
  });

  it('opens a lane panel in the side when you pick a lane, and closes it', async () => {
    const user = await openBoard();
    await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data' }));
    const panel = screen.getByRole('complementary', { name: 'Lane Data settings' });
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Lane Data settings' })).not.toBeInTheDocument();
  });

  it('opens the wizard for a new team and for Team settings', async () => {
    const user = await openBoard();
    await user.click(screen.getByRole('button', { name: 'New team' }));
    expect(screen.getByRole('dialog', { name: 'New team' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Team settings' }));
    expect(screen.getByRole('dialog', { name: /^Team settings/ })).toBeInTheDocument();
  });

  it('sends board commands for the team through routes.onTeamCommand', async () => {
    const onTeamCommand = vi.fn();
    const user = await openBoard({ onTeamCommand });
    await user.click(screen.getByRole('button', { name: 'Hand over' }));
    expect(onTeamCommand).toHaveBeenCalledWith(mockSnapshot.teams[0].id, { kind: 'handover_team' });
  });

  it('sends nothing on sample data and says so', async () => {
    const user = await openBoard();
    await user.click(screen.getByRole('button', { name: 'Hand over' }));
    expect(screen.getByRole('contentinfo')).toHaveTextContent('Sample data: nothing was sent.');
  });
});

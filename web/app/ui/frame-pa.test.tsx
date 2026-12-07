// PA in the frame (row 4): a top-bar button opens PA in the main pane. It reads every registered project's teams through
// the engine client, and a team's row opens its board, or switches to its project when the team lives in another one.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import type { TeamsClient } from './teams-client';
import type { Snapshot } from '../../lib/teams-api';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [] };
const other: Snapshot = { ...structuredClone(mockSnapshot), teams: [{ ...structuredClone(mockSnapshot.teams[0]), id: 'docs', name: 'Docs team', projectId: 'site' }] };
const setup = () => {
  const snapshot = vi.fn(async (p: string) => (p === 'site' ? other : mockSnapshot));
  const pick = vi.fn();
  const projects = { list: [{ id: 'pi-workbench', name: 'tiller' }, { id: 'site', name: 'site' }], current: 'pi-workbench', pick, added: () => {} };
  render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={{ snapshot } as unknown as TeamsClient} />);
  return { snapshot, pick, user: userEvent.setup() };
};

describe('PA in the frame', () => {
  it('opens from the top bar and lists the teams of every project', async () => {
    const { snapshot, user } = setup();
    expect(snapshot).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    const main = screen.getByRole('main');
    const list = await within(main).findByRole('list', { name: 'Every team' });
    expect(within(list).getAllByRole('listitem').map((r) => r.querySelector('b')?.textContent)).toEqual(['Release sprint', 'Docs team']);
    expect(snapshot.mock.calls.map((c) => c[0])).toEqual(['pi-workbench', 'site']);
    expect(screen.getByRole('button', { name: 'PA: oversight of every team' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a team of the open project on its board', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await user.click(await screen.findByRole('button', { name: 'Open the Release sprint board' }));
    expect(within(screen.getByRole('main')).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
  });

  it('switches to the project of a team that lives in another one', async () => {
    const { pick, user } = setup();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await user.click(await screen.findByRole('button', { name: 'Switch to site for Docs team' }));
    expect(pick).toHaveBeenCalledWith('site');
  });

  it('is offered from the command menu', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}k{/Control}');
    await user.click(await screen.findByRole('option', { name: /Open PA/ }));
    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('textbox', { name: 'Message PA' })).toBeDisabled());
  });

  it('is not offered without an engine to read', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    expect(screen.queryByRole('button', { name: 'PA: oversight of every team' })).not.toBeInTheDocument();
  });
});

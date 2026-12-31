// The team screens mounted in the frame: Board in the main pane, the lane panel in the side, the wizard for a new team
// and for Team settings. Board commands go to routes.onTeamCommand; without it (sample data) nothing is sent and the
// frame says so.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from './test-render';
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
  it('scrolls the task list back to the team block when the board opens', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    const nav = screen.getByRole('navigation', { name: 'Tasks' });
    const viewport = nav.querySelector<HTMLElement>('.mantine-ScrollArea-viewport')!;
    let top = 0;
    Object.defineProperty(viewport, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    viewport.scrollTop = 240;
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    expect(viewport.scrollTop).toBe(0);
  });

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
    await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data settings' }));
    const panel = screen.getByRole('complementary', { name: 'Lane Data settings' });
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Lane Data settings' })).not.toBeInTheDocument();
  });

  it('gives the board the side panel\'s width until you pick a lane or a panel, and the task view keeps it', async () => {
    // The side panel opens in its own resizable pane, so it is read again after each change (plan 2a).
    const user = await openBoard();
    const side = () => screen.getByRole('complementary', { name: 'Side panel' });
    const changes = () => within(side()).getByRole('button', { name: 'Changes' });
    expect(within(side()).queryByRole('heading', { name: 'Changes' })).not.toBeInTheDocument();
    expect(changes()).toHaveAttribute('aria-pressed', 'false');
    await user.click(changes());
    expect(within(side()).getByRole('heading', { name: 'Changes' })).toBeInTheDocument();
    expect(changes()).toHaveAttribute('aria-pressed', 'true');
    await user.click(changes());
    expect(within(side()).queryByRole('heading', { name: 'Changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    expect(within(side()).getByRole('heading', { name: 'Changes' })).toBeInTheDocument();
  });

  it('opens the wizard for a new team and for Team settings', async () => {
    const user = await openBoard();
    await user.click(screen.getByRole('button', { name: 'New team' }));
    expect(screen.getByRole('dialog', { name: 'New team' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Team settings' }));
    expect(screen.getByRole('dialog', { name: /^Team settings/ })).toBeInTheDocument();
  });

  it('protects unsaved team settings from Escape and workspace shortcuts', async () => {
    const user = await openBoard();
    await user.click(screen.getByRole('button', { name: 'Team settings' }));
    const name = screen.getByLabelText('Team name');
    await user.clear(name); await user.type(name, 'Unfinished name');
    await user.keyboard('{Escape}');
    let confirm = screen.getByRole('dialog', { name: 'Discard unsaved team changes?' });
    fireEvent.click(confirm.parentElement!);
    expect(screen.queryByRole('dialog', { name: 'Discard unsaved team changes?' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Team name')).toHaveValue('Unfinished name');
    await user.keyboard('{Escape}');
    confirm = screen.getByRole('dialog', { name: 'Discard unsaved team changes?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Team name')).toHaveValue('Unfinished name');
    await user.keyboard('{Control>}k{/Control}');
    confirm = screen.getByRole('dialog', { name: 'Discard unsaved team changes?' });
    expect(screen.queryByRole('listbox', { name: 'Results' })).not.toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByRole('dialog', { name: /^Team settings/ })).not.toBeInTheDocument();
  });

  it('sends board commands for the team through routes.onTeamCommand', async () => {
    const onTeamCommand = vi.fn();
    const user = await openBoard({ onTeamCommand });
    await user.click(screen.getByRole('button', { name: 'Hand over' }));
    await user.click(screen.getByRole('button', { name: 'Hand over and stop' }));
    expect(onTeamCommand).toHaveBeenCalledWith(mockSnapshot.teams[0].id, { kind: 'handover_team' });
  });

  it('sends nothing on sample data and says so', async () => {
    const user = await openBoard();
    await user.click(screen.getByRole('button', { name: 'Hand over' }));
    await user.click(screen.getByRole('button', { name: 'Hand over and stop' }));
    expect(screen.getByRole('contentinfo')).toHaveTextContent('Sample data: nothing was sent.');
  });
});

describe('the keyboard on the board', () => {
  it('opens the board and a new team from the command menu (Ctrl K)', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('Board{Enter}');
    expect(within(screen.getByRole('main')).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('New team{Enter}');
    expect(screen.getByRole('dialog', { name: 'New team' })).toBeInTheDocument();
  });

  it('opens New team from the command menu over the board, even from a task', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('New team{Enter}');
    expect(screen.getByRole('dialog', { name: 'New team' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Board/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('leaves the board for the task when you jump to one with Ctrl and a digit', async () => {
    const user = await openBoard();
    await user.keyboard('{Control>}1{/Control}');
    expect(within(screen.getByRole('main')).queryByRole('region', { name: 'Lane Platform' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Board/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('closes the lane panel with Esc', async () => {
    const user = await openBoard();
    await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data settings' }));
    expect(screen.getByRole('complementary', { name: 'Lane Data settings' })).toBeInTheDocument();
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Lane Data settings' })).not.toBeInTheDocument();
  });

  it('offers no New team or Board command when there is no team data', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    await user.keyboard('{Control>}k{/Control}');
    const results = screen.getByRole('listbox', { name: 'Results' });
    expect(within(results).queryByText('New team')).not.toBeInTheDocument();
    expect(within(results).queryByText(/^Show the board/)).not.toBeInTheDocument();
  });
});

describe('Message from the lane details (audit #12)', () => {
  // Audit #12 (4a4824d): "Lane details → Message only closes the details. The lane ID is discarded." Acceptance: "Both
  // Message actions open the same composer, addressed to the selected lane."
  it('opens the team composer addressed to that lane, the same as the board menu does', async () => {
    const user = await openBoard();
    await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data settings' }));
    await user.click(within(screen.getByRole('complementary', { name: 'Lane Data settings' })).getByRole('button', { name: 'Message' }));
    const box = screen.getByRole('textbox', { name: 'Message the team' });
    expect(box).toHaveValue('@Data ');
    expect(box).toHaveFocus();

    await user.clear(box);
    await user.click(screen.getByRole('button', { name: 'Data menu' }));
    await user.click(screen.getByRole('menuitem', { name: /Message Data/ }));
    expect(screen.getByRole('textbox', { name: 'Message the team' })).toHaveValue('@Data ');
  });

  it('a second Message to the same lane fills the composer again after it was cleared', async () => {
    const user = await openBoard();
    const ask = async () => {
      await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data settings' }));
      await user.click(within(screen.getByRole('complementary', { name: 'Lane Data settings' })).getByRole('button', { name: 'Message' }));
    };
    await ask();
    await user.clear(screen.getByRole('textbox', { name: 'Message the team' }));
    await ask();
    expect(screen.getByRole('textbox', { name: 'Message the team' })).toHaveValue('@Data ');
  });
});

describe('an agent\'s own chat from the board (spec row 2)', () => {
  it('opens the lane\'s Pi session in Sessions from its name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sessions: [] }), { status: 200 })));
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn() }} />);
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    await user.click(within(screen.getByRole('region', { name: 'Lane Data' })).getByRole('button', { name: 'Data' }));
    expect(screen.getByRole('button', { name: 'Sessions' })).toHaveAttribute('aria-pressed', 'true');
    vi.unstubAllGlobals();
  });
});

it('uses the selected project capability when configuring a new lane', async () => {
  const user = userEvent.setup();
  const probe = vi.fn(async () => ({ available: false }));
  const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
  const projects = { list: [{ id: 'p1', name: 'Plain folder' }], current: 'p1', pick: vi.fn(), added: vi.fn() };
  render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} />);
  await user.click(screen.getByRole('button', { name: /^Board/ }));
  await user.click(screen.getByRole('button', { name: 'New team' }));
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('p1')));
  await user.click(screen.getByRole('radio', { name: /Start empty/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  const wizard = screen.getByRole('dialog', { name: 'New team' });
  await user.click(within(wizard).getByRole('button', { name: 'Add lane' }));
  expect(within(wizard).getByRole('combobox', { name: 'Runs in' })).toHaveValue('This folder');
});

it.each([[false, 'project'], [true, 'worktree']] as const)(
  'uses the open project capability when adding a lane from the sidebar', async (available, environment) => {
    const user = userEvent.setup();
    const probe = vi.fn(async () => ({ available }));
    const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
    const projects = { list: [{ id: 'p1', name: 'Project' }], current: 'p1', pick: vi.fn(), added: vi.fn() };
    const onTeamCommand = vi.fn(async () => {});
    render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} routes={{ onTeamCommand }} />);
    await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('p1')));
    await user.click(within(screen.getByRole('region', { name: /^Team/ })).getByRole('button', { name: 'Add lane' }));
    expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', expect.objectContaining({
      kind: 'add_lane', spec: expect.objectContaining({ environment }),
    }));
  });

it('does not reuse another project’s worktree result while a new check is pending', async () => {
  const user = userEvent.setup();
  let finishSecond!: (value: { available: boolean }) => void;
  const probe = vi.fn((id: string) => id === 'git-project'
    ? Promise.resolve({ available: true })
    : new Promise<{ available: boolean }>((resolve) => { finishSecond = resolve; }));
  const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
  const projects = { list: [{ id: 'git-project', name: 'Git' }, { id: 'plain', name: 'Plain' }], current: 'git-project', pick: vi.fn(), added: vi.fn() };
  const onTeamCommand = vi.fn(async () => {});
  const view = render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} routes={{ onTeamCommand }} />);
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('git-project')));
  view.rerender(<CalmFrame workspace={sampleWorkspace} team={teams} projects={{ ...projects, current: 'plain' }} client={client} routes={{ onTeamCommand }} />);
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('plain')));
  await user.click(within(screen.getByRole('region', { name: /^Team/ })).getByRole('button', { name: 'Add lane' }));
  expect(onTeamCommand).not.toHaveBeenCalled();
  finishSecond({ available: false });
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', expect.objectContaining({
    kind: 'add_lane', spec: expect.objectContaining({ environment: 'project' }),
  }))));
});

it('checks again when adding a lane after the project Git state changes', async () => {
  const user = userEvent.setup();
  let available = true;
  const probe = vi.fn(async () => ({ available }));
  const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
  const projects = { list: [{ id: 'p1', name: 'Project' }], current: 'p1', pick: vi.fn(), added: vi.fn() };
  const onTeamCommand = vi.fn(async () => {});
  render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} routes={{ onTeamCommand }} />);
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('p1')));
  available = false;
  await user.click(within(screen.getByRole('region', { name: /^Team/ })).getByRole('button', { name: 'Add lane' }));
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', expect.objectContaining({
    kind: 'add_lane', spec: expect.objectContaining({ environment: 'project' }),
  }))));
  expect(probe.mock.calls.length).toBeGreaterThan(1);
});

it('rechecks Git before showing the board’s add-lane choice', async () => {
  const user = userEvent.setup();
  let available = true;
  const probe = vi.fn(async () => ({ available }));
  const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
  const projects = { list: [{ id: 'p1', name: 'Project' }], current: 'p1', pick: vi.fn(), added: vi.fn() };
  const onTeamCommand = vi.fn(async () => {});
  render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} routes={{ onTeamCommand }} />);
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledWith('p1')));
  available = false;
  await user.click(screen.getByRole('button', { name: /^Board/ }));
  await user.click(within(screen.getByRole('main')).getAllByRole('button', { name: 'Add lane' })[0]);
  const sheet = screen.getByRole('dialog', { name: 'Add a lane' });
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(sheet).toHaveTextContent('in this project folder')));
  await user.click(within(sheet).getByRole('button', { name: 'Add lane' }));
  expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', expect.objectContaining({
    kind: 'add_lane', spec: expect.objectContaining({ environment: 'project' }),
  }));
});

it('does not add a lane after the user switches projects during the check', async () => {
  const user = userEvent.setup();
  let finish!: (value: { available: boolean }) => void;
  let calls = 0;
  const probe = vi.fn(() => ++calls === 1 ? Promise.resolve({ available: true })
    : new Promise<{ available: boolean }>((resolve) => { finish = resolve; }));
  const client = { worktreeCapability: probe } as unknown as import('./teams-client').TeamsClient;
  const projects = { list: [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }], current: 'p1', pick: vi.fn(), added: vi.fn() };
  const onTeamCommand = vi.fn(async () => {});
  const view = render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client} routes={{ onTeamCommand }} />);
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledTimes(1)));
  await user.click(within(screen.getByRole('region', { name: /^Team/ })).getByRole('button', { name: 'Add lane' }));
  const finishFirstProject = finish;
  view.rerender(<CalmFrame workspace={sampleWorkspace} team={teams} projects={{ ...projects, current: 'p2' }} client={client} routes={{ onTeamCommand }} />);
  finishFirstProject({ available: true });
  await import('./test-render').then(({ waitFor }) => waitFor(() => expect(probe).toHaveBeenCalledTimes(3)));
  expect(onTeamCommand).not.toHaveBeenCalled();
});

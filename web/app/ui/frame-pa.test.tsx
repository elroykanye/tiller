// PA in the frame (row 4): a top-bar button opens PA in the side panel, beside whatever is open (Elroy, 7 Dec: "PA should
// open on the sidebar instead of like a chat on its own"). It reads every registered project's teams through
// the engine client, and a team's row opens its board, or switches to its project when the team lives in another one.
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from './test-render';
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

const side = () => screen.getByRole('complementary', { name: 'Side panel' });
// Every team is folded under PA's recommendations in the side panel; its summary opens it.
const openTeams = async (user: ReturnType<typeof userEvent.setup>) => user.click(await within(side()).findByText(/^Every team/, { selector: 'summary' }));

describe('PA in the frame', () => {
  it.each(['home', 'board'] as const)('keeps open PA beside the page, sharing the width, when the %s view narrows (sweep N2)', async (view) => {
    const originalWidth = window.innerWidth;
    const resize = (width: number) => act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      window.dispatchEvent(new Event('resize'));
    });
    resize(1360);
    try {
      const { user } = setup();
      if (view === 'board') await user.click(screen.getByRole('button', { name: 'Board: manager and lanes' }));
      const toggle = screen.getByRole('button', { name: 'PA: oversight of every team' });
      await user.click(toggle);
      expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeInTheDocument();
      expect(side().querySelector('[data-drawer]')).toBeNull();

      resize(900);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(within(side()).getByRole('textbox', { name: 'Message PA' }).closest('[data-drawer]')).toBeNull();
      expect(document.querySelector('[data-scrim]')).toBeNull();

      resize(1920);
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(within(side()).getByRole('textbox', { name: 'Message PA' }).closest('[data-drawer]')).toBeNull();
    } finally {
      resize(originalWidth);
    }
  });

  it('opens in the side panel beside the open task, and the PA button closes it again', async () => {
    const { user } = setup();
    const title = screen.getByRole('heading', { level: 1 }).textContent;
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    expect(within(side()).getByRole('heading', { name: 'PA' })).toBeInTheDocument();
    expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeInTheDocument();
    // The task stays open in the main pane; PA is not a screen of its own.
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title!);
    expect(within(screen.getByRole('main')).queryByRole('textbox', { name: 'Message PA' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    expect(screen.queryByRole('textbox', { name: 'Message PA' })).toBeNull();
    expect(screen.getByRole('button', { name: 'PA: oversight of every team' })).toHaveAttribute('aria-pressed', 'false');
  });

  // Tour 299-300 at 900 (7 Dec): below 1000px the side panel is a drawer that closes on a press outside it, and the PA
  // button sits outside it in the title bar, so its press closed PA and its click opened it again: PA stayed over the
  // board and hid New team. The PA button closes the drawer it opened.
  it('closes again on a second click in the narrow drawer', async () => {
    const setWidth = (w: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); window.dispatchEvent(new Event('resize')); };
    const { user } = setup();
    setWidth(900);
    try {
      await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
      expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
      expect(screen.queryByRole('textbox', { name: 'Message PA' })).toBeNull();
      expect(screen.getByRole('button', { name: 'PA: oversight of every team' })).toHaveAttribute('aria-pressed', 'false');
    } finally { setWidth(1024); }
  });

  // Tour 134-136 (7 Dec): PA opened and closed on the board came back in the task's side panel when a task opened. Closed
  // PA stays closed: the task's side panel shows what it showed before PA.
  it('stays closed after it was closed on the board, and the task’s side panel shows its own panel again', async () => {
    const { user } = setup();
    // The chats home opens without a side panel (sweep H5), so a task is opened first.
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button').find((b) => b.hasAttribute('data-task'))!);
    const before = within(side()).getByRole('heading', { level: 2 }).textContent;
    await user.click(screen.getByRole('button', { name: 'Board: manager and lanes' }));
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button').find((b) => b.hasAttribute('data-task'))!);
    expect(screen.queryByRole('textbox', { name: 'Message PA' })).toBeNull();
    expect(within(side()).getByRole('heading', { level: 2 })).toHaveTextContent(before!);
  });

  // Sweep T1 (14 Dec): PA opened once stayed open beside every task opened after it, squeezing each task. Opening another
  // task closes PA; the task's side panel shows its own panel again.
  it('closes when you open another task, and the side panel shows that task’s own panel', async () => {
    const { user } = setup();
    // The chats home opens without a side panel (sweep H5), so a task is opened first.
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button').find((b) => b.hasAttribute('data-task'))!);
    const before = within(side()).getByRole('heading', { level: 2 }).textContent;
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeInTheDocument();
    const rows = within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button').filter((b) => b.hasAttribute('data-task'));
    await user.click(rows[1]);
    expect(screen.queryByRole('textbox', { name: 'Message PA' })).toBeNull();
    expect(screen.getByRole('button', { name: 'PA: oversight of every team' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(side()).getByRole('heading', { level: 2 })).toHaveTextContent(before!);
  });

  it('opens from the top bar and lists the teams of every project', async () => {
    const { snapshot, user } = setup();
    expect(snapshot).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await openTeams(user);
    const list = await within(side()).findByRole('list', { name: 'Every team' });
    expect(within(list).getAllByRole('listitem').map((r) => r.querySelector('b')?.textContent)).toEqual(['Release sprint', 'Docs team']);
    expect(snapshot.mock.calls.map((c) => c[0])).toEqual(['pi-workbench', 'site']);
    expect(screen.getByRole('button', { name: 'PA: oversight of every team' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('opens a team of the open project on its board', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await openTeams(user);
    await user.click(await screen.findByRole('button', { name: 'Open the Release sprint board' }));
    expect(within(screen.getByRole('main')).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
  });

  it('switches to the project of a team that lives in another one', async () => {
    const { pick, user } = setup();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    await openTeams(user);
    await user.click(await screen.findByRole('button', { name: 'Switch to site for Docs team' }));
    expect(pick).toHaveBeenCalledWith('site');
  });

  it('is offered from the command menu', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}k{/Control}');
    await user.click(await screen.findByRole('option', { name: /Open PA/ }));
    await waitFor(() => expect(within(side()).getByRole('textbox', { name: 'Message PA' })).toBeDisabled());
  });

  it('is not offered without an engine to read', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    expect(screen.queryByRole('button', { name: 'PA: oversight of every team' })).not.toBeInTheDocument();
  });
});

// Rows 4 and 6 in the frame: the PA chat is live when the engine has PA, and PA's recommendations and requests to run a
// connector tool pop up as cards and stay in Needs you (shapes: attention.test.tsx, teams-client.test.ts).
describe('PA and approvals that need you', () => {
  const rec = { id: 'r1', kind: 'new_team', title: 'Create Docs team?', proposed: 'The docs are stale.', recommendation: 'Approve the proposed team if its settings match your intent.',
    choices: [{ id: 'approve', label: 'Create team' }, { id: 'reject', label: 'Do not create' }], projectId: 'pi-workbench', sessionId: 's1', entryId: 'e1' };
  const approval = { id: '.tmpAb1', project: 'pi-workbench', owner: 'nobody', kind: 'lane', request: { nonce: 'n-1', tool: 'jira_search', input: { jql: 'project = SD' } } };
  const live = () => {
    const client = {
      snapshot: vi.fn(async () => mockSnapshot),
      pa: vi.fn(async () => ({ chatId: 'pa-1', sessionId: 'pa-1', state: 'idle' })),
      chats: vi.fn(async () => ({ chats: [{ id: 'pa-1', title: 'PA', model: 'GPT', busy: false, messages: [] }], runs: [] })),
      sendChat: vi.fn(async () => ({})), paGrants: vi.fn(async () => []),
      paInbox: vi.fn(async () => [rec]), paChoose: vi.fn(async () => ({})),
      approvals: vi.fn(async () => [approval]), decideApproval: vi.fn(async () => ({})),
    };
    const projects = { list: [{ id: 'pi-workbench', name: 'tiller' }], current: 'pi-workbench', pick: vi.fn(), added: () => {} };
    render(<CalmFrame workspace={sampleWorkspace} team={teams} projects={projects} client={client as unknown as TeamsClient} />);
    return { client, user: userEvent.setup() };
  };

  it('pops up a PA recommendation as a card from PA, answered on PA’s route', async () => {
    const { client, user } = live();
    await waitFor(() => expect(client.paInbox).toHaveBeenCalled());
    // The teams' own questions come first; Later moves on to the next card until PA's.
    let popup = await screen.findByRole('dialog', { name: 'A decision for you' });
    for (let i = 0; i < 10 && !within(popup).queryByRole('article', { name: 'Create Docs team?' }); i++) {
      await user.click(within(popup).getByRole('button', { name: 'Later' }));
      popup = await screen.findByRole('dialog', { name: 'A decision for you' });
    }
    expect(within(popup).getByRole('article', { name: 'Create Docs team?' })).toBeInTheDocument();
    expect(popup).toHaveTextContent('PA asks · tiller');
    await user.click(within(popup).getByRole('button', { name: 'Create team' }));
    expect(client.paChoose).toHaveBeenCalledWith('r1', 'approve');
  });

  it('lists PA’s recommendation and a tool approval in Needs you, and denies the tool with its nonce', async () => {
    const { client, user } = live();
    await screen.findByRole('dialog', { name: 'A decision for you' });
    await user.click(screen.getByRole('button', { name: /need you$/ }));
    const needs = screen.getByRole('dialog', { name: 'Needs you' });
    expect(within(needs).getByRole('article', { name: 'Create Docs team?' })).toBeInTheDocument();
    const run = within(needs).getByRole('article', { name: 'Run jira_search?' });
    expect(run).toHaveTextContent('With {"jql":"project = SD"}');
    await user.click(within(run).getByRole('button', { name: 'Deny' }));
    expect(client.decideApproval).toHaveBeenCalledWith('.tmpAb1', 'n-1', false);
  });

  it('opens a live PA chat that sends what you type', async () => {
    const { client, user } = live();
    await user.click(screen.getByRole('button', { name: 'PA: oversight of every team' }));
    const box = within(side()).getByRole('textbox', { name: 'Message PA' });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, 'What is running?{Enter}');
    expect(client.sendChat).toHaveBeenCalledWith('pa-1', expect.objectContaining({ text: 'What is running?' }));
  });
});


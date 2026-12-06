// No visible control may do nothing when clicked (a user, 6 Dec: "i click stuff and it doesnt work"). The bell opens
// what needs you; a control that cannot act yet says why in visible text, not only in a tooltip; Start task sends the
// task to the team, or says what is missing.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [{ provider: 'openai-codex', id: 'gpt-5-codex' }] };
const noTeams = { teams: [], templates: mockSnapshot.templates, models: [] };
const visible = (el: Element) => !el.closest('.c-sr') && !el.classList.contains('c-sr');

/** Every enabled button on screen has a click handler React will run (or submits a form). */
const deadButtons = () => [...document.querySelectorAll('button')].filter((b) => {
  if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
  const key = Object.keys(b).find((k) => k.startsWith('__reactProps$'));
  const props = key ? (b as unknown as Record<string, Record<string, unknown>>)[key] : {};
  return !(props.onClick || props.onMouseDown || props.onPointerDown || (b.type === 'submit' && b.form));
}).map((b) => b.getAttribute('aria-label') ?? b.textContent);

describe('the bell', () => {
  it('opens the tasks that need you, and picking one opens it', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const waiting = sampleWorkspace.tasks.filter((t) => t.state === 'needs');
    expect(waiting.length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: `${waiting.length} need you` }));
    const list = screen.getByRole('dialog', { name: 'Needs you' });
    await user.click(within(list).getByRole('button', { name: new RegExp(waiting[0].title) }));
    expect(screen.queryByRole('dialog', { name: 'Needs you' })).not.toBeInTheDocument();
    expect(document.querySelector(`[data-task="${waiting[0].id}"]`)).toHaveAttribute('aria-current', 'true');
  });

  it('says nothing needs you when nothing does', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={{ ...sampleWorkspace, tasks: sampleWorkspace.tasks.filter((t) => t.state !== 'needs') }} />);
    await user.click(screen.getByRole('button', { name: '0 need you' }));
    expect(within(screen.getByRole('dialog', { name: 'Needs you' })).getByText('Nothing needs you right now.')).toBeInTheDocument();
  });
});

describe('controls that cannot act yet', () => {
  it('shows why New task is off in visible text next to it', () => {
    render(<CalmFrame workspace={{ ...sampleWorkspace, project: '', tasks: [] }} />);
    const button = screen.getByRole('button', { name: /New task/ });
    const why = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(why).toHaveTextContent('Add a project first.');
    expect(visible(why!)).toBe(true);
  });

  it('shows why Board is off in visible text next to it', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    const button = screen.getByRole('button', { name: /^Board/ });
    expect(button).toBeDisabled();
    const why = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(why).toHaveTextContent('No team yet');
    expect(visible(why!)).toBe(true);
  });
});

describe('Start task', () => {
  it('starts a solo task in the open project with the chosen subscription, and closes the sheet', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask, onTeamCommand: vi.fn() }} />);
    await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    const sheet = screen.getByRole('dialog', { name: 'New task' });
    expect(within(sheet).getByRole('button', { name: 'Start task' })).toBeDisabled();
    await user.type(within(sheet).getByLabelText('What should the agent do?'), 'Write the release notes');
    await user.click(within(sheet).getByRole('radio', { name: 'Claude' }));
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    expect(onStartTask).toHaveBeenCalledWith('Write the release notes', 'Claude');
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument();
  });

  it('starts on its own by default even when a team is shown', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn(); const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand, onStartTask }} />);
    await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    await user.type(screen.getByLabelText('What should the agent do?'), 'Tidy the README');
    await user.click(screen.getByRole('button', { name: 'Start task' }));
    expect(onStartTask).toHaveBeenCalledWith('Tidy the README', 'GPT');
    expect(onTeamCommand).not.toHaveBeenCalled();
  });

  it('runs on its own by default, and can add the task to the shown team instead', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn(); const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand, onStartTask }} />);
    await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    const sheet = screen.getByRole('dialog', { name: 'New task' });
    await user.type(within(sheet).getByLabelText('What should the agent do?'), 'Write the release notes');
    expect(within(sheet).getByRole('radio', { name: 'On its own' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` }));
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    expect(onTeamCommand).toHaveBeenCalledWith(teams.teams[0].id, { kind: 'add_task', title: 'Write the release notes', sourceRef: null });
    expect(onStartTask).not.toHaveBeenCalled();
  });

  it('with sample data says nothing was sent, instead of a button that does nothing', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    await user.type(screen.getByLabelText('What should the agent do?'), 'x');
    await user.click(screen.getByRole('button', { name: 'Start task' }));
    expect(screen.getByRole('status')).toHaveTextContent('Sample data: nothing was sent.');
  });
});

describe('no dead buttons', () => {
  it.each([
    ['sample data', { workspace: sampleWorkspace }],
    ['no project', { workspace: { ...sampleWorkspace, project: '', tasks: [] } }],
    ['live team', { workspace: sampleWorkspace, team: teams, routes: { onTeamCommand: vi.fn(), onStartTask: vi.fn() } }],
  ])('every enabled button has a click handler: %s', async (_name, props) => {
    const user = userEvent.setup();
    render(<CalmFrame {...props} />);
    expect(deadButtons()).toEqual([]);
    await user.click(screen.getAllByRole('button', { name: /need you/ })[0]);
    expect(deadButtons()).toEqual([]);
  });

  it('the New task sheet has no dead buttons', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn() }} />);
    await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    await user.type(screen.getByLabelText('What should the agent do?'), 'x');
    expect(deadButtons()).toEqual([]);
  });
});

describe('an edit waiting on the board, through the frame', () => {
  it('sends Allow from the board card to the engine route', async () => {
    const user = userEvent.setup();
    const onAnswerEdit = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={{ ...teams, pendingEdits: mockSnapshot.pendingEdits ?? [] }} routes={{ onAnswerEdit, onTeamCommand: vi.fn() }} />);
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    const card = screen.getByRole('article', { name: 'Apply edit to crates/desktop/src/session.rs' });
    await user.click(within(card).getByRole('button', { name: 'Allow' }));
    expect(onAnswerEdit).toHaveBeenCalledWith('ed-restore', 'Allowed');
  });
});

describe('a New task draft survives a rejection (engine check 0a73023, audit #9)', () => {
  // Engine check 0a73023: "Preserve the draft through rejection and clear it after a successful submission or explicit
  // discard." Audit #9: "Keep the original text and show retry beside it."
  const openSheet = async (user: ReturnType<typeof userEvent.setup>) => {
    if (!screen.queryByRole('dialog', { name: 'New task' })) await user.click(screen.getAllByRole('button', { name: /New task/ })[0]);
    return screen.getByRole('dialog', { name: 'New task' });
  };

  it('keeps a rejected solo task draft available for retry', async () => {
    const user = userEvent.setup();
    const send = vi.fn().mockRejectedValue(new Error('Fixture rejected task'));
    render(<CalmFrame workspace={sampleWorkspace} routes={{ onStartTask: send }} />);
    let sheet = await openSheet(user);
    const text = 'Keep this draft after rejection';
    await user.type(within(sheet).getByRole('textbox'), text);
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    sheet = await openSheet(user);
    expect(within(sheet).getByRole('textbox')).toHaveValue(text);
  });

  it('stays open after a rejection and shows the reason beside Start task', async () => {
    const user = userEvent.setup();
    const send = vi.fn().mockRejectedValue(new Error('Fixture rejected task'));
    render(<CalmFrame workspace={sampleWorkspace} routes={{ onStartTask: send }} />);
    const sheet = await openSheet(user);
    await user.type(within(sheet).getByRole('textbox'), 'x');
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Fixture rejected task');
    expect(screen.getByRole('dialog', { name: 'New task' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Start task' })).toBeEnabled();
  });

  it('keeps the draft when the sheet is closed, clears it after a successful start', async () => {
    const user = userEvent.setup();
    const send = vi.fn().mockResolvedValue(undefined);
    render(<CalmFrame workspace={sampleWorkspace} routes={{ onStartTask: send }} />);
    let sheet = await openSheet(user);
    await user.type(within(sheet).getByRole('textbox'), 'half written');
    await user.keyboard('{Escape}');
    sheet = await openSheet(user);
    expect(within(sheet).getByRole('textbox')).toHaveValue('half written');
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument());
    sheet = await openSheet(user);
    expect(within(sheet).getByRole('textbox')).toHaveValue('');
  });

  it('Discard clears the draft and closes', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} routes={{ onStartTask: vi.fn() }} />);
    let sheet = await openSheet(user);
    await user.type(within(sheet).getByRole('textbox'), 'not this one');
    await user.click(within(sheet).getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument();
    sheet = await openSheet(user);
    expect(within(sheet).getByRole('textbox')).toHaveValue('');
  });

  it('keeps a team task draft when the team command is rejected', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn().mockRejectedValue(new Error('Team changed; reload and retry'));
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand, onStartTask: vi.fn() }} />);
    const sheet = await openSheet(user);
    await user.type(within(sheet).getByRole('textbox'), 'team draft');
    await user.click(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` }));
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Team changed');
    expect(within(sheet).getByRole('textbox')).toHaveValue('team draft');
  });
});

describe('the bell and the board read the same decisions (audit #10)', () => {
  // Audit (4a4824d) #10: "With a team-level approval and no task row, the bell count, dialog and board must all show
  // the same actionable item."
  const budgetAsk = { id: 'ib-budget', laneId: null, taskId: null, kind: 'budget' as const, title: 'Raise the token budget to 600k?',
    proposed: 'Raise the limit', tried: 'Paused at 90%', recommendation: 'Raise once', choices: [{ id: 'yes', label: 'Raise' }, { id: 'no', label: 'Keep' }],
    status: 'pending' as const, answer: null };
  const quiet = { ...sampleWorkspace, tasks: sampleWorkspace.tasks.filter((t) => t.state !== 'needs') };
  const teamOnly = () => {
    const t = structuredClone(mockSnapshot.teams[0]);
    for (const i of t.inbox) i.status = 'answered';
    t.inbox.push(budgetAsk);
    return { teams: [t], templates: [], models: [], pendingEdits: [] };
  };

  it('counts a team-level approval with no task, lists it, and opens it on the board', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={quiet} team={teamOnly()} routes={{ onTeamCommand: vi.fn() }} />);
    await user.click(screen.getByRole('button', { name: '1 need you' }));
    const list = screen.getByRole('dialog', { name: 'Needs you' });
    await user.click(within(list).getByRole('button', { name: /Raise the token budget to 600k\?/ }));
    expect(screen.getByRole('article', { name: 'Raise the token budget to 600k?' })).toBeInTheDocument();
  });

  it('shows the same count as the board Needs you section, edits included', async () => {
    const user = userEvent.setup();
    const team = { ...teams, pendingEdits: mockSnapshot.pendingEdits ?? [] };
    render(<CalmFrame workspace={quiet} team={team} routes={{ onTeamCommand: vi.fn() }} />);
    const bell = screen.getByRole('button', { name: /need you$/ });
    const n = Number(bell.getAttribute('aria-label')!.split(' ')[0]);
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    const manager = screen.getByRole('region', { name: 'Manager' });
    expect(within(manager).getByText('Needs you').nextElementSibling).toHaveTextContent(String(n));
    expect(n).toBeGreaterThan(0);
  });

  it('counts a task waiting on a team question once, and picking it opens that task', async () => {
    const user = userEvent.setup();
    const t = structuredClone(mockSnapshot.teams[0]);
    t.inbox = t.inbox.filter((i) => i.id === 'ib-npm');
    const ws = { ...sampleWorkspace, tasks: [{ id: 'other', title: 'Something else', state: 'running' as const, note: 'Working', project: 'p', lane: null, branch: null }, { id: 'cal', title: 'Calendar export', state: 'needs' as const, note: 'Allow npm install ics?', project: 'p', lane: null, branch: null }] };
    render(<CalmFrame workspace={ws} team={{ teams: [t], templates: [], models: [], pendingEdits: [] }} routes={{ onTeamCommand: vi.fn() }} />);
    expect(document.querySelector('[data-task="cal"]')).not.toHaveAttribute('aria-current', 'true');
    await user.click(screen.getByRole('button', { name: '1 need you' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Needs you' })).getByRole('button', { name: /Allow npm install ics\?/ }));
    expect(document.querySelector('[data-task="cal"]')).toHaveAttribute('aria-current', 'true');
  });
});

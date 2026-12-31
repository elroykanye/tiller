// No visible control may do nothing when clicked (a user, 6 Dec: "i click stuff and it doesnt work"). The bell opens
// what needs you; a control that cannot act yet says why in visible text, not only in a tooltip; the home starts a chat,
// the Ctrl K sheet adds a task to a team, and each says what is missing.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import { workspaceFromSnapshot } from './teams-adapter';
import { pickModel } from './test-pick';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [{ provider: 'openai-codex', id: 'gpt-5-codex' }] };
// Pi's model list as the engine reports it (get_available_models): a start needs one, never a fixed GPT/Claude pair.
const piModels = [{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'claude-code-cli', id: 'sonnet' }];
const noTeams = { teams: [], templates: mockSnapshot.templates, models: piModels };
const visible = (el: Element) => !el.closest('.c-sr') && !el.classList.contains('c-sr');

/** Every enabled button on screen has a click handler React will run (or submits a form). */
const deadButtons = () => [...document.querySelectorAll('button')].filter((b) => {
  if (b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
  const key = Object.keys(b).find((k) => k.startsWith('__reactProps$'));
  const props = key ? (b as unknown as Record<string, Record<string, unknown>>)[key] : {};
  return !(props.onClick || props.onMouseDown || props.onPointerDown || (b.type === 'submit' && b.form));
}).map((b) => b.getAttribute('aria-label') ?? b.textContent);

describe('the bell', () => {
  it('names itself on hover (sweep: the bare bell had no hint)', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    expect(screen.getByRole('button', { name: /need you$/ })).toHaveAttribute('data-tip', 'Needs you');
  });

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

  it('takes an expired Build approval from Needs you to a fresh request on the same task', async () => {
    const user = userEvent.setup();
    const t = structuredClone(mockSnapshot.teams[0]);
    t.inbox = [];
    t.tasks = [{
      ...t.tasks[0], id: 'build', title: 'Create elroy.html', laneId: 'ln-platform', state: 'blocked',
      progress: 'Edit approval expired for elroy.html.',
      checkpoint: { entryId: 'expired-turn', commit: null, cwd: '/work/build' },
      editApproval: { reason: 'expired', path: 'elroy.html' },
    }];
    const snapshot = { ...mockSnapshot, teams: [t], pendingEdits: [] };
    const workspace = workspaceFromSnapshot(snapshot, { project: t.projectId, sample: false });
    const onTeamCommand = vi.fn();
    render(<CalmFrame workspace={workspace} team={{ ...snapshot, models: piModels }} routes={{ onTeamCommand }} />);
    await user.click(screen.getByRole('button', { name: '1 need you' }));
    const inbox = within(screen.getByRole('dialog', { name: 'Needs you' }));
    await user.click(inbox.getByRole('button', { name: /Edit approval expired for elroy.html/ }));
    await user.click(screen.getByRole('button', { name: 'Request fresh edit approval' }));
    expect(onTeamCommand).toHaveBeenCalledExactlyOnceWith(t.id, {
      kind: 'retry_task', taskId: 'build', checkpointEntryId: 'expired-turn',
    });
  });

  it('retries a stopped Review claim without a checkpoint and keeps its draft off the provider', async () => {
    const user = userEvent.setup();
    const t = structuredClone(mockSnapshot.teams[0]);
    t.inbox = [];
    t.tasks = [{
      ...t.tasks[0], id: 'first-review', title: 'Review the portfolio', laneId: 'ln-review',
      state: 'stopped', checkpoint: null, progress: 'The lane writer stopped while awaiting approval.',
      interruptedClaim: 'interrupted-first-claim',
    }];
    const snapshot = { ...mockSnapshot, teams: [t], pendingEdits: [] };
    const workspace = workspaceFromSnapshot(snapshot, { project: t.projectId, sample: false });
    const onSend = vi.fn();
    const onTeamCommand = vi.fn();
    render(<CalmFrame workspace={workspace} team={{ ...snapshot, models: piModels }} routes={{ onSend, onTeamCommand }} opensOn="task"
      conversations={{ 'first-review': { running: false, contextPercent: null, entries: [] } }} />);
    await user.type(screen.getByRole('textbox', {name: 'Message'}), 'Continue the review{Enter}');
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', {name: 'Message'})).toHaveValue('Continue the review');
    expect(screen.getByRole('button', {name: /^Send$/})).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Retry task' }));
    expect(onTeamCommand).toHaveBeenCalledExactlyOnceWith(t.id, {
      kind: 'retry_task', taskId: 'first-review', interruptedClaim: 'interrupted-first-claim',
    });
  });

  it('opens the team board for an interrupted premium review even when its task exists', async () => {
    const user = userEvent.setup();
    const t = structuredClone(mockSnapshot.teams[0]);
    const task = t.tasks[0];
    t.inbox = [{ id:'premium-unknown', laneId:null, taskId:task.id, kind:'premium_review', title:'Premium review',
      proposed:'', tried:'', recommendation:'', choices:[], status:'answered', answer:'model-0',
      reviewRecovery:{reviewer:'reviewer-1',projectId:t.projectId} }];
    const snapshot = { ...mockSnapshot, teams:[t], pendingEdits:[] };
    const workspace = workspaceFromSnapshot(snapshot, { project:t.projectId, sample:false });
    render(<CalmFrame workspace={workspace} team={{ ...snapshot, models:piModels }} />);
    await user.click(screen.getByRole('button', {name:'1 need you'}));
    await user.click(within(screen.getByRole('dialog', {name:'Needs you'})).getByRole('button', {name:/Check the interrupted review/}));
    expect(screen.getByText(/has not confirmed the review outcome/)).toBeInTheDocument();
    expect(screen.getByRole('button', {name:'Open reviewer'})).toBeInTheDocument();
  });

  it('opens the stopped Manager’s board from Needs you', async () => {
    const user = userEvent.setup();
    const parked = { ...mockSnapshot.teams[0], state: 'planning' as const, plan: null, planningStopped: true, inbox: [] };
    render(<CalmFrame workspace={{ ...sampleWorkspace, tasks: [] }} team={{ ...teams, teams: [parked] }} />);
    await user.click(screen.getByRole('button', { name: '1 need you' }));
    const inbox = screen.getByRole('dialog', { name: 'Needs you' });
    await user.click(within(inbox).getByRole('button', { name: /Manager stopped without a plan/ }));
    expect(screen.queryByRole('dialog', { name: 'Needs you' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request a new plan' })).toBeInTheDocument();
  });
});

describe('controls that cannot act yet', () => {
  it('shows why New chat is off in visible text next to it', () => {
    render(<CalmFrame workspace={{ ...sampleWorkspace, project: '', tasks: [] }} />);
    const button = screen.getByRole('button', { name: /New chat/ });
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

  it('shows the chat mode but does not offer it until the engine takes it, and says why (spec row 1)', () => {
    render(<CalmFrame workspace={sampleWorkspace} routes={{ onStartTask: vi.fn() }} />);
    const mode = screen.getByRole('radiogroup', { name: 'Mode' });
    expect(within(mode).getByRole('radio', { name: 'Full auto' })).toBeChecked();
    for (const r of within(mode).getAllByRole('radio')) expect(r).toBeDisabled();
    expect(mode).toHaveAccessibleDescription(/does not take a chat's mode yet/);
    expect(visible(document.getElementById(mode.getAttribute('aria-describedby')!)!)).toBe(true);
  });

  it('offers the chat mode once the engine takes it, and starts the chat in the mode chosen', async () => {
    const onStartTask = vi.fn(async () => 'r1');
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask, chatModes: true }} />);
    const mode = screen.getByRole('radiogroup', { name: 'Mode' });
    for (const r of within(mode).getAllByRole('radio')) expect(r).toBeEnabled();
    expect(screen.queryByText(/does not take a chat's mode yet/)).toBeNull();
    await user.click(within(mode).getByRole('radio', { name: 'Plan' }));
    await user.type(screen.getByRole('textbox', { name: 'Start a chat' }), 'Plan the release{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Plan the release', 'GPT', 'plan_first');
  });
});

describe('the chats home (spec row 1)', () => {
  const box = () => screen.getByRole('textbox', { name: 'Start a chat' });

  it('is where Tiller opens: the composer, no task open, and the recent chats outside any team', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    expect(screen.getByRole('heading', { level: 1, name: 'What do you want to do?' })).toBeInTheDocument();
    expect(box()).toBeEnabled();
    expect(screen.queryByRole('tablist', { name: 'Task views' })).toBeNull();
    const recent = screen.getByRole('region', { name: 'Recent chats' });
    const solo = sampleWorkspace.tasks.filter((t) => t.lane === null && !t.team).map((t) => t.title);
    expect(solo.length).toBeGreaterThan(0);
    expect(within(recent).getAllByRole('button').map((b) => b.textContent)).toEqual(solo.map((t) => expect.stringContaining(t)));
    // A team's lane tasks and its unassigned backlog stay off the home (MGR on frame 078: the list repeated the sidebar).
    for (const teamTask of sampleWorkspace.tasks.filter((t) => t.lane !== null || t.team))
      expect(within(recent).queryByRole('button', { name: new RegExp(teamTask.title) })).toBeNull();
    expect(sampleWorkspace.tasks.some((t) => t.lane === null && t.team)).toBe(true);
  });

  it('opens a recent chat', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const solo = sampleWorkspace.tasks.find((t) => t.lane === null && !t.team)!;
    await user.click(within(screen.getByRole('region', { name: 'Recent chats' })).getByRole('button', { name: new RegExp(solo.title) }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(solo.title);
  });

  it('starts a chat on Enter with the chosen model\'s provider, clears the composer, and opens the chat once the engine lists it', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn().mockResolvedValue('run-9');
    const { rerender } = render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask, onTeamCommand: vi.fn() }} />);
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeDisabled();
    pickModel('Pi default', 'Claude');
    await user.type(box(), 'Write the release notes{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Write the release notes', 'Claude');
    await waitFor(() => expect(box()).toHaveValue(''));
    const listed = { ...sampleWorkspace, tasks: [{ id: 'run-9', title: 'Write the release notes', state: 'running' as const, note: 'Solo · Running', project: sampleWorkspace.project, lane: null }, ...sampleWorkspace.tasks] };
    rerender(<CalmFrame workspace={listed} team={noTeams} routes={{ onStartTask, onTeamCommand: vi.fn() }} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Write the release notes' })).toBeInTheDocument();
  });

  it('starts on Pi\'s default of the first provider Pi lists, and Shift+Enter is a new line, not a send', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask }} />);
    await user.type(box(), 'Tidy{Shift>}{Enter}{/Shift}the README');
    expect(onStartTask).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Start chat' }));
    expect(onStartTask).toHaveBeenCalledWith('Tidy\nthe README', 'GPT');
  });

  it('offers No folder only when the engine can start a folderless chat, and starts it there', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn(); const onStartChat = vi.fn();
    const { rerender } = render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask }} />);
    expect(screen.queryByRole('radiogroup', { name: 'Folder' })).toBeNull();
    rerender(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask, onStartChat }} />);
    const where = screen.getByRole('radiogroup', { name: 'Folder' });
    expect(within(where).getByRole('radio', { name: sampleWorkspace.project })).toBeChecked();
    await user.click(within(where).getByRole('radio', { name: 'No folder' }));
    await user.type(box(), 'Explain photosynthesis{Enter}');
    expect(onStartChat).toHaveBeenCalledWith('Explain photosynthesis', 'GPT');
    expect(onStartTask).not.toHaveBeenCalled();
  });

  it('with sample data says nothing was sent, instead of a button that does nothing', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    await user.type(box(), 'x{Enter}');
    expect(screen.getByRole('status')).toHaveTextContent('Sample data: nothing was sent.');
  });

  it('keeps a 250 KB or over-limit Unicode draft without starting a chat', () => {
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask }} />);
    for (const text of ['x'.repeat(250 * 1024), 'é'.repeat(4001)]) {
      fireEvent.change(box(), { target: { value: text } });
      fireEvent.keyDown(box(), { key: 'Enter' });
      expect(onStartTask).not.toHaveBeenCalled();
      expect(box()).toHaveValue(text);
      expect(screen.getByRole('button', { name: 'Start chat' })).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('The message limit is 8,000 bytes.');
    }
    fireEvent.change(box(), { target: { value: 'é'.repeat(4000) } });
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeEnabled();
  });

  it('keeps a rejected chat in the composer and shows the reason', async () => {
    const user = userEvent.setup();
    const send = vi.fn().mockRejectedValue(new Error('Fixture rejected task'));
    render(<CalmFrame workspace={sampleWorkspace} team={noTeams} routes={{ onStartTask: send }} />);
    await user.type(box(), 'Keep this draft after rejection{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Fixture rejected task');
    expect(box()).toHaveValue('Keep this draft after rejection');
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeEnabled();
  });
});

describe('adding a task to a team (Ctrl K)', () => {
  const openSheet = async (user: ReturnType<typeof userEvent.setup>) => {
    if (!screen.queryByRole('dialog', { name: 'New task' })) {
      await user.keyboard('{Control>}k{/Control}');
      await user.click(screen.getByRole('option', { name: /Add a task to a team/ }));
    }
    return screen.getByRole('dialog', { name: 'New task' });
  };

  it('is offered only when there is a team', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.queryByRole('option', { name: /Add a task to a team/ })).toBeNull();
  });

  it('can add the task to the shown team', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn(); const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand, onStartTask }} />);
    const sheet = await openSheet(user);
    await user.type(within(sheet).getByLabelText('What should the agent do?'), 'Write the release notes');
    await user.click(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` }));
    await user.click(within(sheet).getByRole('button', { name: 'Start task' }));
    expect(onTeamCommand).toHaveBeenCalledWith(teams.teams[0].id, { kind: 'add_task', title: 'Write the release notes', sourceRef: null });
    expect(onStartTask).not.toHaveBeenCalled();
  });

  it('keeps the draft when the sheet is closed; Discard clears it', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn(), onStartTask: vi.fn() }} />);
    let sheet = await openSheet(user);
    await user.type(within(sheet).getByRole('textbox'), 'half written');
    await user.keyboard('{Escape}');
    sheet = await openSheet(user);
    expect(within(sheet).getByRole('textbox')).toHaveValue('half written');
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

describe('a new team', () => {
  it('is the one the board shows once the engine has created it', async () => {
    const user = userEvent.setup();
    const made = { ...structuredClone(teams.teams[0]), id: 'team-new', name: 'Fresh team' };
    const own = { id: 'own', name: 'My start', spec: { ...made, lanes: [] as never[] } };
    const withLane = { ...own, spec: { ...own.spec, lanes: [teams.teams[0].lanes[0]] } };
    const props = { workspace: sampleWorkspace, routes: { onTeamCommand: vi.fn().mockResolvedValue('team-new') } };
    const { rerender } = render(<CalmFrame {...props} team={{ ...teams, models: [made.managerModel], templates: [withLane as never] }} />);
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    await user.click(screen.getAllByRole('button', { name: 'New team' })[0]);
    await user.click(screen.getByRole('radio', { name: /My start/ }));
    await user.click(screen.getByRole('button', { name: 'Start now' }));
    rerender(<CalmFrame {...props} team={{ ...teams, teams: [...teams.teams, made], templates: [] }} />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Team' })).toHaveDisplayValue('Fresh team'));
    expect(screen.queryByRole('dialog', { name: 'New team' })).not.toBeInTheDocument();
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
    await user.keyboard('{Control>}k{/Control}');
    await user.click(screen.getByRole('option', { name: /Add a task to a team/ }));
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
    const card = within(list).getByRole('article', { name: 'Raise the token budget to 600k?' });
    expect(within(card).getByRole('button', { name: 'Raise' })).toHaveAccessibleDescription('Recommended');
    await user.click(within(card).getByRole('button', { name: 'Open Raise the token budget to 600k?' }));
    expect(within(screen.getByRole('main')).getByRole('article', { name: 'Raise the token budget to 600k?' })).toBeInTheDocument();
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
    await user.click(within(screen.getByRole('dialog', { name: 'Needs you' })).getByRole('button', { name: 'Open Allow npm install ics?' }));
    expect(document.querySelector('[data-task="cal"]')).toHaveAttribute('aria-current', 'true');
  });
});

describe('decision popups, the badge and alerts (spec section 4, row 3)', () => {
  const ask = (over: Record<string, unknown> = {}) => ({ id: 'ib-merge', laneId: null, taskId: null, kind: 'budget' as const, title: 'Merge the release branch?',
    proposed: 'Merge release/0.1 into main', tried: 'All checks passed', recommendation: 'Merge now', choices: [{ id: 'merge', label: 'Merge now' }, { id: 'wait', label: 'Wait for review' }],
    status: 'pending' as const, answer: null, ...over });
  const teamWith = (items: ReturnType<typeof ask>[]) => {
    const t = structuredClone(mockSnapshot.teams[0]);
    t.inbox = items;
    return { teams: [t], templates: [], models: [], pendingEdits: [] };
  };

  it('pops a question up as a card with its choices, the recommended one marked, and answers it through the team', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn();
    const data = teamWith([ask()]);
    render(<CalmFrame workspace={sampleWorkspace} team={data} routes={{ onTeamCommand }} />);
    const popup = screen.getByRole('dialog', { name: 'A decision for you' });
    const card = within(popup).getByRole('article', { name: 'Merge the release branch?' });
    expect(within(card).getByRole('button', { name: 'Merge now' })).toHaveAccessibleDescription('Recommended');
    expect(within(card).getByRole('button', { name: 'Wait for review' })).not.toHaveAccessibleDescription('Recommended');
    await user.click(within(card).getByRole('button', { name: 'Wait for review' }));
    expect(onTeamCommand).toHaveBeenCalledWith(data.teams[0].id, { kind: 'answer', itemId: 'ib-merge', choiceId: 'wait' });
  });

  it('marks nothing recommended when the recommendation names no choice, rather than guessing', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={teamWith([ask({ recommendation: 'Ask Pawan first' })])} routes={{ onTeamCommand: vi.fn() }} />);
    expect(screen.queryByText('Recommended')).toBeNull();
  });

  it('Later closes the card, keeps the question in Needs you, and shows the next one', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teamWith([ask(), ask({ id: 'ib-2', title: 'Install left-pad?' })])} routes={{ onTeamCommand: vi.fn() }} />);
    const popup = screen.getByRole('dialog', { name: 'A decision for you' });
    expect(popup).toHaveTextContent('1 of 2');
    await user.click(within(popup).getByRole('button', { name: 'Later' }));
    expect(within(screen.getByRole('dialog', { name: 'A decision for you' })).getByRole('article', { name: 'Install left-pad?' })).toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog', { name: 'A decision for you' })).getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('dialog', { name: 'A decision for you' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /need you$/ }));
    expect(within(screen.getByRole('dialog', { name: 'Needs you' })).getByRole('article', { name: 'Merge the release branch?' })).toBeInTheDocument();
  });

  it('puts the count of what needs you in the window title (the badge)', () => {
    const { rerender } = render(<CalmFrame workspace={{ ...sampleWorkspace, tasks: [] }} team={teamWith([ask()])} routes={{ onTeamCommand: vi.fn() }} />);
    expect(document.title).toBe('(1) Tiller');
    rerender(<CalmFrame workspace={{ ...sampleWorkspace, tasks: [] }} team={teamWith([])} routes={{ onTeamCommand: vi.fn() }} />);
    expect(document.title).toBe('Tiller');
  });

  it('sends a desktop notification for a question that arrives while Tiller is open, only once', () => {
    const shown: string[] = [];
    class FakeNotification { static permission = 'granted'; static requestPermission = vi.fn(); constructor(title: string) { shown.push(title); } }
    vi.stubGlobal('Notification', FakeNotification);
    const { rerender } = render(<CalmFrame workspace={sampleWorkspace} team={teamWith([])} routes={{ onTeamCommand: vi.fn() }} />);
    rerender(<CalmFrame workspace={sampleWorkspace} team={teamWith([ask()])} routes={{ onTeamCommand: vi.fn() }} />);
    rerender(<CalmFrame workspace={sampleWorkspace} team={teamWith([ask()])} routes={{ onTeamCommand: vi.fn() }} />);
    expect(shown).toEqual(['Manager asks: Merge the release branch?']);
    vi.unstubAllGlobals();
  });
});

// Sweep M4 and H6: the bell opens Needs you as a dropdown under it, like the project chip, not a centred dialog behind
// a dimmed backdrop; the bare icon buttons of the header name themselves in an in-page hint.
describe('the header icons', () => {
  it('opens Needs you anchored to the bell, without a backdrop, and closes it with Escape', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const waiting = sampleWorkspace.tasks.filter((t) => t.state === 'needs').length;
    await user.click(screen.getByRole('button', { name: `${waiting} need you` }));
    const pop = screen.getByRole('dialog', { name: 'Needs you' });
    expect(pop.closest('.c-scrim')).toBeNull();
    expect(pop).not.toHaveAttribute('aria-modal', 'true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Needs you' })).toBeNull());
  });

  it.each(['Settings (Ctrl ,)', 'Switch to Dark'])('names the %s icon in an in-page hint on hover', async (name) => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const button = screen.getByRole('button', { name });
    expect(button).not.toHaveAttribute('title');
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(name.replace(' (Ctrl ,)', ''));
  });
});

// Sweep SE5: Sessions and Board switch the main pane; PA opens in the side panel. Both can be lit at once, so a divider
// keeps the two kinds apart: Sessions and Board, then the divider, then PA.
it('groups the main-pane views apart from PA in the header', () => {
  const client = { overview: vi.fn(async () => ({ teams: [] })) } as never;
  render(<CalmFrame workspace={sampleWorkspace} client={client} team={{ teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [] }} />);
  const header = screen.getByRole('banner');
  const order = [...header.querySelectorAll('button[aria-label="Sessions"], button[aria-label^="Board"], button[aria-label^="PA"], [role="separator"]')]
    .map((e) => e.getAttribute('aria-label') ?? 'divider');
  expect(order).toEqual(['Sessions', 'Board: manager and lanes', 'divider', 'PA: oversight of every team']);
});

it('surfaces a team script request as a one-time decision', async () => {
  const team = structuredClone(mockSnapshot.teams[0]);
  team.inbox = []; team.plan = null;
  const script = { ...mockSnapshot.pendingEdits![0], tool: 'script_run', input: { name: 'jira', arguments: ['search'] }, patch: 'Executable: /usr/bin/jira\nArguments: search' };
  const onAnswerEdit = vi.fn(async () => {});
  render(<CalmFrame workspace={sampleWorkspace} team={{ teams: [team], templates: [], models: [], pendingEdits: [script] }} routes={{ onAnswerEdit }} />);
  const dialog = await screen.findByRole('dialog', { name: 'A decision for you' });
  expect(within(dialog).getByText('Run script jira?')).toBeInTheDocument();
  expect(within(dialog).getByText(/Arguments: search/)).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole('button', { name: 'Allow once' }));
  expect(onAnswerEdit).toHaveBeenCalledWith(script.id, 'Allowed');
});

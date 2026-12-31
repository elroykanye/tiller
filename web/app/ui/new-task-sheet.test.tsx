// Plan 3.10 is split (Manager decision, 7 Dec; the spec overrides the plan where they disagree):
// - Spec [1] and [22] make the chats home the place a solo chat starts, so the prototype's solo run choices (where it runs,
//   when it finishes, run on two models) live on the home, in one collapsed "Run options" row (home-run-options.test.tsx).
// - The sheet named "New task" is Ctrl K → "Add a task to a team". It keeps the prototype's frame only: 820 wide, the prompt
//   on the left; on the right Run (On its own / In <team>), with Model and Permissions shown only for On its own; Start task
//   and Ctrl Enter at the foot. The team path still sends add_task {title, sourceRef} and nothing more, because the manager
//   assigns the lane, model and permissions.
// - No branch name is shown anywhere before a start: the engine names none (a solo task is a detached worktree;
//   crates/server/src/project.rs:60-70).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import { pickModel } from './test-pick';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'claude-code-cli', id: 'sonnet' }] };
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.keyboard('{Control>}k{/Control}');
  await user.click(screen.getByRole('option', { name: /Add a task to a team/ }));
  return screen.getByRole('dialog', { name: 'New task' });
};

describe('the team New task sheet (plan 3.10, frame only)', () => {
  it('has the prototype frame: the prompt column beside the run column, and the foot', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn(), onStartTask: vi.fn() }} />);
    const sheet = await open(user);
    expect(sheet).toHaveClass('c-sheet-nt');
    expect(sheet.querySelector('.c-nt-l textarea')).toBe(within(sheet).getByLabelText('What should the agent do?'));
    expect(within(sheet.querySelector('.c-nt-r') as HTMLElement).getByRole('radiogroup', { name: 'Run' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Start task' })).toHaveTextContent('Ctrl ↵');
  });

  it('shows Model and Permissions only for On its own', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn(), onStartTask: vi.fn(), chatModes: true }} />);
    const sheet = await open(user);
    expect(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` })).toBeChecked();
    await user.click(within(sheet).getByRole('radio', { name: 'On its own' }));
    expect(within(sheet).getByRole('button', { name: /^Model:/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('radiogroup', { name: 'Permissions' })).toBeInTheDocument();
    await user.click(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` }));
    expect(within(sheet).queryByRole('button', { name: /^Model:/ })).toBeNull();
    expect(within(sheet).queryByRole('radiogroup', { name: 'Permissions' })).toBeNull();
  });

  it('On its own starts the task with the model and permissions; Ctrl Enter starts it too', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn(), onStartTask, chatModes: true }} />);
    const sheet = await open(user);
    await user.click(within(sheet).getByRole('radio', { name: 'On its own' }));
    pickModel('sonnet', 'Claude', sheet);
    await user.click(within(sheet).getByRole('radio', { name: 'Plan' }));
    await user.type(within(sheet).getByLabelText('What should the agent do?'), 'Fix the restore{Control>}{Enter}{/Control}');
    expect(onStartTask).toHaveBeenCalledWith('Fix the restore', 'Claude', 'plan_first', 'sonnet');
  });

  it('the team path sends add_task with the title and nothing more', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand, onStartTask: vi.fn(), chatModes: true }} />);
    const sheet = await open(user);
    expect(within(sheet).getByRole('radio', { name: `In ${teams.teams[0].name}` })).toBeChecked();
    await user.type(within(sheet).getByLabelText('What should the agent do?'), 'Notes{Control>}{Enter}{/Control}');
    expect(onTeamCommand).toHaveBeenCalledWith(teams.teams[0].id, { kind: 'add_task', title: 'Notes', sourceRef: null });
  });

  it('shows no branch name', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} routes={{ onTeamCommand: vi.fn(), onStartTask: vi.fn() }} />);
    expect(await open(user)).not.toHaveTextContent(/task\/|Branch /);
  });
});

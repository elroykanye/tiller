// Plan 3.10 is split (Manager decision, 7 Dec; see new-task-sheet.test.tsx): the solo run choices of the prototype's
// New task sheet live on the chats home, where spec [1] and [22] start a solo chat, as one collapsed "Run options" row
// under the composer. Typing and Enter still start a chat with your defaults; the row never blocks or adds a step.
// - Where it runs: permission-enabled chats use the selected project folder.
// - When it finishes (review with agent, run tests, notify me) has no route and says so.
// - Run on two models starts one chat per subscription in the same folder.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';

// Pi's model list, two providers (run-model.test.tsx covers one and none).
const team = { teams: [], templates: mockSnapshot.templates, models: [{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'claude-code-cli', id: 'sonnet' }] };

const box = () => screen.getByRole('textbox', { name: 'Start a chat' });
const options = () => screen.getByRole('group', { name: 'Run options' });

describe('Run options on the chats home (plan 3.10, solo part)', () => {
  it('is collapsed, and Enter still starts a chat with the defaults', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask }} />);
    expect(options()).not.toHaveAttribute('open');
    await user.type(box(), 'Fix the restore{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix the restore', 'GPT');
  });

  it('shows the selected folder and explains that separate worktrees are unavailable', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask: vi.fn() }} />);
    await user.click(within(options()).getByText('Run options'));
    const where = within(options()).getByRole('group', { name: 'Where it runs' });
    expect(within(where).getByRole('button', { name: /This folder/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(where).getByRole('button', { name: /Git worktree/ })).toHaveAccessibleDescription(/not available/);
    for (const name of [/This folder/, /Git worktree/, /Docker/]) {
      const b = within(where).getByRole('button', { name });
      expect(b).toBeDisabled();
      expect(b).toHaveAccessibleDescription(/.+/);
    }
  });

  it('When it finishes is disabled with the reason', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask: vi.fn() }} />);
    await user.click(within(options()).getByText('Run options'));
    const after = within(options()).getByRole('group', { name: 'When it finishes' });
    const buttons = within(after).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Review with agent', 'Run tests', 'Notify me']);
    for (const b of buttons) { expect(b).toBeDisabled(); expect(b).toHaveAccessibleDescription(/.+/); }
  });

  it('Run on two models starts one chat per provider Pi lists, with the mode', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask, chatModes: true }} />);
    await user.type(box(), 'Compare');
    await user.click(within(options()).getByText('Run options'));
    expect(within(options()).getByRole('button', { name: 'Run on two models' })).toHaveAccessibleDescription(/same folder.*edits can overlap/i);
    await user.click(within(options()).getByRole('button', { name: 'Run on two models' }));
    expect(onStartTask.mock.calls).toEqual([['Compare', 'GPT', 'allow_all'], ['Compare', 'Claude', 'allow_all']]);
    expect(box()).toHaveValue('');
  });

  it('keeps the draft and names the model that failed when the second start is rejected', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn().mockResolvedValueOnce('r1').mockRejectedValueOnce(new Error('limit reached'));
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask }} />);
    await user.type(box(), 'Compare');
    await user.click(within(options()).getByText('Run options'));
    await user.click(within(options()).getByRole('button', { name: 'Run on two models' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Started on openai-codex. claude-code-cli: limit reached');
    expect(box()).toHaveValue('Compare');
  });

  it('Run on two models waits for a prompt', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask: vi.fn() }} />);
    await user.click(within(options()).getByText('Run options'));
    expect(within(options()).getByRole('button', { name: 'Run on two models' })).toBeDisabled();
  });

  it('shows no branch name', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask: vi.fn() }} />);
    expect(options()).not.toHaveTextContent(/task\/|Branch /);
  });
});

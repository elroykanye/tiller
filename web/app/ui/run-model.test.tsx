// The model a chat starts on comes from Pi's get_available_models (spec; Manager on 1239b0e), never from a fixed list:
// the choice lists what Pi reports, grouped by Pi's provider names; Run on two models offers the two providers Pi lists;
// with one provider it is disabled with that reason; with none the choice is an empty state with the reason.
// The engine's run routes take the family ("GPT" for openai-codex, "Claude" for claude-code-cli; crates/server/src/lib.rs
// :224 and teams.rs:573-574) and Pi's model id (model_id, validated against Pi's list at lib.rs:1280-1291).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import type { Model } from '../../lib/teams-api';
import { modelButton, modelGroups, pickModel } from './test-pick';

const both: Model[] = [{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'openai-codex', id: 'gpt-5.1' }, { provider: 'claude-code-cli', id: 'sonnet' }];
const team = (models: Model[], modelsProblem: string | null = null) => ({ teams: [], templates: mockSnapshot.templates, models, modelsProblem });
const box = () => screen.getByRole('textbox', { name: 'Start a chat' });
const options = () => screen.getByRole('group', { name: 'Run options' });

describe('the model comes from Pi', () => {
  it('lists Pi\'s models grouped by Pi\'s provider names, each with Pi\'s default first', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={team(both)} routes={{ onStartTask: vi.fn() }} />);
    // Sweep M1/S10: a themed menu with the providers' own names, not a native select of raw provider ids.
    expect(document.querySelector('select')).toBeNull();
    expect(modelGroups()).toEqual([
      ['ChatGPT', ['Pi default', 'gpt-5-codex', 'gpt-5.1']],
      ['Claude', ['Pi default', 'sonnet']],
    ]);
    expect(modelButton()).toHaveAccessibleName('Model: ChatGPT · Pi default');
  });

  it('labels each model with Pi\'s own name for it, and with its id where Pi gives none', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={{ ...team(both), modelNames: { 'openai-codex/gpt-5.1': 'GPT-5.1' } }} routes={{ onStartTask: vi.fn() }} />);
    expect(modelGroups()).toEqual([['ChatGPT', ['Pi default', 'gpt-5-codex', 'GPT-5.1']], ['Claude', ['Pi default', 'sonnet']]]);
  });

  it('Enter starts on the first provider\'s Pi default: the family only, no model id', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team(both)} routes={{ onStartTask }} />);
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix it', 'GPT');
  });

  it('a chosen model is sent as its family and Pi\'s model id', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team(both)} routes={{ onStartTask, chatModes: true }} />);
    pickModel('sonnet', 'Claude');
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix it', 'Claude', 'allow_all', 'sonnet');
  });

  it('with only one provider, there is no two-model run: disabled with the provider named', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team([{ provider: 'claude-code-cli', id: 'sonnet' }])} routes={{ onStartTask }} />);
    expect(modelGroups().map(([g]) => g)).toEqual(['Claude']);
    await user.type(box(), 'Compare');
    await user.click(within(options()).getByText('Run options'));
    const two = within(options()).getByRole('button', { name: 'Run on two models' });
    expect(two).toBeDisabled();
    expect(two).toHaveAccessibleDescription(/only claude-code-cli/i);
    await user.keyboard('{Enter}');
  });

  it('Run on two models names and starts the two providers Pi lists', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team(both)} routes={{ onStartTask }} />);
    await user.type(box(), 'Compare');
    await user.click(within(options()).getByText('Run options'));
    const two = within(options()).getByRole('button', { name: 'Run on two models' });
    expect(two).toHaveAccessibleDescription(/openai-codex and claude-code-cli/);
    await user.click(two);
    expect(onStartTask.mock.calls).toEqual([['Compare', 'GPT'], ['Compare', 'Claude']]);
  });

  it('explains the missing Claude installation before a user sends on GPT', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    const problem = 'Claude Code is unavailable. Install Claude Code or enable its VS Code extension, then restart Tiller.';
    render(<CalmFrame workspace={sampleWorkspace} team={team(both.slice(0, 2), problem)} routes={{ onStartTask }} />);
    expect(screen.getByText(problem)).toBeInTheDocument();
    expect(modelGroups().map(([g]) => g)).toEqual(['ChatGPT']);
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix it', 'GPT');
  });

  it('with no models from Pi, the choice is an empty state with the reason and nothing starts', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team([], 'Pi did not report any available models.')} routes={{ onStartTask }} />);
    expect(screen.queryByRole('button', { name: /^Model:/ })).toBeNull();
    expect(screen.getByText(/Pi did not report any available models\./)).toBeInTheDocument();
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).not.toHaveBeenCalled();
  });
});

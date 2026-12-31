// The model a chat starts on comes from Pi's get_available_models (spec; Manager on 1239b0e), never from a fixed list:
// the choice lists what Pi reports, grouped by Pi's provider names; Run on two models offers the two providers Pi lists;
// with one provider it is disabled with that reason; with none the choice is an empty state with the reason.
// The engine's run routes take the family ("GPT" for openai-codex, "Claude" for claude-code-cli; crates/server/src/lib.rs
// :224 and teams.rs:573-574) and Pi's model id (model_id, validated against Pi's list at lib.rs:1280-1291).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { modelsProblemOf } from './run-model';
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

  it('says the list is loading until Pi has answered, never that there are no models (walk, 16 Dec)', () => {
    const { rerender } = render(<CalmFrame workspace={sampleWorkspace} team={team([])} routes={{ onStartTask: vi.fn() }} />);
    expect(screen.getByText('Loading models…')).toBeVisible();
    expect(screen.queryByText(/No models/)).toBeNull();
    rerender(<CalmFrame workspace={sampleWorkspace} team={team([], modelsProblemOf({ gpt: [], claude: [], default_gpt: '', default_claude: '' }))} routes={{ onStartTask: vi.fn() }} />);
    expect(screen.getByText(/No models: .*add a key in Settings, Models\./)).toBeVisible();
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

  it('explains that a missing Claude Code installation does not block OpenCode Go', () => {
    const problem = 'Claude Code is unavailable. Install Claude Code or enable its VS Code extension, then restart Tiller.';
    render(<CalmFrame workspace={sampleWorkspace} team={team([{provider: 'opencode-go', id: 'glm-5.3'}], problem)} routes={{onStartTask: vi.fn()}} />);
    expect(screen.getByText(/Your selected provider does not require Claude Code/)).toBeInTheDocument();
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

  // Every provider Pi has a key for (Elroy, 15 Dec: "only claude and gpt?"). Pi's own default exists only for the two
  // subscriptions, so another provider offers its exact models and nothing else.
  const router: Model[] = [{ provider: 'openrouter', id: 'vendor/large' }, { provider: 'openrouter', id: 'vendor/small' }];
  it('offers another provider under its own name, and sends Pi\'s provider id with the exact model', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={{ ...team([...both, ...router]), modelNames: { 'openrouter/': 'OpenRouter', 'openrouter/vendor/small': 'Small' } }} routes={{ onStartTask, chatModes: true }} />);
    expect(modelButton()).toHaveAccessibleName('Model: ChatGPT · Pi default');
    expect(modelGroups().at(-1)).toEqual(['OpenRouter', ['vendor/large', 'Small']]);
    pickModel('Small', 'OpenRouter');
    expect(modelButton()).toHaveAccessibleName('Model: OpenRouter · Small');
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix it', 'openrouter', 'allow_all', 'vendor/small');
  });

  it('starts on an exact model when the only provider is not a subscription, and cannot compare two', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} team={team(router)} routes={{ onStartTask }} />);
    await user.click(within(options()).getByText('Run options'));
    expect(within(options()).getByRole('button', { name: 'Run on two models' })).toBeDisabled();
    await user.type(box(), 'Fix it{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Fix it', 'openrouter', undefined, 'vendor/large');
  });

  it('finds a model by typing when Pi lists many, and Enter takes the first match', async () => {
    const user = userEvent.setup();
    const many: Model[] = Array.from({ length: 400 }, (_, n) => ({ provider: 'openrouter', id: `vendor/model-${n}` }));
    render(<CalmFrame workspace={sampleWorkspace} team={team([...both, ...many])} routes={{ onStartTask: vi.fn() }} />);
    await user.click(modelButton());
    // Typing goes to the field without a click; a space is part of the search (it once picked the focused model).
    await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Find a model' })).toHaveFocus());
    expect(screen.getAllByRole('menuitem').length).toBeLessThan(120);
    expect(screen.getByText(/more\. Type to narrow the list\./)).toBeInTheDocument();
    // Enter with nothing found must not take the last item, which leads to Settings.
    await user.keyboard('no such model{Enter}');
    expect(screen.queryByRole('tabpanel')).toBeNull();
    await user.clear(screen.getByRole('searchbox', { name: 'Find a model' }));
    await user.keyboard('openrouter 377');
    expect(screen.getAllByRole('menuitem').map((o) => o.textContent)).toEqual(['vendor/model-377', 'Add other models…']);
    await user.keyboard('{Enter}');
    expect(modelButton()).toHaveAccessibleName('Model: openrouter · vendor/model-377');
  });

  it('puts the cursor in the message box after a pick, so typing writes the message and not a new search', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    const many: Model[] = Array.from({ length: 40 }, (_, n) => ({ provider: 'openrouter', id: `vendor/model-${n}` }));
    render(<CalmFrame workspace={sampleWorkspace} team={team([...both, ...many])} routes={{ onStartTask }} />);
    await user.click(modelButton());
    await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Find a model' })).toHaveFocus());
    await user.keyboard('model-37{Enter}');
    await waitFor(() => expect(box()).toHaveFocus());
    await new Promise((done) => setTimeout(done, 60));
    await user.keyboard('walk one{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('walk one', 'openrouter', undefined, 'vendor/model-37');
    // Leaving the menu without a pick goes back to the chip, as any menu does.
    await user.click(modelButton());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(modelButton()).toHaveFocus());
  });

  it('shows the chosen model itself on the chip, with its provider in the name and hint', () => {
    render(<CalmFrame workspace={sampleWorkspace} team={{ ...team([...both, ...router]), modelNames: { 'openrouter/': 'OpenRouter', 'openrouter/vendor/small': 'DeepSeek: Flash Latest' } }} routes={{ onStartTask: vi.fn() }} />);
    expect(modelButton()).toHaveTextContent('ChatGPT · Pi default');
    pickModel('DeepSeek: Flash Latest', 'OpenRouter');
    expect(modelButton().textContent).toBe('DeepSeek: Flash Latest');
    expect(modelButton()).toHaveAttribute('data-tip', 'OpenRouter · DeepSeek: Flash Latest');
  });
});

it('leads from the model menu to the place where other models are added', async () => {
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} team={team(both)} routes={{ onStartTask: vi.fn() }} />);
  await user.click(modelButton());
  await user.click(await screen.findByRole('menuitem', { name: 'Add other models…' }));
  expect(await screen.findByRole('tabpanel', { name: 'Models' })).toBeInTheDocument();
});

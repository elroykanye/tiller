// The New team wizard and Team settings sheet (prototype: newTeam, saveTeam, authTable, deleteTeam).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Command, Team, Template } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamWizard, type TeamWizardProps } from './wizard';

const team = (): Team => structuredClone(mockSnapshot.teams[0]);
const models = [{ provider: 'openai', id: 'gpt-5-codex' }, { provider: 'anthropic', id: 'claude-sonnet' }, { provider: 'anthropic', id: 'claude-haiku' }];
const five: Template = { id: 'tpl-5', name: 'My lanes', spec: {
  name: 'My lanes', managerModel: { provider: 'anthropic', id: 'claude-sonnet' }, source: { kind: 'goal', text: 'Ship it' },
  jobs: ['hourly'], rules: { ...team().rules, cmd: 'manager' },
  limits: { slots: 2, dailyTokens: 1_000_000, exhaustion: 'pause', smallerModels: {}, timezone: 'UTC' },
  lanes: ['Platform', 'Data', 'Frontend', 'Docs', 'Test'].map((name) => ({ name, model: { provider: 'openai', id: 'gpt-5-codex' }, scope: '', environment: 'worktree' as const, mode: 'ask_edits' as const, dailyTokens: 400_000, deadline: null, showStatus: false })),
} };

function setup(over: Partial<TeamWizardProps> = {}) {
  const props: TeamWizardProps = { mode: 'create', templates: [five], models, dispatch: vi.fn(), onClose: vi.fn(), timeZone: 'Africa/Lagos', ...over };
  render(<TeamWizard {...props} />);
  return props;
}
const sent = (p: TeamWizardProps): Command[] => (p.dispatch as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
const next = () => userEvent.click(screen.getByRole('button', { name: 'Next' }));
const box = (label: string, n = 0) => screen.getAllByRole('combobox', { name: label })[n] as HTMLInputElement;
async function choose(label: string, option: string, n = 0) {
  await userEvent.click(box(label, n));
  await userEvent.click(screen.getByRole('option', { name: option }));
}

describe('New team', () => {
  it('offers the recommended Go team without sending work until the user creates it', async () => {
    const build = {provider:'opencode-go',id:'deepseek-v4.1-flash'};
    const review = {provider:'opencode-go',id:'glm-5.3'};
    const p = setup({models:[...models,build,review]});
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    expect(sent(p)).toHaveLength(0);
    expect(screen.getByText(/shown providers' allowances or incur charges/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name:'Create team'}));
    const spec = (sent(p)[0] as Extract<Command, {kind:'create'}>).spec;
    expect(spec.managerModel).toEqual(build);
    expect(spec.lanes.map(({name,model}) => ({name,model}))).toEqual([{name:'Build',model:build},{name:'Review',model:review}]);
    expect(spec.jobs).toEqual([]);
    expect(spec.limits.dailyTokens).toBe(0);
  });

  it('does not substitute another provider for a missing Go connection', () => {
    const p = setup();
    expect(screen.getByRole('radio', {name:/Recommended/})).toBeDisabled();
    expect(screen.getByText(/Connect OpenCode Go to use this setup/)).toBeInTheDocument();
    expect(sent(p)).toHaveLength(0);
  });

  it('opens Limits when a recommended team has an incomplete custom budget', async () => {
    const build = {provider:'opencode-go',id:'deepseek-v4.1-flash'};
    const review = {provider:'opencode-go',id:'glm-5.3'};
    const p = setup({models:[build,review]});
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    await userEvent.click(screen.getByRole('button', {name:/Limits/}));
    await choose('Daily token budget', 'Enter an amount');
    await userEvent.click(screen.getByRole('button', {name:/Start from/}));
    await userEvent.click(screen.getByRole('button', {name:'Create team'}));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a daily token budget');
    expect(box('Daily token budget')).toBeInTheDocument();
    expect(sent(p)).toHaveLength(0);
  });

  it('explains when the same available Go model must be used for both lanes', async () => {
    const only = {provider:'opencode-go',id:'glm-5.3'};
    const p = setup({models:[only]});
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    expect(screen.getByText(/preferred Go model is unavailable/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name:'Create team'}));
    const spec = (sent(p)[0] as Extract<Command, {kind:'create'}>).spec;
    expect(spec.lanes.map((lane)=>lane.model)).toEqual([only,only]);
  });

  it('preserves manual model changes when the selected recommendation is opened again', async () => {
    const build = {provider:'opencode-go',id:'deepseek-v4.1-flash'};
    const review = {provider:'opencode-go',id:'glm-5.3'};
    const manual = {provider:'opencode-go',id:'glm-5.3-flash'};
    const p = setup({models:[build,review,manual]});
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    await userEvent.click(screen.getByRole('button', {name:/Lanes/}));
    await choose('Model', manual.id, 1);
    await userEvent.click(screen.getByRole('button', {name:/Start from/}));
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    await userEvent.click(screen.getByRole('button', {name:/Lanes/}));
    expect(box('Model',1)).toHaveValue(manual.id);
    expect(sent(p)).toHaveLength(0);
  });

  it('does not create the recommended team if a selected model disappears', async () => {
    const build = {provider:'opencode-go',id:'deepseek-v4.1-flash'};
    const review = {provider:'opencode-go',id:'glm-5.3'};
    const props: TeamWizardProps = {mode:'create',templates:[],models:[build,review],dispatch:vi.fn(),onClose:vi.fn(),timeZone:'UTC'};
    const view = render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('radio', {name:/Recommended/}));
    view.rerender(<TeamWizard {...props} models={[build]} />);
    await userEvent.click(screen.getByRole('button', {name:'Create team'}));
    expect(screen.getByRole('alert')).toHaveTextContent('no longer available');
    expect(sent(props)).toHaveLength(0);
  });

  it('opens each step at the top without resetting scroll while editing it', async () => {
    setup();
    const steps = screen.getByRole('navigation', { name: 'Steps' });
    const body = screen.getByRole('dialog', { name: 'New team' }).querySelector('.c-wzb') as HTMLElement;
    await userEvent.click(within(steps).getByRole('button', { name: /Limits/ }));
    body.scrollTop = 120;
    await userEvent.click(within(steps).getByRole('button', { name: /Manager/ }));
    expect(body.scrollTop).toBe(0);
    body.scrollTop = 60;
    await userEvent.type(screen.getByLabelText('Team name'), 'x');
    expect(body.scrollTop).toBe(60);
  });

  it('starts an empty team without token limits by default', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    for (let i = 0; i < 4; i++) await next();
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({ kind: 'create', spec: { limits: { dailyTokens: 0, dailyGptTokens: 0 } } });
  });
  it('keeps the saved limits when editing a saved template before creation', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    for (let i = 0; i < 4; i++) await next();
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    const spec = (sent(p)[0] as Extract<Command, { kind: 'create' }>).spec;
    expect(spec.limits.dailyTokens).toBe(1_000_000);
    expect(spec.lanes.every((lane) => lane.dailyTokens === 400_000)).toBe(true);
  });
  it('starts an empty team from chat even after selecting a different starter', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await next();
    expect(screen.getByRole('radio', { name: 'What I tell it in chat' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', 'No local limit');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect((sent(p)[0] as Extract<Command, { kind: 'create' }>).spec.source).toEqual({ kind: 'conversation' });
  });
  it('allows leaving after an uncertain create but prevents a duplicate retry in the same form', async () => {
    const p = setup({ dispatch: vi.fn().mockRejectedValue(new Error('Team request timed out. The action may still have been applied; check the team board before trying again.')) });
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', 'No local limit');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Close this sheet to check.');
    expect(screen.getByRole('button', { name: 'Create team' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(sent(p)).toHaveLength(1);
  });
  it('keeps the team form open and locked while creation is pending', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const p = setup({ dispatch: vi.fn(() => pending) });
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', 'No local limit');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(screen.getByRole('status')).toHaveTextContent('Creating team');
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create team' })).toBeDisabled();
    expect(box('Daily token budget')).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(p.onClose).not.toHaveBeenCalled();
    expect(sent(p)).toHaveLength(1);
    finish();
    await waitFor(() => expect(p.onClose).toHaveBeenCalledTimes(1));
  });
  it('accepts no local limit or an amount above 5M and explains what the meter counts', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(screen.getByText(/not your provider's subscription allowance/)).toBeInTheDocument();
    expect(screen.getByText(/not your provider's subscription allowance/)).toHaveTextContent(/resets at midnight/);
    expect(screen.getByText(/Older compactions and cache warming/)).toHaveTextContent(/Repeated cached context is counted on each reply/);
    expect(screen.getByText(/Tiller's local count for ChatGPT/)).toHaveTextContent('not your subscription allowance or a measure of money spent');
    expect(screen.getByText(/Tiller's local count for ChatGPT/)).toHaveTextContent('team and lane limits still apply');
    await choose('Daily token budget', 'Enter an amount');
    await userEvent.type(screen.getByLabelText('Tokens per day'), '12,000,000');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({ kind: 'create', spec: { limits: { dailyTokens: 12_000_000 } } });
  });

  it('lets a team explicitly run without a local daily limit', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', 'No local limit');
    expect(screen.queryByRole('radiogroup', { name: 'When the budget runs out' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({ kind: 'create', spec: { limits: { dailyTokens: 0 } } });
  });

  it('saves a separate ChatGPT limit and rejects an invalid custom amount', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', 'No local limit');
    await choose('ChatGPT daily limit', 'Enter an amount');
    await userEvent.type(screen.getByLabelText('ChatGPT tokens per day'), '12x');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number of ChatGPT tokens greater than zero.');
    expect(sent(p)).toEqual([]);
    await userEvent.clear(screen.getByLabelText('ChatGPT tokens per day'));
    await userEvent.type(screen.getByLabelText('ChatGPT tokens per day'), '12,000,000');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({kind:'create',spec:{limits:{dailyTokens:0,dailyGptTokens:12_000_000}}});
  });

  it('offers larger daily budget presets', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', '25M tokens');
    await choose('ChatGPT daily limit', '10M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({ kind: 'create', spec: { limits: { dailyTokens: 25_000_000, dailyGptTokens: 10_000_000 } } });
  });

  it('shows exact custom team and ChatGPT limits when reopening settings', async () => {
    const current = team();
    current.limits.dailyTokens = 1_000_001;
    current.limits.dailyGptTokens = 999;
    setup({ mode: 'edit', team: current });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(box('Daily token budget')).toHaveValue('1,000,001 tokens');
    expect(box('ChatGPT daily limit')).toHaveValue('999 tokens');
  });

  it('shows existing separate lane limits when changing the team budget', async () => {
    setup({ mode: 'edit', team: team() });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(screen.getByText(/Data: 400,000 tokens per day/)).toBeInTheDocument();
    expect(screen.getByText(/Changing it does not change existing lane limits/)).toBeInTheDocument();
  });

  it('shows provider usage and separates tokens without a recorded provider', async () => {
    const current = team();
    current.budget.providerUsage = { providers: { 'openai-codex': 1200, 'claude-code-cli': 3400 }, unattributed: 500 };
    setup({ mode: 'edit', team: current });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(screen.getByText(/ChatGPT: 1,200 tokens/)).toBeInTheDocument();
    expect(screen.getByText(/Claude: 3,400 tokens/)).toBeInTheDocument();
    expect(screen.getByText('Provider not recorded: 500 tokens')).toBeInTheDocument();
  });

  it('takes the first model as manager when the models arrive after the wizard opened', async () => {
    const props: TeamWizardProps = { mode: 'create', templates: [five], models: [], dispatch: vi.fn(), onClose: vi.fn(), timeZone: 'Africa/Lagos' };
    const { rerender } = render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await next();
    expect(screen.getByText(/No models are available/)).toBeTruthy();
    rerender(<TeamWizard {...props} models={models} />);
    expect(box('Manager model').value).toBe('gpt-5-codex');
    for (let i = 0; i < 3; i++) await next();
    await choose('Daily token budget', '1M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(props)[0]).toMatchObject({ kind: 'create', spec: { managerModel: { provider: 'openai', id: 'gpt-5-codex' } } });
  });

  it('groups the models by provider name, and a long list is searched', async () => {
    const many = Array.from({ length: 300 }, (_, n) => ({ provider: 'openrouter', id: `vendor/model-${n}` }));
    const p = setup({ models: [{ provider: 'openai-codex', id: 'gpt-6' }, ...many], modelNames: { 'openrouter/': 'OpenRouter' } });
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await next();
    await userEvent.click(box('Manager model'));
    expect(screen.getByText('ChatGPT')).toBeInTheDocument();
    expect(screen.getByText('OpenRouter')).toBeInTheDocument();
    expect(screen.getAllByRole('option').length).toBeLessThan(120);
    // Typing replaces the name in the field, and the provider's name finds its models too.
    await userEvent.keyboard('openrouter 277');
    await userEvent.click(screen.getByRole('option', { name: 'vendor/model-277' }));
    for (let i = 0; i < 3; i++) await next();
    await choose('Daily token budget', '1M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)[0]).toMatchObject({ kind: 'create', spec: { managerModel: { provider: 'openrouter', id: 'vendor/model-277' } } });
  });

  it('keeps a saved template budget and lets the user change it', async () => {
    const props: TeamWizardProps = { mode: 'create', templates: [five], models, dispatch: vi.fn(), onClose: vi.fn(), timeZone: 'Africa/Lagos' };
    render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(box('Daily token budget').value).toBe('1M tokens');
    await choose('Daily token budget', '5M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect((sent(props)[0] as Extract<Command, { kind: 'create' }>).spec.limits.dailyTokens).toBe(5_000_000);
  });

  it('walks the five steps and creates exactly the team shown', async () => {
    const p = setup();
    expect(screen.getByRole('heading', { name: 'New team' })).toBeTruthy();
    const steps = within(screen.getByRole('navigation', { name: 'Steps' })).getAllByRole('button').map((b) => b.textContent);
    expect(steps).toEqual(['1Start from', '2Manager', '3Lanes', '4Who decides', '5Limits']);
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await next();
    const nm = screen.getByLabelText('Team name');
    await userEvent.clear(nm); await userEvent.type(nm, 'Sprint 51');
    await choose('Manager model', 'claude-sonnet');
    await userEvent.click(screen.getByRole('radio', { name: 'A goal in words' }));
    await userEvent.type(screen.getByLabelText('Goal'), 'Ship the restore fix');
    await userEvent.click(screen.getByRole('checkbox', { name: /Morning summary/ }));
    await next();
    expect(screen.getByText('No lanes yet. The manager can plan, but nothing runs until you add one.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
    await choose('Runs in', 'Docker');
    await next();
    const cmd = screen.getByRole('radiogroup', { name: 'Allow a command the lane’s rules don’t cover' });
    await userEvent.click(within(cmd).getByRole('radio', { name: 'Manager' }));
    const live = screen.getByRole('radiogroup', { name: 'Write to a shared store or live infrastructure' });
    expect((within(live).getByRole('radio', { name: 'Manager' }) as HTMLButtonElement).disabled).toBe(true);
    // Merging always needs you, in every mode (spec [11]): Ask me is the only choice the row allows.
    const merge = screen.getByRole('radiogroup', { name: 'Merge a pull request' });
    expect(within(merge).getByRole('radio', { name: 'Ask me' })).toHaveAttribute('aria-checked', 'true');
    expect((within(merge).getByRole('radio', { name: 'Manager' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(merge).getByRole('radio', { name: 'Never' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('table', { name: 'Who decides' })).toBeInTheDocument();
    expect(screen.getByText(/Enforced by Tiller, not by the manager’s prompt/)).toBeTruthy();
    await next();
    expect(screen.queryByRole('radiogroup', { name: 'Lanes running at once' })).toBeNull();
    await choose('Daily token budget', '1M tokens');
    expect(screen.getByText('Manager and 1 lane · asks you before 5 kinds of action')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(sent(p)).toEqual([{ kind: 'create', spec: {
      name: 'Sprint 51', managerModel: { provider: 'anthropic', id: 'claude-sonnet' }, source: { kind: 'goal', text: 'Ship the restore fix' },
      jobs: ['hourly', 'idle', 'handover', 'morning'], rules: { ...team().rules, cmd: 'manager' },
      limits: { dailyTokens: 1_000_000, dailyGptTokens: 0, exhaustion: 'pause', smallerModels: {}, timezone: 'Africa/Lagos' },
      lanes: [{ name: 'Lane 1', model: { provider: 'openai', id: 'gpt-5-codex' }, scope: '', environment: 'docker', dockerImage: null, mode: 'ask_edits', dailyTokens: 0, deadline: null, showStatus: false }],
    } }]);
    expect(p.onClose).toHaveBeenCalled();
  });

  it('a template fills the lanes; a saved template can start in one click', async () => {
    const p = setup();
    const tpl = screen.getByRole('radio', { name: /My lanes/ });
    expect(within(tpl).getAllByText(/Manager|Platform|Data|Frontend|Docs|Test/).map((x) => x.textContent)).toEqual(['Manager', 'Platform', 'Data', 'Frontend', 'Docs', 'Test']);
    expect(within(tpl).queryByRole('button', { name: 'Start now' })).toBeNull();
    await userEvent.click(tpl);
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    expect(sent(p)).toEqual([{ kind: 'create', spec: five.spec }]);
  });

  it('keeps a saved template open when its manager provider is unavailable', async () => {
    const problem = 'Claude Code is unavailable. Install Claude Code, then restart Tiller.';
    const props = setup({ models: [models[0]], modelsProblem: problem });
    const template = screen.getByRole('radio', { name: /My lanes/ });
    await userEvent.click(template);
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    expect(props.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(problem);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('lane names must be unique and not Manager; the sheet returns to Lanes and sends nothing', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    const names = screen.getAllByLabelText('Lane name');
    await userEvent.clear(names[1]); await userEvent.type(names[1], 'platform');
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Lane names must be unique: “platform” is used twice, or is reserved.');
    expect(screen.getByRole('heading', { name: 'Lanes' })).toBeTruthy();
    const again = screen.getAllByLabelText('Lane name');
    await userEvent.clear(again[1]); await userEvent.type(again[1], 'Manager');
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Lane names must be unique: “Manager” is used twice, or is reserved.');
    // Five lanes draw fifteen Mantine comboboxes; jsdom's accessible-name queries over them take about 4.5 s here (0.9 s with
    // native selects), so this one walk gets a longer limit. The app itself is not slower.
  }, 15_000);

  it('with no models it cannot create and says why', async () => {
    const p = setup({ models: [] });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Pick a manager model. No models are available until a provider is signed in.');
  });

  it('does not offer an automatic fallback that the team service cannot perform', async () => {
    setup();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(screen.getByRole('radio', { name: 'Move lanes to a smaller model, and say so' })).toBeDisabled();
    expect(screen.getByText(/Automatic model switching at a local token limit is not available yet/)).toBeInTheDocument();
  });

  it('every new team asks you to approve its first plan', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    const row = screen.getByRole('checkbox', { name: /The manager proposes a plan first/ });
    expect(row.getAttribute('aria-checked')).toBe('true');
    expect(row.getAttribute('aria-disabled')).toBe('true');
  });
});

it('disables other team writes after a save response is interrupted', async () => {
  setup({ mode: 'edit', team: team(), dispatch: vi.fn().mockRejectedValue(new Error('Team request interrupted. The action may still have been applied; check the team board before trying again.')) });
  const name = screen.getByLabelText('Team name');
  await userEvent.clear(name);
  await userEvent.type(name, 'Changed team');
  await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Close this sheet to check.');
  expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Delete team' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save as a template' })).toBeDisabled();
  expect(name).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
  expect(screen.getByRole('alert')).toHaveTextContent('Close this sheet to check.');
});

describe('Team settings', () => {
  it('does not remove a lane added elsewhere while the form is open', async () => {
    const original=team();
    const props: TeamWizardProps={mode:'edit',team:original,templates:[five],models,dispatch:vi.fn(),onClose:vi.fn()};
    const {rerender}=render(<TeamWizard {...props} />);
    const updated=structuredClone(original);
    updated.lanes.push({...structuredClone(updated.lanes[0]),id:'new-external-lane',name:'New external lane'});
    rerender(<TeamWizard {...props} team={updated} />);
    await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
    expect(sent(props)).toEqual([]);
    expect(props.onClose).toHaveBeenCalled();
  });
  it('merges an unrelated settings change made while the form is open', async () => {
    const original=team();
    const props: TeamWizardProps={mode:'edit',team:original,templates:[five],models,dispatch:vi.fn(),onClose:vi.fn()};
    const {rerender}=render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('button',{name:/Limits/}));
    await choose('Daily token budget','5M tokens');
    const updated=structuredClone(original);
    updated.limits.timezone='America/Los_Angeles';
    rerender(<TeamWizard {...props} team={updated} />);
    await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
    expect(sent(props)).toEqual([{kind:'configure',changes:{limits:{...updated.limits,dailyTokens:5_000_000}},expected:{limits:updated.limits}}]);
  });

  it('keeps the draft and refuses to overwrite the same setting changed elsewhere', async () => {
    const original=team();
    const props: TeamWizardProps={mode:'edit',team:original,templates:[five],models,dispatch:vi.fn(),onClose:vi.fn()};
    const {rerender}=render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('button',{name:/Limits/}));
    await choose('Daily token budget','5M tokens');
    const updated=structuredClone(original);
    updated.limits.dailyTokens=9_000_000;
    rerender(<TeamWizard {...props} team={updated} />);
    await userEvent.click(screen.getByRole('button',{name:'Save changes'}));
    expect(screen.getByRole('alert')).toHaveTextContent('Team settings changed elsewhere');
    expect(box('Daily token budget').value).toBe('5M tokens');
    expect(sent(props)).toEqual([]);
    await userEvent.click(screen.getByRole('button',{name:'Discard draft and reload current settings'}));
    await userEvent.click(screen.getByRole('button',{name:/Limits/}));
    expect(box('Daily token budget').value).toBe('9M tokens');
  });

  it('can remove an existing ChatGPT limit without changing the team-wide limit', async () => {
    const t = team();
    t.limits.dailyGptTokens = 2_000_000;
    const p = setup({ mode: 'edit', team: t });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('ChatGPT daily limit', 'No separate ChatGPT limit');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{kind:'configure',changes:{limits:{...t.limits,dailyGptTokens:0}},expected:{limits:t.limits}}]);
  });

  it('shows recorded usage and the effect of selected local limits without implying an account balance', async () => {
    const t = team();
    t.budget.used = 1_200_000;
    t.budget.estimated = true;
    t.budget.providerUsage = { providers: { 'openai-codex': 700_000, GPT: 100_000 }, unattributed: 100_000 };
    t.limits.dailyTokens = 5_000_000;
    t.limits.dailyGptTokens = 2_000_000;
    setup({ mode: 'edit', team: t });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(screen.getByText(/approximately 1,200,000 team tokens/)).toHaveTextContent('3,800,000 tokens remain');
    expect(screen.getByText(/approximately 800,000 tokens attributed to ChatGPT/)).toHaveTextContent('1,200,000 attributed tokens remain');
    await choose('ChatGPT daily limit', 'No separate ChatGPT limit');
    expect(screen.getByText(/approximately 800,000 tokens attributed to ChatGPT/)).not.toHaveTextContent('remain');
    await choose('Daily token budget', 'No local limit');
    expect(screen.getByText(/approximately 1,200,000 team tokens/)).not.toHaveTextContent('remain');
    expect(screen.getByText(/Other teams and usage without a recorded provider/)).toHaveTextContent('cannot enforce an account-wide limit');
  });

  it('shows and changes the team time zone without presenting old-day usage as the new balance', async () => {
    const t = team();
    t.limits.timezone = 'UTC';
    t.limits.dailyTokens = 5_000_000;
    t.budget.used = 1_000_000;
    const p = setup({ mode: 'edit', team: t });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    const zone = screen.getByRole('textbox', { name: 'Team time zone' });
    expect(zone).toHaveValue('UTC');
    expect(screen.getByText(/1,000,000 team tokens/)).toHaveTextContent('4,000,000 tokens remain');
    await userEvent.clear(zone);
    await userEvent.type(zone, 'Not/AZone');
    expect(screen.getByText(/usage below is for the saved time zone, UTC/)).toBeInTheDocument();
    expect(screen.getByText(/1,000,000 team tokens/)).not.toHaveTextContent('tokens remain');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toHaveLength(0);
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes('Enter a valid time zone'))).toBe(true);
    await userEvent.clear(zone);
    await userEvent.type(zone, 'Africa/Douala');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{ kind: 'configure', changes: { limits: { ...t.limits, timezone: 'Africa/Douala' } }, expected: { limits: t.limits } }]);
  });
  it('lets the user reduce how often the idle manager checks for work', async () => {
    const t = team();
    t.jobs = [...new Set([...t.jobs, 'idle' as const])];
    const p = setup({ mode: 'edit', team: t });
    expect(screen.getByText(/Each check may use tokens/)).toBeInTheDocument();
    await choose('Manager check frequency', '15 minutes');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{ kind: 'configure', changes: { limits: { ...t.limits, managerCheckSeconds: 900 } }, expected: { limits: t.limits } }]);
  });

  it('preserves the manager check interval and provider cap when changing the team budget', async () => {
    const t = team();
    t.limits.managerCheckSeconds = 900;
    t.limits.dailyGptTokens = 2_000_000;
    const p = setup({ mode: 'edit', team: t });
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', '5M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{ kind: 'configure', changes: { limits: { ...t.limits, dailyTokens: 5_000_000 } }, expected: { limits: t.limits } }]);
  });

  it('opens on Manager, and saves only what changed', async () => {
    const t = team();
    const p = setup({ mode: 'edit', team: t });
    expect(screen.getByRole('heading', { name: 'Team settings · Release sprint' })).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Steps' })).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['1Manager', '2Lanes', '3Who decides', '4Limits']);
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    const scopes = screen.getAllByLabelText('What it owns');
    await userEvent.clear(scopes[1]); await userEvent.type(scopes[1], 'migrations');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Data' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await choose('Daily token budget', '5M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([
      { kind: 'configure', changes: { limits: { ...t.limits, dailyTokens: 5_000_000 } }, expected: { limits: t.limits } },
      { kind: 'remove_lane', laneId: 'ln-data' },
      { kind: 'add_lane', spec: { name: 'Lane 1', model: { strategy: 'opposite_vendor' }, scope: '', environment: 'worktree', dockerImage: null, mode: 'ask_edits', dailyTokens: 0, deadline: null, showStatus: false } },
    ]);
  });

  it('editing a lane sends edit_lane with only the changed fields', async () => {
    const p = setup({ mode: 'edit', team: team() });
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    await choose('Permissions', 'Edit auto', 0);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{ kind: 'edit_lane', laneId: 'ln-platform', changes: { mode: 'allow_edits' }, expected: { mode: team().lanes[0].mode } }]);
  });

  it('refuses to remove a lane that still works or asks', async () => {
    const p = setup({ mode: 'edit', team: team() });
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Platform' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Stop those lanes first: Platform still has a running task or an open question. Finish, move or answer it, then remove the lane.');
  });

  it('saves as a template and deletes the team after confirmation', async () => {
    const p = setup({ mode: 'edit', team: team() });
    await userEvent.click(screen.getByRole('button', { name: 'Save as a template' }));
    expect(sent(p)).toEqual([{ kind: 'save_template', name: 'Release sprint' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Delete team' }));
    const sheet = screen.getByRole('dialog', { name: 'Delete Release sprint?' });
    expect(within(sheet).getByText(/The manager and its 4 lane sessions end, and 1 running task is stopped/)).toBeTruthy();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete team' }));
    expect(sent(p).at(-1)).toEqual({ kind: 'delete_team' });
  });

  it('reports a template save and makes clear that unsaved edits are excluded', async () => {
    let finish!: () => void;
    const p = setup({ mode: 'edit', team: team(), dispatch: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })) });
    expect(screen.getByText(/Saving a template uses the team’s saved settings/)).toBeInTheDocument();
    const name = screen.getByLabelText('Team name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Unsaved name');
    await userEvent.click(screen.getByRole('button', { name: 'Save as a template' }));
    expect(sent(p)).toEqual([{ kind: 'save_template', name: 'Release sprint' }]);
    expect(screen.getByRole('status')).toHaveTextContent('Saving template');
    expect(screen.getByRole('button', { name: 'Save as a template' })).toBeDisabled();
    finish();
    expect(await screen.findByText('Template “Release sprint” saved from the team’s saved settings.')).toBeInTheDocument();
    expect(name).toHaveValue('Unsaved name');
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it('shows a template save failure in the sheet', async () => {
    setup({ mode: 'edit', team: team(), dispatch: vi.fn().mockRejectedValue(new Error('Template storage unavailable')) });
    await userEvent.click(screen.getByRole('button', { name: 'Save as a template' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Template storage unavailable');
    expect(screen.getByRole('button', { name: 'Save as a template' })).toBeEnabled();
  });
});

describe('one primary button per sheet', () => {
  it('in Team settings, Save changes is the primary and the only step action (sweep B18)', () => {
    setup({ mode: 'edit', team: team() });
    const primaries = screen.getAllByRole('button').filter((b) => b.getAttribute('data-variant') === 'filled');
    expect(primaries.map((b) => b.textContent)).toEqual(['Save changes']);
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('in New team, Next is the primary until the last step', () => {
    setup({ mode: 'create' });
    const foot = document.querySelector('.c-sheet-foot') as HTMLElement;
    const primaries = within(foot).getAllByRole('button').filter((b) => b.getAttribute('data-variant') === 'filled');
    expect(primaries.map((b) => b.textContent)).toEqual(['Next']);
  });
});

describe('Start from (audit #1 and #17)', () => {
  // Audit (4a4824d) #1: "Distinguish built-in and user-saved templates." #17: "One empty-team choice with one keyboard
  // selection and a clear distinction between configure and launch."
  const lane = five.spec.lanes[0];
  const builtin = (id: string, name: string, lanes: number): Template => ({ id, name, builtin: true, spec: { ...five.spec, name, lanes: Array.from({ length: lanes }, (_, i) => ({ ...lane, name: `Lane ${i + 1}` })) } });
  const engine = [builtin('two', 'Manager and two lanes', 2), builtin('review', 'Builder and reviewer', 2), builtin('empty', 'Start empty', 0)];

  it('labels the engine starters as built in and a template the user saved as saved', () => {
    setup({ templates: [...engine, five] });
    expect(screen.getByRole('radio', { name: /Manager and two lanes/ })).toHaveTextContent('Built-in starter');
    expect(screen.getByRole('radio', { name: /Manager and two lanes/ })).not.toHaveTextContent('Saved template');
    expect(screen.getByRole('radio', { name: /My lanes/ })).toHaveTextContent('Saved template');
  });

  it('offers exactly one Start empty, which configures rather than launches', () => {
    setup({ templates: [...engine, five] });
    const empties = screen.getAllByRole('radio', { name: /Start empty/ });
    expect(empties).toHaveLength(1);
    expect(within(empties[0]).queryByRole('button', { name: 'Start now' })).toBeNull();
  });

  it('shows one Start now, in the footer, only once a template with lanes is picked (sweep B19)', async () => {
    setup({ templates: [...engine, five] });
    expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /Manager and two lanes/ }));
    expect(screen.getAllByRole('button', { name: 'Start now' })).toHaveLength(1);
  });
});

// 16 Dec: "create team DOES NOT WORK". The engine's starters carry no token budget (templates.rs) and their work comes
// from the conversation; the fixtures above gave them both, so Start now passed here and was refused by the engine.
describe('a built-in starter exactly as the engine sends it', () => {
  const noBudget = (id: string, name: string, gpt = 'gpt-6', claude = 'claude-opus'): Template => ({ id, name, builtin: true, spec: {
    name, managerModel: { provider: 'openai-codex', id: gpt }, source: { kind: 'conversation' }, jobs: ['idle', 'handover'], rules: team().rules,
    limits: { exhaustion: 'pause', smallerModels: {}, timezone: 'UTC' },
    lanes: [
      { name: 'Lane A', scope: '', model: { provider: 'openai-codex', id: gpt }, environment: 'worktree', mode: 'ask_edits', deadline: null, showStatus: true },
      { name: 'Lane B', scope: '', model: { provider: 'claude-code-cli', id: claude }, environment: 'worktree', mode: 'ask_edits', deadline: null, showStatus: true },
    ] } });
  const signedIn = [{ provider: 'openai-codex', id: 'gpt-6' }, { provider: 'claude-code-cli', id: 'claude-opus' }];
  const pick = () => userEvent.click(screen.getByRole('radio', { name: /Manager and two lanes/ }));
  const startNow = () => userEvent.click(screen.getByRole('button', { name: 'Start now' }));
  const created = (p: TeamWizardProps) => (sent(p)[0] as Extract<Command, { kind: 'create' }>).spec;

  it('Start now creates a starter without local token limits by default', async () => {
    const p = setup({ templates: [noBudget('two', 'Manager and two lanes')], models: signedIn });
    await pick();
    await startNow();
    expect(created(p)).toMatchObject({ source: { kind: 'conversation' }, managerModel: signedIn[0],
      limits: { dailyTokens: 0, timezone: 'Africa/Lagos' } });
    expect(created(p).lanes.map((l) => l.dailyTokens)).toEqual([0, 0]);
    expect(p.onClose).toHaveBeenCalled();
  });

  it('walking all the steps keeps the starter’s own source of work', async () => {
    const p = setup({ templates: [noBudget('two', 'Manager and two lanes')], models: signedIn });
    await pick();
    await next();
    expect(screen.getByRole('radio', { name: 'What I tell it in chat' })).toHaveAttribute('aria-checked', 'true');
    for (let i = 0; i < 3; i++) await next();
    await choose('Daily token budget', '1M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(created(p).source).toEqual({ kind: 'conversation' });
    expect(created(p).lanes.map((l) => l.dailyTokens)).toEqual([0, 0]);
  });

  it('a lane whose model the engine could not name is asked for, not sent blank', async () => {
    const p = setup({ templates: [noBudget('two', 'Manager and two lanes', 'gpt-6', '')], models: [signedIn[0]] });
    await pick();
    await choose('Daily token budget', '1M tokens');
    await startNow();
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Pick a model for Lane B.');
    expect(screen.getByRole('heading', { name: 'Lanes' })).toBeTruthy();
    // Picking it takes the message away; it does not stay red over a lane that has its model (on-screen check, 18 Dec).
    await choose('Model', 'gpt-6', 1);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('when the engine refuses', () => {
  const refuse = () => vi.fn().mockRejectedValue(new Error('The working folder changed or cannot be opened.'));

  it('New team stays open with what you entered and says why', async () => {
    const p = setup({ dispatch: refuse() });
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The working folder changed or cannot be opened.');
    expect(p.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /My lanes/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('cannot be sent twice while the engine is answering', async () => {
    let answer = () => {};
    const p = setup({ dispatch: vi.fn(() => new Promise<void>((r) => { answer = r; })) });
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    expect(p.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Start now' })).toBeDisabled();
    answer();
    await vi.waitFor(() => expect(p.onClose).toHaveBeenCalled());
    expect(p.dispatch).toHaveBeenCalledTimes(1);
  });

  it('Team settings stops at the first refused change and stays open', async () => {
    const p = setup({ mode: 'edit', team: team(), dispatch: refuse() });
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Data' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The working folder changed');
    expect(p.dispatch).toHaveBeenCalledTimes(1);
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it('a retry after a later change failed does not add the same lane again', async () => {
    const t = team();
    const dispatch = vi.fn((c: Command) => (c.kind === 'edit_lane' ? Promise.reject(new Error('Team changed')) : Promise.resolve()));
    const props: TeamWizardProps = { mode: 'edit', team: t, templates: [], models, dispatch, onClose: vi.fn() };
    const { rerender } = render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    await choose('Permissions', 'Edit auto', 0);
    await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByRole('alert');
    const added = { ...structuredClone(t.lanes[0]), ...(dispatch.mock.calls[0][0] as Extract<Command, { kind: 'add_lane' }>).spec, id: 'ln-new', taskId: null };
    rerender(<TeamWizard {...props} team={{ ...t, lanes: [...t.lanes, added] }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3));
    expect(dispatch.mock.calls.map(([c]) => c.kind)).toEqual(['add_lane', 'edit_lane', 'edit_lane']);
  });
});

describe('sweep B18 and B19', () => {
  it('New team shows no lane count before a start is chosen, and says what Start now does', async () => {
    setup();
    expect(screen.queryByText(/Manager and \d lane/)).toBeNull();
    expect(screen.getByText(/Start now creates the team from it as it is/)).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    expect(screen.getByText(/Manager and 5 lanes · asks you before/)).toBeTruthy();
  });
  it('Team settings has no native select and draws Delete team as a red button', async () => {
    setup({ mode: 'edit', team: team() });
    for (const n of [0, 1, 2, 3]) {
      await userEvent.click(within(screen.getByRole('navigation', { name: 'Steps' })).getAllByRole('button')[n]);
      expect(document.querySelector('.c-sheet select')).toBeNull();
    }
    const del = screen.getByRole('button', { name: 'Delete team' });
    expect(del).toHaveAttribute('data-variant', 'light');
    expect(del.getAttribute('style') ?? '').not.toContain('color: var(--red)');
  });
});

describe('project-aware lane defaults', () => {
  it.each([[false, 'This folder'], [null, 'This folder'], [true, 'Git worktree']] as const)(
    'uses the usable default when worktree availability is %s', async (available, expected) => {
      setup({ worktreeAvailable: available });
      await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
      await next(); await next();
      await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
      expect(box('Runs in')).toHaveValue(expected);
    },
  );

  it('does not change an existing lane when the capability check finishes', async () => {
    const props: TeamWizardProps = { mode: 'create', templates: [five], models, dispatch: vi.fn(), onClose: vi.fn(), worktreeAvailable: null };
    const { rerender } = render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('radio', { name: /Start empty/ }));
    await next(); await next();
    await userEvent.click(screen.getByRole('button', { name: 'Add lane' }));
    expect(box('Runs in')).toHaveValue('This folder');
    rerender(<TeamWizard {...props} worktreeAvailable />);
    expect(box('Runs in')).toHaveValue('This folder');
  });

  it('offers worktrees for a nested committed project without a stale Git warning', async () => {
    const builtIn: Template = { ...five, id: 'starter', name: 'Starter', builtin: true };
    setup({ templates: [builtIn], worktreeAvailable: true, worktreeNested: true });
    await userEvent.click(screen.getByRole('radio', { name: /Starter/ }));
    expect(screen.queryByText(/Git tools do not yet support projects rooted in a repository subfolder/)).not.toBeInTheDocument();
  });

  it('does not rewrite a user-saved template', async () => {
    const p = setup({ worktreeAvailable: false });
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    expect(screen.getByText(/this saved template uses worktrees/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    const created = sent(p)[0] as Extract<Command, { kind: 'create' }>;
    expect(created.spec.lanes.every((lane) => lane.environment === 'worktree')).toBe(true);
  });

  it('uses the shared folder for built-in starter lanes when worktrees cannot be verified', async () => {
    const builtIn: Template = { ...five, id: 'starter', name: 'Starter', builtin: true };
    const p = setup({ templates: [builtIn], worktreeAvailable: false });
    await userEvent.click(screen.getByRole('radio', { name: /Starter/ }));
    expect(screen.getByText(/These lanes use the same project folder/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start now' }));
    const created = sent(p)[0] as Extract<Command, { kind: 'create' }>;
    expect(created.spec.lanes.every((lane) => lane.environment === 'project')).toBe(true);
  });
});

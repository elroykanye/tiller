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

  it('has no team budget until you choose one, even from a template, and says so on Create team (MGR: no invented 2M)', async () => {
    const props: TeamWizardProps = { mode: 'create', templates: [five], models, dispatch: vi.fn(), onClose: vi.fn(), timeZone: 'Africa/Lagos' };
    render(<TeamWizard {...props} />);
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    expect(box('Daily token budget').value).toBe('');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(props.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Choose a daily token budget for the team.');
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
      limits: { dailyTokens: 1_000_000, exhaustion: 'pause', smallerModels: {}, timezone: 'Africa/Lagos' },
      lanes: [{ name: 'Lane 1', model: { provider: 'openai', id: 'gpt-5-codex' }, scope: '', environment: 'docker', dockerImage: null, mode: 'ask_edits', dailyTokens: 400_000, deadline: null, showStatus: false }],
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

  it('moving to a smaller model needs the exact smaller model for each provider in use', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('radio', { name: /My lanes/ }));
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    await userEvent.click(screen.getByRole('radio', { name: 'Move lanes to a smaller model, and say so' }));
    await choose('Daily token budget', '1M tokens');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Pick the smaller model for openai, anthropic.');
    await choose('Smaller model for openai', 'gpt-5-codex');
    await choose('Smaller model for anthropic', 'claude-haiku');
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }));
    const spec = (sent(p)[0] as Extract<Command, { kind: 'create' }>).spec;
    expect(spec.limits.exhaustion).toBe('smaller');
    expect(spec.limits.smallerModels).toEqual({ openai: { provider: 'openai', id: 'gpt-5-codex' }, anthropic: { provider: 'anthropic', id: 'claude-haiku' } });
  });

  it('every new team asks you to approve its first plan', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: /Limits/ }));
    const row = screen.getByRole('checkbox', { name: /The manager proposes a plan first/ });
    expect(row.getAttribute('aria-checked')).toBe('true');
    expect(row.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('Team settings', () => {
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
      { kind: 'configure', changes: { limits: { ...t.limits, dailyTokens: 5_000_000 } } },
      { kind: 'remove_lane', laneId: 'ln-data' },
      { kind: 'add_lane', spec: { name: 'Lane 1', model: { strategy: 'opposite_vendor' }, scope: '', environment: 'worktree', dockerImage: null, mode: 'ask_edits', dailyTokens: 400_000, deadline: null, showStatus: false } },
    ]);
  });

  it('editing a lane sends edit_lane with only the changed fields', async () => {
    const p = setup({ mode: 'edit', team: team() });
    await userEvent.click(screen.getByRole('button', { name: /Lanes/ }));
    await choose('Permissions', 'Edit auto', 0);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(sent(p)).toEqual([{ kind: 'edit_lane', laneId: 'ln-platform', changes: { mode: 'allow_edits' } }]);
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

  it('Start now asks for the missing budget on the same page, then creates the team with it', async () => {
    const p = setup({ templates: [noBudget('two', 'Manager and two lanes')], models: signedIn });
    await pick();
    await startNow();
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a daily token budget for the team.');
    await choose('Daily token budget', '1M tokens');
    await startNow();
    expect(created(p)).toMatchObject({ source: { kind: 'conversation' }, managerModel: signedIn[0],
      limits: { dailyTokens: 1_000_000, timezone: 'Africa/Lagos' } });
    expect(created(p).lanes.map((l) => l.dailyTokens)).toEqual([1_000_000, 1_000_000]);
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
    expect(created(p).lanes.map((l) => l.dailyTokens)).toEqual([1_000_000, 1_000_000]);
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

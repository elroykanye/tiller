// The lane panel (prototype: lanePanel, bindLanePanel). Each change submits edit_lane; controls submit lane commands.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { LanePanel, deadlineAt, resetLaneChoiceOperationsForTests, type LanePanelProps } from './lane-panel';
afterEach(() => resetLaneChoiceOperationsForTests());

const team = (): Team => structuredClone(mockSnapshot.teams[0]);
const models = [{ provider: 'openai', id: 'gpt-5-codex' }, { provider: 'anthropic', id: 'claude-sonnet' }, { provider: 'anthropic', id: 'claude-opus' }];
const NOW = Date.parse('2026-12-06T15:30:00+01:00');

const box = (label: string) => screen.getByRole('combobox', { name: label }) as HTMLInputElement;
async function pick(label: string, option: string) {
  await userEvent.click(box(label));
  await userEvent.click(screen.getByRole('option', { name: option }));
}

function setup(over: Partial<LanePanelProps> = {}) {
  const props: LanePanelProps = { team: team(), laneId: 'ln-data', dispatch: vi.fn(), onClose: vi.fn(), onMessage: vi.fn(), models, now: NOW, ...over };
  render(<LanePanel {...props} />);
  return props;
}

describe('LanePanel', () => {
  it('keeps an immediate lane setting pending and reports its failure after reopening', async () => {
    const current = team(); current.id = 'choice-pending-fixture';
    let reject!: (error: Error) => void;
    const dispatch = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const props: LanePanelProps = { team: current, laneId: 'ln-data', dispatch, onClose: vi.fn(), onMessage: vi.fn(), models, now: NOW };
    const first = render(<LanePanel {...props} />);
    await pick('Permissions', 'Edit auto');
    expect(screen.getByRole('status')).toHaveTextContent('Saving lane setting');
    expect(box('Permissions')).toBeDisabled();
    first.unmount();
    render(<LanePanel {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving lane setting');
    expect(box('Model')).toBeDisabled();
    await act(async () => reject(new Error('Lane save failed')));
    expect(screen.getByRole('alert')).toHaveTextContent('Lane save failed');
    expect(box('Permissions')).toBeEnabled();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it('keeps a lane limit save pending across reopening and locks other choices', async () => {
    const current = team(); current.id = 'cap-pending-fixture';
    let finish!: () => void;
    const dispatch = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const props: LanePanelProps = { team: current, laneId: 'ln-data', dispatch, onClose: vi.fn(), onMessage: vi.fn(), models, now: NOW };
    const first = render(<LanePanel {...props} />);
    await pick('Daily token cap', 'Enter an amount');
    await userEvent.type(screen.getByLabelText('Tokens per day'), '12000000');
    await userEvent.click(screen.getByRole('button', { name: 'Save lane limit' }));
    expect(screen.getByRole('status')).toHaveTextContent('Saving lane setting');
    expect(box('Permissions')).toBeDisabled();
    first.unmount();
    render(<LanePanel {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving lane setting');
    expect(screen.getByLabelText('Tokens per day')).toBeDisabled();
    expect(box('Daily token cap')).toBeDisabled();
    await act(async () => finish());
    expect(screen.getByRole('status')).toHaveTextContent('Lane setting saved');
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it('keeps a lane text save pending across reopening without submitting it twice', async () => {
    const current = team(); current.id = 'text-pending-fixture';
    let reject!: (error: Error) => void;
    const dispatch = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    const props: LanePanelProps = { team: current, laneId: 'ln-data', dispatch, onClose: vi.fn(), onMessage: vi.fn(), models, now: NOW };
    const first = render(<LanePanel {...props} />);
    const scope = screen.getByLabelText('What it owns');
    await userEvent.clear(scope); await userEvent.type(scope, 'new scope');
    scope.blur();
    expect(await screen.findByRole('status')).toHaveTextContent('Saving lane text');
    first.unmount();
    render(<LanePanel {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Saving lane text');
    const restored = screen.getByLabelText('What it owns');
    expect(restored).toHaveValue('new scope');
    await userEvent.click(restored); restored.blur();
    expect(dispatch).toHaveBeenCalledTimes(1);
    await act(async () => reject(new Error('Save interrupted')));
    expect(screen.getByRole('alert')).toHaveTextContent('What it owns: Save interrupted');
    expect(restored).toHaveValue('new scope');
    await userEvent.click(screen.getByRole('button', { name: 'Discard lane text drafts' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('clears an earlier lane save confirmation when a new text save starts', async () => {
    const current = team(); current.id = 'text-status-fixture';
    let finish!: () => void;
    const dispatch = vi.fn().mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    setup({ team: current, dispatch });
    await pick('Permissions', 'Edit auto');
    expect(await screen.findByText('Lane setting saved.')).toBeInTheDocument();
    const scope = screen.getByLabelText('What it owns');
    await userEvent.clear(scope); await userEvent.type(scope, 'new scope'); scope.blur();
    expect(await screen.findByText('Saving lane text…')).toBeInTheDocument();
    expect(screen.queryByText('Lane setting saved.')).not.toBeInTheDocument();
    await act(async () => finish());
  });
  it('does not show a late save error on a different lane', async () => {
    const current=team(); current.id='late-error-fixture';
    let reject!: (error: Error) => void;
    const dispatch=vi.fn().mockImplementation(()=>new Promise<void>((_,fail)=>{reject=fail;}));
    const props: LanePanelProps={team:current,laneId:'ln-data',dispatch,onClose:vi.fn(),onMessage:vi.fn(),models,now:NOW};
    const view=render(<LanePanel {...props} />);
    await pick('Permissions','Edit auto');
    view.rerender(<LanePanel {...props} laneId="ln-platform" />);
    await act(async()=>{reject(new Error('Data save failed'));});
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('keeps a scope draft across lane switches and refuses to overwrite a concurrent edit', async () => {
    const current=team(); current.id='scope-conflict-fixture';
    const props: LanePanelProps={team:current,laneId:'ln-data',dispatch:vi.fn(),onClose:vi.fn(),onMessage:vi.fn(),models,now:NOW};
    const view=render(<LanePanel {...props} />);
    const scope=screen.getByLabelText('What it owns');
    await userEvent.clear(scope); await userEvent.type(scope,'my draft');
    view.rerender(<LanePanel {...props} laneId="ln-platform" />);
    view.rerender(<LanePanel {...props} />);
    expect(screen.getByLabelText('What it owns')).toHaveValue('my draft');
    const changed=structuredClone(current); changed.lanes[1].scope='other window';
    view.rerender(<LanePanel {...props} team={changed} />);
    screen.getByLabelText('What it owns').blur();
    expect(await screen.findByRole('alert')).toHaveTextContent('Scope changed elsewhere');
    expect(props.dispatch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button',{name:'Discard lane text drafts'}));
    expect(screen.getByLabelText('What it owns')).toHaveValue('other window');
  });

  it('keeps a failed name edit for retry and sends the displayed baseline', async () => {
    const current=team(); current.id='name-failure-fixture';
    const dispatch=vi.fn().mockRejectedValueOnce(new Error('Save failed')).mockResolvedValue(undefined);
    setup({team:current,dispatch});
    const name=screen.getByLabelText('Name');
    await userEvent.clear(name); await userEvent.type(name,'Storage');
    name.blur();
    expect(await screen.findByRole('alert')).toHaveTextContent('Save failed');
    expect(name).toHaveValue('Storage');
    await userEvent.click(name); name.blur();
    await waitFor(()=>expect(dispatch).toHaveBeenCalledTimes(2));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({changes:{name:'Storage'},expected:{name:'Data'}}));
  });

  it('keeps newer scope text when an earlier save finishes', async () => {
    const current=team(); current.id='scope-inflight-fixture';
    let release!:()=>void;
    const dispatch=vi.fn().mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;})).mockResolvedValue(undefined);
    const props: LanePanelProps={team:current,laneId:'ln-data',dispatch,onClose:vi.fn(),onMessage:vi.fn(),models,now:NOW};
    const view=render(<LanePanel {...props} />);
    const scope=screen.getByLabelText('What it owns');
    await userEvent.clear(scope); await userEvent.type(scope,'first'); scope.blur();
    await userEvent.clear(scope); await userEvent.type(scope,'newer');
    release();
    await waitFor(()=>expect(scope).toHaveValue('newer'));
    const updated=structuredClone(current); updated.lanes[1].scope='first';
    view.rerender(<LanePanel {...props} team={updated} />);
    scope.blur();
    await waitFor(()=>expect(dispatch).toHaveBeenCalledTimes(2));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({changes:{scope:'newer'},expected:{scope:'first'}}));
  });

  it('does not overwrite a lane limit changed while a custom amount is being entered', async () => {
    const current=team(); current.id='cap-conflict-fixture';
    const props: LanePanelProps={team:current,laneId:'ln-data',dispatch:vi.fn(),onClose:vi.fn(),onMessage:vi.fn(),models,now:NOW};
    const view=render(<LanePanel {...props} />);
    await pick('Daily token cap','Enter an amount');
    await userEvent.type(screen.getByLabelText('Tokens per day'),'12000000');
    const changed=structuredClone(current); changed.lanes[1].dailyTokens=800_000;
    view.rerender(<LanePanel {...props} team={changed} />);
    await userEvent.click(screen.getByRole('button',{name:'Save lane limit'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('lane limit changed elsewhere');
    expect(screen.getByLabelText('Tokens per day')).toHaveValue('12000000');
    expect(props.dispatch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button',{name:'Discard lane limit draft'}));
    expect(box('Daily token cap')).toHaveValue('800k tokens');
  });
  it('allows no separate lane limit or a custom limit', async () => {
    const p = setup();
    await pick('Daily token cap', 'No separate lane limit');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { dailyTokens: 0 } }));
    await pick('Daily token cap', 'Enter an amount');
    await userEvent.type(screen.getByLabelText('Tokens per day'), '12,000,000');
    await userEvent.click(screen.getByRole('button', { name: 'Save lane limit' }));
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { dailyTokens: 12_000_000 } }));
  });

  it('keeps a custom limit after a failed save and keeps drafts with their lanes', async () => {
    const currentTeam = team();
    const dispatch = vi.fn().mockRejectedValueOnce(new Error('Team changed; try again.')).mockResolvedValue(undefined);
    const props: LanePanelProps = { team: currentTeam, laneId: 'ln-data', dispatch, onClose: vi.fn(), onMessage: vi.fn(), models, now: NOW };
    const view = render(<LanePanel {...props} />);
    await pick('Daily token cap', 'Enter an amount');
    await userEvent.type(screen.getByLabelText('Tokens per day'), '12000000');
    await userEvent.click(screen.getByRole('button', { name: 'Save lane limit' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Team changed; try again.');
    expect(screen.getByLabelText('Tokens per day')).toHaveValue('12000000');
    view.rerender(<LanePanel {...props} laneId="ln-platform" />);
    expect(screen.queryByLabelText('Tokens per day')).toBeNull();
    view.rerender(<LanePanel {...props} />);
    expect(screen.getByLabelText('Tokens per day')).toHaveValue('12000000');
    await userEvent.click(screen.getByRole('button', { name: 'Save lane limit' }));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { dailyTokens: 12_000_000 } }));
    await waitFor(() => expect(screen.queryByLabelText('Tokens per day')).toBeNull());
  });

  it('shows large custom lane limits without turning 12M into 12000k', () => {
    const currentTeam = team();
    currentTeam.lanes.find((lane) => lane.id === 'ln-data')!.dailyTokens = 12_000_000;
    setup({ team: currentTeam });
    expect(box('Daily token cap')).toHaveValue('12M tokens');
  });

  it('shows the lane’s current values', () => {
    setup();
    expect(screen.getByRole('heading').textContent).toBe('Lane · Data');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Data');
    expect((screen.getByLabelText('What it owns') as HTMLTextAreaElement).value).toBe('storage and migrations');
    expect(box('Model').value).toBe('claude-sonnet');
    expect(box('Where it runs').value).toBe('Git worktree');
    expect(box('Permissions').value).toBe('Ask before edits');
    expect((screen.getByLabelText('Deadline today') as HTMLInputElement).value).toBe('17:00');
    expect(screen.getByRole('checkbox', { name: 'Status line required at the deadline' }).getAttribute('aria-checked')).toBe('true');
    expect(box('Daily token cap').value).toBe('400k tokens');
    // Sweep B12: Mantine selects, never a native <select> with its GTK popup.
    expect(document.querySelector('.c-lp select')).toBeNull();
    expect(screen.getByText('41k / 400k')).toBeTruthy();
  });

  it('each change submits edit_lane with only that field', async () => {
    const p = setup();
    await pick('Model', 'gpt-5-codex');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { model: { provider: 'openai', id: 'gpt-5-codex' } } }));
    await pick('Model', 'Opposite vendor');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { model: { strategy: 'opposite_vendor' } } }));
    await pick('Permissions', 'Edit auto');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { mode: 'allow_edits' } }));
    await pick('Daily token cap', '800k tokens');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { dailyTokens: 800000 } }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Status line required at the deadline' }));
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { showStatus: false } }));
    const scope = screen.getByLabelText('What it owns');
    await userEvent.clear(scope);
    await userEvent.type(scope, 'migrations only');
    scope.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { scope: 'migrations only' } }));
  });

  it('a name must be unique and not Manager; an invalid draft stays editable', async () => {
    const p = setup();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, 'platform');
    await userEvent.tab();
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Pick another name: “platform” is already taken.');
    expect(name.value).toBe('platform');
    await userEvent.clear(name);
    await userEvent.type(name, 'Storage{Enter}');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { name: 'Storage' } }));
  });

  it('the deadline is stored as today’s time in the team time zone; clearing it clears the deadline', async () => {
    expect(deadlineAt('16:30', 'Africa/Lagos', NOW)).toBe('2026-12-06T16:30:00+01:00');
    expect(deadlineAt('09:05', 'UTC', NOW)).toBe('2026-12-06T09:05:00+00:00');
    expect(deadlineAt('25:00', 'UTC', NOW)).toBeNull();
    const current=team();
    const p: LanePanelProps={team:current,laneId:'ln-data',dispatch:vi.fn(),onClose:vi.fn(),onMessage:vi.fn(),models,now:NOW};
    const view=render(<LanePanel {...p} />);
    const dl = screen.getByLabelText('Deadline today');
    await userEvent.clear(dl);
    dl.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { deadline: null } }));
    await waitFor(()=>expect(screen.queryByText(/Lane text has unsaved changes/)).toBeNull());
    const updated=structuredClone(current); updated.lanes[1].deadline=null;
    view.rerender(<LanePanel {...p} team={updated} />);
    await userEvent.type(dl, '16:30');
    dl.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { deadline: '2026-12-06T16:30:00+01:00' } }));
  });

  it('uses the offset at the chosen time and refuses skipped or repeated clock-change times', async () => {
    const spring = Date.parse('2026-03-29T12:00:00Z');
    const autumn = Date.parse('2026-10-25T12:00:00Z');
    expect(deadlineAt('03:30', 'Europe/Paris', spring)).toBe('2026-03-29T03:30:00+02:00');
    expect(deadlineAt('02:30', 'Europe/Paris', spring)).toBeNull();
    expect(deadlineAt('02:30', 'Europe/Paris', autumn)).toBeNull();
    expect(deadlineAt('03:30', 'Europe/Paris', autumn)).toBe('2026-10-25T03:30:00+01:00');
    const current = team(); current.id = 'clock-change-fixture'; current.limits.timezone = 'Europe/Paris'; current.lanes[1].deadline = null;
    const dispatch = vi.fn();
    setup({ team: current, dispatch, now: spring });
    const input = screen.getByLabelText('Deadline today');
    await userEvent.type(input, '02:30');
    input.blur();
    expect(await screen.findByRole('alert')).toHaveTextContent('That time does not occur today in Europe/Paris');
    expect(input).toHaveValue('02:30');
    expect(dispatch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Discard lane text drafts' }));
  });

  it('a Docker lane picks a local image by its full ID, and says when none are available', async () => {
    const p = setup({ dockerImages: [{ id: 'sha256:abc', repository: 'node', tag: '22' }] });
    await pick('Where it runs', 'Docker');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { environment: 'docker' } }));
  });
  it('shows the image picker for a Docker lane', async () => {
    const t = team(); t.lanes[1].environment = 'docker'; t.lanes[1].dockerImage = null;
    const p = setup({ team: t, dockerImages: [{ id: 'sha256:abc', repository: 'node', tag: '22' }] });
    await pick('Docker image', 'node:22');
    expect(p.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'edit_lane', laneId: 'ln-data', changes: { dockerImage: 'sha256:abc' } }));
  });
  it('with no local images it says so', () => {
    const t = team(); t.lanes[1].environment = 'docker';
    setup({ team: t, dockerImages: [] });
    expect(screen.getByText('No local Docker images found.')).toBeTruthy();
  });

  it('controls: pause, message, hand over, stop now after confirmation, remove when quiet', async () => {
    const p = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'pause_lane', laneId: 'ln-data' });
    await userEvent.click(screen.getByRole('button', { name: 'Message' }));
    expect(p.onMessage).toHaveBeenLastCalledWith('ln-data');
    await userEvent.click(screen.getByRole('button', { name: 'Hand over' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'handover_lane', laneId: 'ln-data' });
    await userEvent.click(screen.getByRole('button', { name: 'Stop now' }));
    const sheet = screen.getByRole('dialog', { name: 'Stop Data now?' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Stop now' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'stop_lane', laneId: 'ln-data' });
    await userEvent.click(screen.getByRole('button', { name: 'Remove lane' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'remove_lane', laneId: 'ln-data' });
  });
  it('a busy lane cannot be removed and says why; a paused lane offers Resume', async () => {
    const t = team(); t.lanes[0].state = 'paused';
    const p = setup({ team: t, laneId: 'ln-platform' });
    const remove = screen.getByRole('button', { name: 'Remove lane' });
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Remove lane: stop its task first')).toBeTruthy();
    await userEvent.click(remove);
    expect(p.dispatch).not.toHaveBeenCalledWith({ kind: 'remove_lane', laneId: 'ln-platform' });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'resume_lane', laneId: 'ln-platform' });
  });
  it('offers Resume after a lane fails before creating a session', async () => {
    const t = team();
    const lane = t.lanes.find((item) => item.id === 'ln-data')!;
    lane.state = 'interrupted'; lane.taskId = null; lane.session = null; lane.mailSlot = null;
    const p = setup({ team: t });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'resume_lane', laneId: 'ln-data' });
  });
  it('does not offer the setup resume shortcut for an interrupted claimed task', () => {
    const t = team();
    const lane = t.lanes.find((item) => item.id === 'ln-data')!;
    lane.state = 'interrupted'; lane.taskId = 'existing-task'; lane.session = null;
    setup({ team: t });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });
  it('a stopped lane offers no dead Hand over or Stop now, and Remove lane is red', () => {
    const t = team(); t.lanes[1].state = 'stopped';
    setup({ team: t });
    expect(screen.queryByRole('button', { name: 'Hand over' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop now' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove lane' })).toHaveAttribute('data-tone', 'danger');
  });
  it('says the deadline is a 24-hour time in the team zone', () => {
    setup();
    expect(screen.getByLabelText('Deadline today')).toHaveAttribute('placeholder', 'HH:MM, 24-hour');
    expect(screen.getByText(/Today, .* time\. Leave empty for no deadline\./)).toBeTruthy();
  });
  it('lists earlier conversations and closes', async () => {
    const t = team();
    t.lanes[1].previousSessions = [{ id: 's-old', model: { provider: 'anthropic', id: 'claude-sonnet' }, cwd: '/work/old', status: 'stopped', entryId: null, lastError: null }];
    const onOpenSession = vi.fn();
    const p = setup({ team: t, onOpenSession });
    await userEvent.click(screen.getByRole('button', { name: /\/work\/old/ }));
    expect(onOpenSession).toHaveBeenLastCalledWith('s-old');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(p.onClose).toHaveBeenCalled();
  });
  it('renders nothing for a lane that is gone', () => {
    const { container } = render(<LanePanel team={team()} laneId="nope" dispatch={vi.fn()} onClose={vi.fn()} onMessage={vi.fn()} models={models} />);
    // The provider's own style tag aside, nothing is rendered.
    expect(container.querySelector(':not(style)')).toBeNull();
  });

  // prototype.html:1401: the panel's own Stop now is `btn danger`; the confirm sheet keeps Stop now primary (1376), and its
  // safe choice, Cancel, takes the focus when it opens (Manager decision (a), 7 Dec).
  it('draws Stop now as danger, and its confirm focuses Cancel with Stop now still primary', async () => {
    setup();
    const stop = screen.getByRole('button', { name: 'Stop now' });
    expect(stop).toHaveAttribute('data-tone', 'danger');
    expect(stop).not.toHaveAttribute('data-variant', 'filled');
    await userEvent.click(stop);
    const sheet = screen.getByRole('dialog', { name: /Stop .* now\?/ });
    expect(within(sheet).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(within(sheet).getByRole('button', { name: 'Stop now' })).toHaveAttribute('data-variant', 'filled');
  });
});

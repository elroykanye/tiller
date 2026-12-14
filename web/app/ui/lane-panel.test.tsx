// The lane panel (prototype: lanePanel, bindLanePanel). Each change submits edit_lane; controls submit lane commands.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { LanePanel, deadlineAt, type LanePanelProps } from './lane-panel';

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
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { model: { provider: 'openai', id: 'gpt-5-codex' } } });
    await pick('Model', 'Opposite vendor');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { model: { strategy: 'opposite_vendor' } } });
    await pick('Permissions', 'Edit auto');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { mode: 'allow_edits' } });
    await pick('Daily token cap', '800k tokens');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { dailyTokens: 800000 } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Status line required at the deadline' }));
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { showStatus: false } });
    const scope = screen.getByLabelText('What it owns');
    await userEvent.clear(scope);
    await userEvent.type(scope, 'migrations only');
    scope.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { scope: 'migrations only' } });
  });

  it('a name must be unique and not Manager; a refused name is put back', async () => {
    const p = setup();
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, 'platform');
    await userEvent.tab();
    expect(p.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Pick another name: “platform” is already taken.');
    expect(name.value).toBe('Data');
    await userEvent.clear(name);
    await userEvent.type(name, 'Storage{Enter}');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { name: 'Storage' } });
  });

  it('the deadline is stored as today’s time in the team time zone; clearing it clears the deadline', async () => {
    expect(deadlineAt('16:30', 'Africa/Lagos', NOW)).toBe('2026-12-06T16:30:00+01:00');
    expect(deadlineAt('09:05', 'UTC', NOW)).toBe('2026-12-06T09:05:00+00:00');
    expect(deadlineAt('25:00', 'UTC', NOW)).toBeNull();
    const p = setup();
    const dl = screen.getByLabelText('Deadline today');
    await userEvent.clear(dl);
    dl.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { deadline: null } });
    await userEvent.type(dl, '16:30');
    dl.blur();
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { deadline: '2026-12-06T16:30:00+01:00' } });
  });

  it('a Docker lane picks a local image by its full ID, and says when none are available', async () => {
    const p = setup({ dockerImages: [{ id: 'sha256:abc', repository: 'node', tag: '22' }] });
    await pick('Where it runs', 'Docker');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { environment: 'docker' } });
  });
  it('shows the image picker for a Docker lane', async () => {
    const t = team(); t.lanes[1].environment = 'docker'; t.lanes[1].dockerImage = null;
    const p = setup({ team: t, dockerImages: [{ id: 'sha256:abc', repository: 'node', tag: '22' }] });
    await pick('Docker image', 'node:22');
    expect(p.dispatch).toHaveBeenLastCalledWith({ kind: 'edit_lane', laneId: 'ln-data', changes: { dockerImage: 'sha256:abc' } });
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

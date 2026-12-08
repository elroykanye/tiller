// The frame's live poll (Manager, 7 Dec): while the selected task's turn runs, the frame reads the engine's live report for
// that task and hands it to the conversation, so the text streaming in and the engine's own activity reach the agent row.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { sampleConversations } from './sample-chat';

const task = (title: RegExp) => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: title });
const restore = sampleWorkspace.tasks.find((t) => /Fix session restore/.test(t.title))!;
// The turn after your message: the last entry is yours, and the engine says the turn runs.
const withRunning = (running: boolean) => {
  const c = sampleConversations[restore.id];
  return { ...sampleConversations, [restore.id]: { ...c, running, entries: [...c.entries, { kind: 'you' as const, id: 'mine', text: 'Check the readme links.' }] } };
};

describe('the live reply of a running turn', () => {
  it('reads the selected task’s live report and shows its streaming text in the agent row', async () => {
    const user = userEvent.setup();
    const live = vi.fn(async () => ({ text: 'Two links are bro', activity: null }));
    render(<CalmFrame workspace={sampleWorkspace} conversations={withRunning(true)} routes={{ live }} />);
    await user.click(task(/Fix session restore/));
    const row = await screen.findByRole('status', { name: 'Agent working' });
    await vi.waitFor(() => expect(row).toHaveTextContent('Two links are bro'));
    expect(live).toHaveBeenCalledWith(restore.id);
  });

  it('shows the engine’s activity in place of Thinking', async () => {
    const user = userEvent.setup();
    const live = vi.fn(async () => ({ text: null, activity: 'Reading README.md' }));
    render(<CalmFrame workspace={sampleWorkspace} conversations={withRunning(true)} routes={{ live }} />);
    await user.click(task(/Fix session restore/));
    await vi.waitFor(() => expect(screen.getByRole('status', { name: 'Agent working' })).toHaveTextContent('Reading README.md'));
  });

  it('reads every 250 ms while the turn runs, so the steps move as they happen', async () => {
    const user = userEvent.setup();
    const live = vi.fn(async () => ({ text: null, activity: null }));
    render(<CalmFrame workspace={sampleWorkspace} conversations={withRunning(true)} routes={{ live }} />);
    await user.click(task(/Fix session restore/));
    const from = live.mock.calls.length;
    await new Promise((r) => setTimeout(r, 900));
    expect(live.mock.calls.length - from).toBeGreaterThanOrEqual(3);
  });

  it('reads once a second while the turn is idle and shows none of it', async () => {
    const user = userEvent.setup();
    const live = vi.fn(async () => ({ text: 'stale', activity: null }));
    render(<CalmFrame workspace={sampleWorkspace} conversations={withRunning(false)} routes={{ live }} />);
    await user.click(task(/Fix session restore/));
    const from = live.mock.calls.length;
    await new Promise((r) => setTimeout(r, 1_150));
    expect(live.mock.calls.length - from).toBeGreaterThanOrEqual(1);
    expect(live.mock.calls.length - from).toBeLessThanOrEqual(2);
    expect(screen.queryByText('stale')).toBeNull();
  });
});

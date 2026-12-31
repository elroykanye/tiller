// The sign of life between Send and the reply (Elroy, 7 Dec: "no loading or thinking indicator ... it feels like I look
// at a wall"). From the moment the engine accepts a message until its first reply text or tool, the conversation shows an
// agent row with the working dots, "Thinking" (or the engine's own activity text), the model and the seconds waited; a
// reply streaming in keeps the dots at its end; 120 s with no event says so, with Stop and Retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from './test-render';
import { ChatView } from './chat';
import type { ChatEntry, Conversation } from './conversation';

const you: ChatEntry = { kind: 'you', id: 'm0', text: 'Check the readme links.' };
const conv = (entries: ChatEntry[], running: boolean): Conversation => ({ running, model: 'GPT-5.5', contextPercent: null, entries });
const working = () => screen.queryByRole('status', { name: 'Agent working' });

it('shows streamed text while an initial run has a queued acknowledgement', () => {
  const queued: ChatEntry = { kind: 'say', id: 'queued', by: 'Tiller', text: 'Queued a run on Claude.' };
  render(<ChatView conversation={conv([you, queued], true)} live={{ text: 'A partial reply', activity: null }} onAnswer={() => {}} />);
  expect(working()).toHaveTextContent('A partial reply');
});

it('shows activity for an initial run before its first output and clears it when finished', () => {
  const queued: ChatEntry = { kind: 'say', id: 'queued', by: 'Tiller', text: 'Queued a run on Claude.' };
  const entries = [you, queued];
  const view = render(<ChatView conversation={{ ...conv(entries, true), initialRunActive: true }} onAnswer={() => {}} />);
  expect(working()).toHaveTextContent('Thinking');
  view.rerender(<ChatView conversation={conv(entries, false)} onAnswer={() => {}} />);
  expect(working()).toBeNull();
});

it('keeps the draft and confirms the exact unknown attempt without replay', async () => {
  const recover = vi.fn(async () => {});
  const conversation = { ...conv([], false), unknownRecovery: { chatId: 'chat-a', dispatchId: 'attempt-a' } };
  render(<ChatView conversation={conversation} onContinueUnknown={recover} onAnswer={() => {}} />);
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'keep this draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue without replay' }));
  expect(recover).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: 'Continue without replay' })).toHaveTextContent('will not be sent again');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Continue$/ })); });
  expect(recover).toHaveBeenCalledWith({ chatId: 'chat-a', dispatchId: 'attempt-a' });
  expect(input).toHaveValue('keep this draft');
});

it('dismisses a recovery confirmation when the attempt changes', () => {
  const recover = vi.fn();
  const conversation = { ...conv([], false), unknownRecovery: { chatId: 'chat-a', dispatchId: 'attempt-a' } };
  const view = render(<ChatView conversation={conversation} onContinueUnknown={recover} onAnswer={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue without replay' }));
  expect(screen.getByRole('dialog', { name: 'Continue without replay' })).toBeInTheDocument();
  view.rerender(<ChatView conversation={{ ...conversation, unknownRecovery: { chatId: 'chat-a', dispatchId: 'attempt-b' } }} onContinueUnknown={recover} onAnswer={() => {}} />);
  expect(screen.queryByRole('dialog', { name: 'Continue without replay' })).not.toBeInTheDocument();
  expect(recover).not.toHaveBeenCalled();
});

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function sendFirst(onSend = vi.fn(async () => {}), props: Partial<Parameters<typeof ChatView>[0]> = {}) {
  const view = render(<ChatView conversation={conv([], false)} onSend={onSend} onAnswer={() => {}} {...props} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Check the readme links.' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
  return view;
}

describe('the agent row while a reply is awaited', () => {
  it('distinguishes active mail from an uncertain saved delivery', () => {
    const openHistory = vi.fn();
    const openSeparateChat = vi.fn();
    const view = render(<ChatView conversation={{ ...conv([], false), mailRecovery: {
      pendingAdmissions: 1, activeAdmissions: 1, unknownAdmissions: 0, pendingSettlements: 0,
    } }} onAnswer={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
    view.rerender(<ChatView conversation={{ ...conv([], false), mailRecovery: {
      pendingAdmissions: 1, activeAdmissions: 0, unknownAdmissions: 1, pendingSettlements: 0,
      unknownDeliveries: [{ key: 'team-letter-1', source: 'human' }],
    } }} onAnswer={() => {}} onOpenHistory={openHistory} onOpenSeparateChat={openSeparateChat} />);
    expect(screen.getByRole('alert')).toHaveTextContent('has not yet confirmed');
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller has not resent it');
    expect(screen.getByText(/Source: human/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open session history' }));
    expect(openHistory).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open new chat composer' }));
    expect(openSeparateChat).toHaveBeenCalledTimes(1);
  });
  it('shows sending immediately while the engine is still accepting the message', async () => {
    let reject!: (error: Error) => void;
    const onSend = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
    render(<ChatView conversation={conv([], false)} onSend={onSend} onAnswer={() => {}} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(box, { target: { value: 'Check the readme links.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(working()).toHaveTextContent('Sending');
    await act(async () => { reject(new Error('Session is busy')); });
    expect(working()).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Session is busy');
    expect(box).toHaveValue('Check the readme links.');
  });
  it('shows the dots, Thinking, the model and the seconds waited as soon as Send is accepted, before any event', async () => {
    await sendFirst();
    const row = working();
    expect(row).not.toBeNull();
    expect(row!.querySelector('.c-typing')).not.toBeNull();
    expect(row).toHaveTextContent('Thinking');
    expect(row).toHaveTextContent('GPT-5.5');
    expect(row).toHaveTextContent('0s');
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(working()).toHaveTextContent('3s');
  });

  it('goes away when the first reply text or tool arrives', async () => {
    const view = await sendFirst();
    view.rerender(<ChatView conversation={conv([you], true)} onSend={vi.fn()} onAnswer={() => {}} />);
    expect(working()).not.toBeNull();
    view.rerender(<ChatView conversation={conv([you, { kind: 'tool', id: 't1', tool: 'Read', target: 'README.md', running: true }], true)} onSend={vi.fn()} onAnswer={() => {}} />);
    expect(working()).toBeNull();
  });

  it('gives way to the engine’s error on the next read when it could not run the turn, not after the 2-minute stall', async () => {
    // Native smoke, 7 Dec: a follow-up to a blocked Claude chat; the engine added "Tiller could not start Claude Code"
    // 1535 ms after Send and reported nothing running.
    const view = await sendFirst();
    expect(working()).not.toBeNull();
    const error: ChatEntry = { kind: 'say', id: 'm1', by: 'Tiller', text: 'Tiller could not start Claude Code. Check the Claude Code installation.' };
    view.rerender(<ChatView conversation={conv([you, error], false)} onSend={vi.fn()} onAnswer={() => {}} />);
    expect(working()).toBeNull();
    expect(screen.queryByText('Thinking')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(/could not start Claude Code/)).toBeInTheDocument();
  });

  it('shows no row when nothing was sent and the agent is idle', () => {
    render(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'GPT', text: 'Done.' }], false)} onAnswer={() => {}} />);
    expect(working()).toBeNull();
  });

  it('shows the engine’s activity in place of Thinking, never a step it did not report', async () => {
    await sendFirst(undefined, { live: { text: null, activity: 'Reading README.md' } });
    expect(working()).toHaveTextContent('Reading README.md');
    expect(working()).not.toHaveTextContent('Thinking');
  });

  it('keeps the dots at the end of a reply still streaming in', async () => {
    await sendFirst(undefined, { live: { text: 'Two links are bro', activity: null } });
    const row = working()!;
    expect(row).toHaveTextContent('Two links are bro');
    expect(row.lastElementChild?.querySelector('.c-typing') ?? row.querySelector('.c-typing:last-child')).not.toBeNull();
  });

  it('keeps the partial reply visible after Stop while the saved reply catches up', () => {
    const onStop = vi.fn();
    const view = render(<ChatView conversation={conv([you], true)} live={{ text: 'Partial reply', activity: null }} onStop={onStop} onAnswer={() => {}} />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Escape' });
    expect(onStop).toHaveBeenCalledOnce();
    view.rerender(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null }} onStop={onStop} onAnswer={() => {}} />);
    expect(working()).toHaveTextContent('Partial reply');
    const reply: ChatEntry = { kind: 'say', id: 'saved', by: 'GPT', text: 'Partial reply' };
    view.rerender(<ChatView conversation={conv([you, reply], false)} live={null} onStop={onStop} onAnswer={() => {}} />);
    expect(screen.getAllByText('Partial reply')).toHaveLength(1);
  });

  it('on a turn already running when opened, shows the row without a made-up wait time', () => {
    render(<ChatView conversation={conv([you], true)} onAnswer={() => {}} />);
    expect(working()).toHaveTextContent('Thinking');
    expect(working()).not.toHaveTextContent(/\d+s/);
  });

  it('after 120 s with no event, says so and offers Stop and Retry instead of spinning on', async () => {
    const onStop = vi.fn(); const onRetry = vi.fn();
    const view = await sendFirst(undefined, { onStop, onRetry });
    view.rerender(<ChatView conversation={conv([you], true)} onSend={vi.fn()} onStop={onStop} onRetry={onRetry} onAnswer={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(119_000); });
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(2_000); });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('No reply from GPT-5.5 for 2 minutes');
    expect(working()).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('a new event restarts the 120 s wait', async () => {
    const view = await sendFirst(undefined, { live: { text: null, activity: null } });
    await act(async () => { vi.advanceTimersByTime(100_000); });
    view.rerender(<ChatView conversation={conv([], false)} live={{ text: null, activity: 'Reading README.md' }} onSend={vi.fn()} onAnswer={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(100_000); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(working()).toHaveTextContent('Reading README.md');
  });
});

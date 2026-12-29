import { afterEach, expect, it, vi } from 'vitest';
afterEach(() => { vi.restoreAllMocks(); localStorage.removeItem('tiller.chat-drafts.v1'); localStorage.removeItem('tiller.chat-drafts.v2'); });
import { act, render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { sampleConversations } from './sample-chat';

vi.mock('./session-navigator', () => ({ SessionNavigator: () => <section aria-label="Sessions workspace">Session directory</section> }));

it('opens Sessions as a workspace and preserves the task draft on return', async () => {
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
  const task = within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ });
  await user.click(task);
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Unsent task draft');
  await user.click(screen.getByRole('button', { name: 'Sessions' }));
  expect(screen.getByRole('region', { name: 'Sessions workspace' })).toBeVisible();
  await user.click(task);
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Unsent task draft');
});

it('keeps each task draft with its own task', async () => {
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
  const tasks = within(screen.getByRole('navigation', { name: 'Tasks' }));
  await user.click(tasks.getByRole('button', { name: /Fix session restore/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'First draft');
  await user.click(tasks.getByRole('button', { name: /Calendar export/ }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Second draft');
  await user.click(tasks.getByRole('button', { name: /Fix session restore/ }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('First draft');
});

it('restores an unsent task draft after reopening the workspace', async () => {
  localStorage.removeItem('tiller.chat-drafts.v1');
  const user = userEvent.setup();
  const first = render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
  const task = () => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ });
  await user.click(task()); await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Recover this draft');
  first.unmount();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
  await user.click(task());
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Recover this draft');
  localStorage.removeItem('tiller.chat-drafts.v1');
});

it('does not erase newer task text if a send finishes after navigating away and back', async () => {
  localStorage.removeItem('tiller.chat-drafts.v1');
  let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  const tasks = within(screen.getByRole('navigation', { name: 'Tasks' }));
  const first = tasks.getByRole('button', { name: /Fix session restore/ });
  await user.click(first); await user.type(screen.getByRole('textbox', { name: 'Message' }), 'First');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.click(tasks.getByRole('button', { name: /Bundle PNG icon/ })); await user.click(first);
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'newer');
  await act(async () => { finish(); });
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('newer');
});

it('restores a failed send to its own task without replacing a newer draft', async () => {
  localStorage.removeItem('tiller.chat-drafts.v1');
  let fail!: (error: Error) => void;
  const onSend = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  const tasks = within(screen.getByRole('navigation', { name: 'Tasks' }));
  const first = tasks.getByRole('button', { name: /Fix session restore/ });
  await user.click(first); await user.type(screen.getByRole('textbox', { name: 'Message' }), 'First{Enter}');
  await user.click(tasks.getByRole('button', { name: /Bundle PNG icon/ })); await user.click(first);
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'newer');
  await act(async () => { fail(new Error('Session is busy')); });
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('First\n\nnewer');
  expect(screen.getByRole('alert')).toHaveTextContent('Delivery not confirmed: Session is busy');
});

it('restores an unresolved submission and newer draft on reopen without a late overwrite', async () => {
  let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const user = userEvent.setup();
  const first = render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  const task = () => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ });
  await user.click(task());
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'First{Enter}newer');
  first.unmount();
  const second = render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  await user.click(task());
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('First\n\nnewer');
  expect(screen.getByText(/A send was interrupted/)).toBeVisible();
  await user.type(screen.getByRole('textbox', { name: 'Message' }), ' again');
  await act(async () => { finish(); });
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('First\n\nnewer again');
  second.unmount();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  await user.click(task());
  expect(screen.getByText(/A previous send may have arrived/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: "I've checked; allow sending" }));
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
});

it('does not overwrite unreadable saved drafts when editing', async () => {
  localStorage.setItem('tiller.chat-drafts.v2', '{broken');
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend: vi.fn() }} />);
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'new text{Enter}');
  expect(localStorage.getItem('tiller.chat-drafts.v2')).toBe('{broken');
  expect(screen.getByText(/Could not read saved chat drafts/)).toBeVisible();
});

it('keeps early edits and can retry draft loading after storage is repaired', async () => {
  localStorage.setItem('tiller.chat-drafts.v2', '');
  const user = userEvent.setup(); const onSend = vi.fn();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'early text{Enter}');
  expect(localStorage.getItem('tiller.chat-drafts.v2')).toBe('');
  expect(onSend).not.toHaveBeenCalled();
  localStorage.setItem('tiller.chat-drafts.v2', JSON.stringify({ drafts: {}, pending: {} }));
  await user.click(screen.getByRole('button', { name: 'Retry draft storage' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('early text');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(onSend).toHaveBeenCalledOnce();
});

it('keeps edits and blocks sending when local draft storage is full', async () => {
  const original = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'tiller.chat-drafts.v2') throw new DOMException('Full', 'QuotaExceededError');
    return original.call(this, key, value);
  });
  const user = userEvent.setup(); const onSend = vi.fn();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'keep this{Enter}');
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('keep this');
  write.mockRestore();
  await user.click(screen.getByRole('button', { name: 'Retry draft storage' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('keep this');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(onSend).toHaveBeenCalledOnce();
});

it('recovers the pending copy after storage fails while a send rejects', async () => {
  let fail!: (error: Error) => void;
  const onSend = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
  const user = userEvent.setup();
  const first = render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  const task = () => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ });
  await user.click(task()); await user.type(screen.getByRole('textbox', { name: 'Message' }), 'first{Enter}newer');
  const original = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === 'tiller.chat-drafts.v2') throw new DOMException('Full', 'QuotaExceededError');
    return original.call(this, key, value);
  });
  await act(async () => { fail(new Error('Connection lost')); });
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('first\n\nnewer');
  first.unmount(); write.mockRestore();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
  await user.click(task());
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('first\n\nnewer');
  expect(screen.getByText(/A previous send may have arrived/)).toBeVisible();
});

it('does not block another task when one send has an uncertain outcome', async () => {
  const user = userEvent.setup();
  const onSend = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue(undefined);
  render(<CalmFrame workspace={sampleWorkspace} conversations={{ ...sampleConversations, png: { running: false, contextPercent: null, entries: [] } }} routes={{ onSend }} />);
  const tasks = within(screen.getByRole('navigation', { name: 'Tasks' }));
  const first = tasks.getByRole('button', { name: /Fix session restore/ });
  await user.click(first); await user.type(screen.getByRole('textbox', { name: 'Message' }), 'first{Enter}');
  expect(await screen.findByRole('alert')).toHaveTextContent('Delivery not confirmed');
  await user.click(tasks.getByRole('button', { name: /Bundle PNG icon/ }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'second{Enter}');
  expect(onSend).toHaveBeenCalledTimes(2);
  await user.click(first);
  expect(screen.getByText(/A previous send may have arrived/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
});

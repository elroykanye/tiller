import { expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from './test-render';
import userEvent from '@testing-library/user-event';
import { ChatView } from './chat';
it('preserves text typed while an asynchronous send is unresolved', async () => {
  const user = userEvent.setup(); let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  render(<ChatView conversation={{ running: false, contextPercent: null, entries: [] }} onSend={onSend} onAnswer={vi.fn()} />);
  const message = screen.getByRole('textbox', { name: 'Message' });
  await user.type(message, 'First message'); await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.type(message, 'new text');
  finish();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(message).toHaveValue('new text');
});

it('restores a rejected submission without losing the newer draft', async () => {
  const user = userEvent.setup(); let reject!: (error: Error) => void;
  const onSend = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
  render(<ChatView conversation={{ running: false, contextPercent: null, entries: [] }} onSend={onSend} onAnswer={vi.fn()} />);
  const message = screen.getByRole('textbox', { name: 'Message' });
  await user.type(message, 'First message{Enter}');
  await user.type(message, 'new text');
  reject(new Error('Session is busy'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Delivery not confirmed: Session is busy');
  expect(message).toHaveValue('First message\n\nnew text');
});

it('does not dispatch twice for two immediate Enter events', () => {
  const onSend = vi.fn(() => new Promise<void>(() => {}));
  render(<ChatView conversation={{ running: false, contextPercent: null, entries: [] }} onSend={onSend} onAnswer={vi.fn()} />);
  const message = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(message, { target: { value: 'send once' } });
  act(() => {
    fireEvent.keyDown(message, { key: 'Enter' });
    fireEvent.keyDown(message, { key: 'Enter' });
  });
  expect(onSend).toHaveBeenCalledOnce();
});

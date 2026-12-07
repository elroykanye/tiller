import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatView } from './chat';
it('preserves text typed while an asynchronous send is unresolved', async () => {
  const user = userEvent.setup(); let finish!: () => void;
  const onSend = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  render(<ChatView conversation={{ running: false, contextPercent: null, entries: [] }} onSend={onSend} onAnswer={vi.fn()} />);
  const message = screen.getByRole('textbox', { name: 'Message' });
  await user.type(message, 'First message'); await user.click(screen.getByRole('button', { name: 'Send' }));
  await user.type(message, ' plus new text');
  finish();
  await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  expect(message).toHaveValue('First message plus new text');
});

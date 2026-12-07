import { expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SessionDirectory } from './session-directory';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('lists the actual sessions and opens a selected session', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ version: 1, sessions: [{ id: 'a', title: 'Manager', role: 'Manager', model: 'GPT', busy: true, project_id: 'p' }], workers: [], hold: null });
  const open = vi.fn();
  render(<SessionDirectory onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: /Manager/ }));
  expect(open).toHaveBeenCalledWith('a');
});

it('sends a question between two sessions in the same project', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }, { id: 'b', title: 'Claude', role: 'Independent', model: 'Claude', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/mail') return { messages: [] } as never;
    return {} as never;
  });
  render(<SessionDirectory onOpen={() => {}} />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'From' }), { target: { value: 'a' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'To' }), { target: { value: 'b' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'What do you think?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to session' }));
  expect(await screen.findByText('No messages in this project.')).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('chats/a/ask', { chat_id: 'b', question: 'What do you think?', notify_when_idle: true });
});

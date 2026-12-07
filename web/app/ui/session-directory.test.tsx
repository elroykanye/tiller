import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SessionDirectory } from './session-directory';
import { SessionNavigator } from './session-navigator';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('lists the actual sessions and opens a selected session', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ version: 1, sessions: [{ id: 'a', title: 'Manager', role: 'Manager', model: 'GPT', busy: true, project_id: 'p' }], workers: [], hold: null });
  const open = vi.fn();
  render(<SessionDirectory onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: /Manager/ }));
  expect(open).toHaveBeenCalledWith('a', 'p', 'Manager');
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

it('clears a temporary live update error when polling recovers', async () => {
  vi.useFakeTimers();
  try {
    const snapshot = { sessions: [], hold: null };
    vi.mocked(request).mockReset().mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(snapshot);
    render(<SessionDirectory onOpen={() => {}} />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Live updates paused: Offline');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('opens the selected native session in its owning project', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'Manager', role: 'Manager', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
  expect(await screen.findByRole('heading', { name: 'Manager' })).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/a');
});

it('keeps drafts when switching between native session tabs', async () => {
  const sessions = [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }, { id: 'b', title: 'Claude', role: 'Independent', model: 'Claude', busy: false, project_id: 'p' }];
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions, hold: null } as never;
    if (path.startsWith('v1/projects/p/sessions/')) return { version: 1, session: path.split('/').at(-1), revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'GPT' }));
  const first = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(first).toBeEnabled());
  fireEvent.change(first, { target: { value: 'Draft for GPT' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Directory' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Claude' }));
  fireEvent.click(screen.getByRole('tab', { name: 'GPT' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Draft for GPT');
});

it('keeps an unfinished cross-session question when opening another session', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Unfinished question' } });
  fireEvent.click(screen.getByRole('button', { name: 'GPT' }));
  await screen.findByRole('heading', { name: 'GPT' });
  fireEvent.click(screen.getByRole('tab', { name: 'Directory' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Unfinished question');
});

it('discards a session draft when explicitly confirmed', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'GPT' }));
  const message = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(message).toBeEnabled());
  fireEvent.change(message, { target: { value: 'Discard me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Back to sessions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  fireEvent.click(screen.getByRole('tab', { name: 'GPT' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  expect(screen.queryByRole('dialog', { name: 'Discard session draft' })).not.toBeInTheDocument();
});

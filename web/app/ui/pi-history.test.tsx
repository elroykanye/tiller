import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiHistory } from './pi-history';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('forks the selected Pi history entry', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ rows: [{ id: 'entry', kind: 'message', role: 'user', text: 'Hello' }], count: 1, truncated: false })
    .mockResolvedValueOnce({ chat: { id: 'forked' } });
  const onFork = vi.fn();
  render(<PiHistory chat="c" onFork={onFork} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Fork from this entry' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/context/history', { action: 'fork', entry: 'entry' }));
  expect(onFork).toHaveBeenCalledWith('forked');
});

it('reads a team session through its project-owned native history route', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ rows: [{ id: 'e1', kind: 'message', role: 'user', text: 'Hello' }], count: 1, truncated: false });
  render(<PiHistory project="p" nativeSession={{ projectId: 'p', sessionId: 's' }} />);
  expect(await screen.findByText('1 entry')).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/s/history', { action: 'tree', retained_offset: 0 });
  expect(screen.getByText('Compaction is unavailable for this session in this view.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Fork from this entry' })).toBeDisabled();
});

it('does not navigate a fork whose chat is not its registered native session', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ rows: [{ id: 'entry', kind: 'message', role: 'user' }], count: 1, truncated: false })
    .mockResolvedValueOnce({ chat: { id: 'legacy-chat', reply_session: 'native-session' } });
  const onFork = vi.fn();
  render(<PiHistory chat="c" onFork={onFork} requireNativeFork />);
  fireEvent.click(await screen.findByRole('button', { name: 'Fork from this entry' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Fork created, but it cannot be opened as a native session');
  expect(onFork).not.toHaveBeenCalled();
});

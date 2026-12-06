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

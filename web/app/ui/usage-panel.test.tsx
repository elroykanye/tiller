import { render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { UsagePanel } from './usage-panel';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows reported token totals without inventing subscription spend', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ sessions: [{ id: 's', title: 'Chat', usage: { input: 100, output: 20, cached: 80, cacheWrite: 10, total: 210, replies: 1 } }] });
  render(<UsagePanel />);
  expect(await screen.findByText(/210 tokens/)).toBeInTheDocument();
  expect(screen.getByText(/exclude separate cache-warming and compaction usage/i)).toHaveTextContent(/Cached context is counted again/);
  expect(screen.getByText(/Subscription spend is not reported/)).toBeInTheDocument();
});
it('lists the session used most recently first, sessions with no usage last (preview 14 Dec)', async () => {
  // Preview 3245ba7: the chat just run was listed last, below six older sessions, and looked missing.
  const u = (at?: number) => ({ input: 1, output: 1, cached: 0, cacheWrite: 0, total: 2, replies: 1, ...(at ? { at } : {}) });
  vi.mocked(request).mockReset().mockResolvedValueOnce({ sessions: [
    { id: 'a', title: 'Hello', usage: u(Date.parse('2026-12-07T19:01:15Z')) },
    { id: 'b', title: 'Never used', usage: null },
    { id: 'c', title: 'Reply with the single word: ok', usage: u(Date.parse('2026-12-14T10:36:20Z')) },
    { id: 'd', title: 'Build', usage: u(Date.parse('2026-12-10T14:36:59Z')) },
  ] });
  render(<UsagePanel />);
  await screen.findByText('Hello');
  expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Reply with the single word: ok', 'Build', 'Hello', 'Never used']);
});

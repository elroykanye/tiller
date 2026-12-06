import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { UsagePanel } from './usage-panel';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows reported token totals without inventing subscription spend', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ sessions: [{ id: 's', title: 'Chat', usage: { input: 100, output: 20, cached: 80, cacheWrite: 10, total: 210, replies: 1 } }] });
  render(<UsagePanel />);
  expect(await screen.findByText(/210 tokens/)).toBeInTheDocument();
  expect(screen.getByText(/Subscription spend is not reported/)).toBeInTheDocument();
});

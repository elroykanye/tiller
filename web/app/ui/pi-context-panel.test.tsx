import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiContextPanel } from './pi-context-panel';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows Pi context usage without inventing a breakdown', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ context: { source: 'last_settled', tokens: 120, window: 16000, percent: 0.75, model: 'gpt-5' }, state: 'idle' });
  render(<PiContextPanel project="p" session="s" />);
  expect(await screen.findByText(/120 of 16,000 tokens/)).toBeInTheDocument();
  expect(screen.getByText(/does not report a category breakdown/)).toBeInTheDocument();
});

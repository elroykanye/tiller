import { render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiDiagnostics } from './pi-diagnostics';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows Pi version and subscription readiness from the engine', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ tiller_version: '0.1.0', pi_version: '0.99.0', bundled_runtime: true, parked_pi_workers: 1, subscriptions: { gpt: true, claude: false } });
  render(<PiDiagnostics />);
  expect(await screen.findByText('0.99.0')).toBeInTheDocument();
  expect(screen.getByText('Claude needs sign-in')).toBeInTheDocument();
});

it('writes the last run with the month in words, never 12/9/2026, 1:49:51 PM (sweep S12)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ tiller_version: '0.1.0', pi_version: '1.4.0', bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: true, claude: true }, last_run_turn: { observed_at_ms: Date.UTC(2026, 11, 9, 13, 49, 51) } });
  render(<PiDiagnostics />);
  const row = await screen.findByRole('group', { name: 'Last run' });
  expect(row.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
  expect(row).toHaveTextContent('2026');
  expect(screen.getByRole('button', { name: 'Refresh diagnostics' }).parentElement).toHaveClass('c-sactions');
});

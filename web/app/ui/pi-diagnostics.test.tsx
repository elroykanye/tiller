import { render, screen } from '@testing-library/react';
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

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WorkspaceOperations } from './workspace-operations';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('confirms stop all before sending the operation', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ policy: { halted: false, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: null, last_stop: null }).mockResolvedValueOnce({}).mockResolvedValueOnce({ policy: { halted: true, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: 'Stopped', last_stop: null });
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop all' }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm stop all' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('operations', { action: 'stop_all' }));
});

import { fireEvent, render, screen, waitFor } from './test-render';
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

it('words operations plainly: a red Stop all, a pause instead of a "freeze window", and quiet hours from themed time choices (sweep S5, S15)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ policy: { halted: false, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: null, last_stop: null });
  render(<WorkspaceOperations />);
  const stop = await screen.findByRole('button', { name: 'Stop all' });
  expect(stop).toHaveAttribute('data-tone', 'danger');
  const region = screen.getByRole('region', { name: 'Workspace operations' });
  expect(region).not.toHaveTextContent('Dispatch is available');
  expect(region).not.toHaveTextContent('Freeze window');
  expect(region.querySelector('input[type="time"], input[type="number"], input[type="checkbox"]:not([role="switch"])')).toBeNull();
  expect(screen.getByRole('switch', { name: 'Desktop notifications' })).not.toBeChecked();
});

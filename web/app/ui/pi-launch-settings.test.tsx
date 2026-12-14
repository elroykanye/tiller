import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiLaunchSettings } from './pi-launch-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('changes a bundled Pi resource flag while keeping other launch settings', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: { skills: true, native_mcp: true, thinking: 'high' }, version: '1.0' }).mockResolvedValueOnce({});
  render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi', { skills: false, native_mcp: true, thinking: 'high' }));
});

it('lays each flag out as a label with a themed switch, not a native checkbox at the far edge (sweep S4, S5)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: { skills: true }, version: '1.4.0' });
  render(<PiLaunchSettings />);
  const row = await screen.findByRole('group', { name: 'Skills' });
  expect(row).toHaveClass('c-sfield');
  expect(screen.getByRole('switch', { name: 'Skills' })).toBeChecked();
  expect(screen.getByRole('group', { name: 'Pi version' })).toHaveTextContent('1.4.0');
});

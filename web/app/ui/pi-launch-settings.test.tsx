import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiLaunchSettings } from './pi-launch-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('changes a bundled Pi resource flag while keeping other launch settings', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: { skills: true, native_mcp: true, thinking: 'high' }, version: '1.0' }).mockResolvedValueOnce({});
  render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi', { skills: false, native_mcp: true, thinking: 'high' }));
});

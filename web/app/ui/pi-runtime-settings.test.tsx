import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiRuntimeSettings } from './pi-runtime-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

it('writes compaction changes while retaining retry and transport overrides', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse' } }).mockResolvedValueOnce({ supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse', compaction: { enabled: true } } });
  render(<PiRuntimeSettings />);
  const control = await screen.findByRole('combobox', { name: 'Automatic compaction' });
  fireEvent.change(control, { target: { value: 'true' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime', { retry: { maxRetries: 4 }, transport: 'sse', compaction: { enabled: true } }));
});

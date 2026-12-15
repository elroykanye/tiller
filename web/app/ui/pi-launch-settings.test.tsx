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

// Elroy, 15 Dec: Settings looked poor. Thirteen bare switches ("Offline catalog", "Long cache") said nothing about what they do.
it('explains every launch switch in a line under its name', async () => {
  const all = ['context_files', 'project_resources', 'extensions', 'native_mcp', 'skills', 'prompt_templates', 'themes',
    'offline_catalog', 'long_cache', 'capture_requests', 'directory_listing', 'file_search', 'native_tool_search'];
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: Object.fromEntries(all.map((k) => [k, true])), version: '1.4.0' });
  render(<PiLaunchSettings />);
  await screen.findByRole('switch', { name: 'Skills' });
  const rows = screen.getAllByRole('group').filter((g) => g.classList.contains('c-sfield') && g.querySelector('[role="switch"]'));
  expect(rows).toHaveLength(13);
  for (const row of rows) expect(row.querySelector('.c-meta')?.textContent?.length ?? 0).toBeGreaterThan(20);
  expect(screen.getByRole('group', { name: 'Offline catalog' })).toHaveTextContent(/without checking online/);
});

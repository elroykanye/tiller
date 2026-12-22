import { fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { PiLaunchSettings } from './pi-launch-settings';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());
it('locks a draft after a failed manual check until retry succeeds', async () => {
  const value = { settings: { skills: true }, version: '1.0' };
  vi.mocked(request).mockReset().mockResolvedValueOnce(value).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(value);
  render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Check current Pi settings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Current Pi launch settings could not be checked');
  expect(screen.getByRole('alert')).not.toHaveTextContent('save was accepted');
  expect(screen.getByRole('switch', { name: 'Skills' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi launch settings' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Skills' })).toBeEnabled());
  expect(screen.getByRole('switch', { name: 'Skills' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('waits for the current settings check before allowing another edit or save', async () => {
  let finish!: (value: unknown) => void;
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async () => {
    if (++reads === 1) return { settings: { skills: true }, version: '1.0' } as never;
    return new Promise((resolve) => { finish = resolve; }) as never;
  });
  render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Check current Pi settings' }));
  expect(screen.getByRole('status')).toHaveTextContent('Refreshing Pi launch settings');
  expect(screen.getByRole('switch', { name: 'Skills' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save Pi launch settings' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Check current Pi settings' })).toBeDisabled();
  finish({ settings: { skills: true }, version: '1.0' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save Pi launch settings' })).toBeEnabled());
  expect(screen.getByRole('switch', { name: 'Skills' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('keeps a launch setting save pending across reopening', async () => {
  let finish!: () => void, skills = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/patch') return new Promise((resolve) => { finish = () => { skills = false; resolve({ settings: { skills } }); }; }) as never;
    return { settings: { skills }, version: '1.0' } as never;
  });
  const first = render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  first.unmount();
  render(<PiLaunchSettings />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving Pi launch settings');
  expect(await screen.findByRole('button', { name: 'Save Pi launch settings' })).toBeDisabled();
  finish();
  expect(await screen.findByText('Pi launch settings saved.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Skills' })).not.toBeChecked());
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'settings/pi/patch')).toHaveLength(1);
});
it('shows a failed pending launch save after reopening and retains the draft', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/patch') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { settings: { skills: true }, version: '1.0' } as never;
  });
  const first = render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  first.unmount(); render(<PiLaunchSettings />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving Pi launch settings');
  fail(new Error('Save unavailable'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable');
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Skills' })).not.toBeChecked());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Discard unsaved changes' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('changes a bundled Pi resource flag while keeping other launch settings', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: { skills: true, native_mcp: true, thinking: 'high' }, version: '1.0' }).mockResolvedValueOnce({ settings: { skills: false, native_mcp: true, thinking: 'high' } });
  render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/patch', { base: { skills: true, native_mcp: true, thinking: 'high' }, changes: { skills: false } }));
});

it('keeps an unsaved launch edit across reopening and saves only that edit', async () => {
  let current = { skills: true, native_mcp: true };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/patch') { current = { ...current, ...(body as { changes: object }).changes }; return { settings: current } as never; }
    return { settings: { ...current }, version: '1.0' } as never;
  });
  const view = render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  expect(screen.getByText('Unsaved changes.')).toBeInTheDocument();
  view.unmount();
  current.native_mcp = false;
  render(<PiLaunchSettings />);
  expect(await screen.findByRole('switch', { name: 'Skills' })).not.toBeChecked();
  expect(screen.getByRole('switch', { name: 'Native MCP' })).not.toBeChecked();
  expect(screen.getByText(/Unsaved changes stay/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  await waitFor(() => expect(current).toEqual({ skills: false, native_mcp: false }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it('uses the current value as the baseline when editing a second switch after reopening', async () => {
  let current = { skills: true, native_mcp: true };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/patch') { current = { ...current, ...(body as { changes: object }).changes }; return { settings: current } as never; }
    return { settings: { ...current }, version: '1.0' } as never;
  });
  const view = render(<PiLaunchSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Skills' }));
  view.unmount();
  current.native_mcp = false;
  render(<PiLaunchSettings />);
  await screen.findByRole('switch', { name: 'Skills' });
  fireEvent.click(screen.getByRole('switch', { name: 'Native MCP' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi launch settings' }));
  await waitFor(() => expect(current).toEqual({ skills: false, native_mcp: true }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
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
  expect(screen.getByRole('group', { name: 'Long cache' })).toHaveTextContent(/pricing depend on the provider/);
  expect(screen.getByRole('group', { name: 'Capture requests' })).toHaveTextContent(/can include conversation content/);
});

it('retries a failed initial read', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce({ settings: { skills: true }, version: '1.4.0' });
  render(<PiLaunchSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi launch settings' }));
  expect(await screen.findByRole('switch', { name: 'Skills' })).toBeChecked();
});

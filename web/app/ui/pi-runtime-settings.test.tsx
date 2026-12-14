import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiRuntimeSettings } from './pi-runtime-settings';
import { choose } from './settings-pick';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

it('writes compaction changes while retaining retry and transport overrides', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse' } }).mockResolvedValueOnce({ supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse', compaction: { enabled: true } } });
  render(<PiRuntimeSettings />);
  await screen.findByRole('region', { name: 'Pi runtime settings' });
  choose('Automatic compaction', 'On');
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime', { retry: { maxRetries: 4 }, transport: 'sse', compaction: { enabled: true } }));
});

it('saves per-model compaction budgets', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ supported: true, overrides: {} })
    .mockResolvedValueOnce({ supported: true, overrides: { compaction: { modelOverrides: { 'openai-codex/gpt-5': { reserveTokens: 4000 } } } } });
  render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Provider and model' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Reserved tokens for openai-codex/gpt-5' }), { target: { value: '4000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime', { compaction: { modelOverrides: { 'openai-codex/gpt-5': { reserveTokens: 4000 } } } }));
});

it('puts units beside the value, never "(ms)" in a label, and uses no native number spinners (sweep S5, S12)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ supported: true, overrides: { retry: { baseDelayMs: 2500 } } });
  render(<PiRuntimeSettings />);
  const region = await screen.findByRole('region', { name: 'Pi runtime settings' });
  expect(region.textContent).not.toMatch(/\(ms\)/);
  expect(region.querySelector('input[type="number"], select')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Retry base delay' })).toHaveValue('2 500');
});

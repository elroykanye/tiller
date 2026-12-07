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

it('saves per-model compaction budgets', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ supported: true, overrides: {} })
    .mockResolvedValueOnce({ supported: true, overrides: { compaction: { modelOverrides: { 'openai-codex/gpt-5': { reserveTokens: 4000 } } } } });
  render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Provider and model' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Reserved tokens for openai-codex/gpt-5' }), { target: { value: '4000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime', { compaction: { modelOverrides: { 'openai-codex/gpt-5': { reserveTokens: 4000 } } } }));
});

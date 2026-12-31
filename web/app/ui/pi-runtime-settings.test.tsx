import { fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { PiRuntimeSettings } from './pi-runtime-settings';
import { choose } from './settings-pick';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());
function runtimeResponses(responses: unknown[], fallback?: unknown) {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/diagnostics') return {} as never;
    const value = responses.length ? responses.shift() : fallback;
    if (value instanceof Error) throw value;
    return value as never;
  });
}
it('locks a runtime draft after a failed manual check until retry succeeds', async () => {
  const value = { supported: true, overrides: { retry: { maxRetries: 4 } } };
  runtimeResponses([value, new Error('Unavailable'), value]);
  render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check current Pi settings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Current Pi runtime settings could not be checked');
  expect(screen.getByRole('alert')).not.toHaveTextContent('save was accepted');
  expect(screen.getByRole('textbox', { name: 'Maximum retries' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi runtime settings' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Maximum retries' })).toBeEnabled());
  expect(screen.getByRole('textbox', { name: 'Maximum retries' })).toHaveValue('6');
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('keeps an in-flight runtime save visible after reopening', async () => {
  let finish!: () => void, retries = 4;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/runtime/patch') return new Promise((resolve) => { finish = () => { retries = 6; resolve({ overrides: { retry: { maxRetries: retries } } }); }; }) as never;
    return { supported: true, overrides: { retry: { maxRetries: retries } } } as never;
  });
  const first = render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '6' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  first.unmount(); render(<PiRuntimeSettings />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving Pi runtime settings');
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
  finish();
  expect(await screen.findByText('Pi runtime settings saved.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Maximum retries' })).toHaveValue('6'));
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'settings/pi/runtime/patch')).toHaveLength(1);
});

it('writes compaction changes while retaining retry and transport overrides', async () => {
  runtimeResponses([{ supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse' } }, { supported: true, overrides: { retry: { maxRetries: 4 }, transport: 'sse', compaction: { enabled: true } } }]);
  render(<PiRuntimeSettings />);
  expect(await screen.findByText(/Compaction summarizes older context/)).toHaveTextContent(/older compactions may be missing/);
  expect(screen.getByText(/Keeps cached context available/)).toHaveTextContent(/extra provider requests/);
  await screen.findByRole('region', { name: 'Pi runtime settings' });
  choose('Automatic compaction', 'On');
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime/patch', { base: { retry: { maxRetries: 4 }, transport: 'sse' }, changes: [{ path: ['compaction', 'enabled'], value: true }] }));
});

it('saves per-model compaction budgets', async () => {
  runtimeResponses([{ supported: true, overrides: {} }, { supported: true, overrides: { compaction: { modelOverrides: { 'openai-codex/gpt-5': { reserveTokens: 4000 } } } } }]);
  render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Provider and model' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Reserved tokens for openai-codex/gpt-5' }), { target: { value: '4000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/runtime/patch', { base: {}, changes: [{ path: ['compaction', 'modelOverrides', 'openai-codex/gpt-5'], value: { reserveTokens: 4000 } }] }));
});

it('does not silently omit a typed model when saving other runtime settings', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ supported: true, overrides: {} });
  render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '4' } });
  const model = screen.getByRole('textbox', { name: 'Provider and model' });
  fireEvent.change(model, { target: { value: 'openai/test-model' } });
  expect(screen.getByText(/Select Add model or clear this field/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save Pi runtime settings' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  expect(screen.getByRole('group', { name: 'openai/test-model' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save Pi runtime settings' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
  expect(model).toHaveValue('');
});

it('counts a typed model as an unsaved draft and can discard it', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ supported: true, overrides: {} });
  render(<PiRuntimeSettings />);
  const model = await screen.findByRole('textbox', { name: 'Provider and model' });
  fireEvent.change(model, { target: { value: 'openai/test-model' } });
  expect(screen.getByText('Unsaved changes.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
  expect(model).toHaveValue('');
  expect(screen.getByText('No unsaved changes.')).toBeInTheDocument();
});

it('explains that empty overrides inherit Pi settings rather than always using built-in defaults', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ supported: true, overrides: { compaction: { reserveTokens: 4000, modelOverrides: { 'fixture/model': {} } } } });
  render(<PiRuntimeSettings />);
  expect(await screen.findByText(/Project settings take precedence/)).toBeInTheDocument();
  expect(screen.getByText(/Pi use its own user settings before its built-in default/)).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Reserved tokens for fixture/model' })).toHaveAttribute('placeholder', 'Inherit');
  expect(screen.getByText(/Model-specific settings take precedence over general settings/)).toBeInTheDocument();
  expect(screen.getByText(/Pi does not read it from project settings/)).toBeInTheDocument();
});

it('preserves a draft across reopening and resets only the chosen option', async () => {
  let overrides = { retry: { maxRetries: 4 }, transport: 'sse' };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/runtime/patch') {
      expect(body).toEqual({ base: { retry: { maxRetries: 4 }, transport: 'sse' }, changes: [{ path: ['retry', 'maxRetries'], value: null }] });
      overrides = { retry: {}, transport: overrides.transport } as typeof overrides;
      return { supported: true, overrides } as never;
    }
    return { supported: true, overrides: structuredClone(overrides) } as never;
  });
  const view = render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '' } });
  view.unmount();
  overrides.transport = 'websocket';
  render(<PiRuntimeSettings />);
  expect(await screen.findByRole('textbox', { name: 'Maximum retries' })).toHaveValue('');
  expect(screen.getByText('Unsaved changes.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
  expect(overrides.transport).toBe('websocket');
});

it('requires review when the same runtime option changed elsewhere', async () => {
  let overrides = { retry: { maxRetries: 4 } };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/runtime/patch') {
      expect(body).toEqual({ base: { retry: { maxRetries: 8 } }, changes: [{ path: ['retry', 'maxRetries'], value: 6 }] });
      overrides = { retry: { maxRetries: 6 } }; return { supported: true, overrides } as never;
    }
    return { supported: true, overrides: structuredClone(overrides) } as never;
  });
  const view = render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '6' } });
  view.unmount();
  overrides.retry.maxRetries = 8;
  render(<PiRuntimeSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('current: 8');
  expect(screen.getByRole('button', { name: 'Save Pi runtime settings' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it('keeps a deliberate choice of the original value after another window changes it', async () => {
  let overrides = { retry: { maxRetries: 4 } };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/runtime/patch') {
      expect(body).toEqual({ base: { retry: { maxRetries: 8 } }, changes: [{ path: ['retry', 'maxRetries'], value: 4 }] });
      overrides = { retry: { maxRetries: 4 } }; return { supported: true, overrides } as never;
    }
    return { supported: true, overrides: structuredClone(overrides) } as never;
  });
  const view = render(<PiRuntimeSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Maximum retries' }), { target: { value: '6' } });
  view.unmount();
  overrides.retry.maxRetries = 8;
  render(<PiRuntimeSettings />);
  await screen.findByRole('alert');
  fireEvent.change(screen.getByRole('textbox', { name: 'Maximum retries' }), { target: { value: '4' } });
  expect(screen.getByRole('textbox', { name: 'Maximum retries' })).toHaveValue('4');
  fireEvent.click(screen.getByRole('button', { name: 'Save Pi runtime settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it('puts units beside the value, never "(ms)" in a label, and uses no native number spinners (sweep S5, S12)', async () => {
  runtimeResponses([{ supported: true, overrides: { retry: { baseDelayMs: 2500 } } }]);
  render(<PiRuntimeSettings />);
  const region = await screen.findByRole('region', { name: 'Pi runtime settings' });
  expect(region.textContent).not.toMatch(/\(ms\)/);
  expect(region.querySelector('input[type="number"], select')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Retry base delay' })).toHaveValue('2 500');
});

it('can retry an initial read and preserves an unfinished model ID across navigation', async () => {
  runtimeResponses([new Error('Service unavailable')], { supported: true, overrides: {} });
  const view = render(<PiRuntimeSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi runtime settings' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Provider and model' }), { target: { value: '@cf/~google/gemma' } });
  view.unmount();
  render(<PiRuntimeSettings />);
  expect(await screen.findByDisplayValue('@cf/~google/gemma')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add model' }));
  expect(screen.getByRole('group', { name: '@cf/~google/gemma' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});

it('disables save for an out-of-range value and explains the limits', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ supported: true, overrides: {} });
  fireEvent.change(await (async () => { render(<PiRuntimeSettings />); return screen.findByRole('textbox', { name: 'Reserved tokens' }); })(), { target: { value: '1000001' } });
  expect(screen.getByRole('alert')).toHaveTextContent('1,000,000 tokens');
  expect(screen.getByRole('button', { name: 'Save Pi runtime settings' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});

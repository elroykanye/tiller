import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { PiModelProfiles } from './pi-model-profiles';
import { choose } from './settings-pick';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());
it('locks a model draft after a failed manual check until retry succeeds', async () => {
  const settings = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (++reads === 2) throw new Error('Unavailable');
    return { settings } as never;
  });
  render(<PiModelProfiles />);
  await screen.findByLabelText('Build thinking', { selector: 'input' });
  choose('Build thinking', 'Thinking: high');
  fireEvent.click(screen.getByRole('button', { name: 'Check current Pi settings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Current model profiles could not be checked');
  expect(screen.getByRole('alert')).not.toHaveTextContent('save was accepted');
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry model profiles' }));
  await waitFor(() => expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeEnabled());
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toHaveValue('Thinking: high');
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('keeps an in-flight model profile save visible after reopening', async () => {
  let finish!: () => void;
  let settings = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (path === 'settings/pi/patch') return new Promise((resolve) => { finish = () => { settings = { ...settings, profiles: { ...settings.profiles, build: { thinking: 'high' } } }; resolve({ settings }); }; }) as never;
    return { settings: structuredClone(settings) } as never;
  });
  const first = render(<PiModelProfiles />);
  await screen.findByLabelText('Build thinking', { selector: 'input' });
  choose('Build thinking', 'Thinking: high');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  first.unmount(); render(<PiModelProfiles />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving model profiles');
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
  finish();
  expect(await screen.findByText('Model profiles saved.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toHaveValue('Thinking: high'));
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'settings/pi/patch')).toHaveLength(1);
});

it('locks reopened profiles until the saved settings have been refreshed', async () => {
  let finish!: () => void;
  let refresh!: (value: unknown) => void;
  let saved = false;
  const initial = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  const updated = { profiles: { ...initial.profiles, build: { thinking: 'high' } } };
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (path === 'settings/pi/patch') return new Promise((resolve) => { finish = () => { saved = true; resolve({ settings: updated }); }; }) as never;
    if (saved) return new Promise((resolve) => { refresh = resolve; }) as never;
    return { settings: structuredClone(initial) } as never;
  });
  const first = render(<PiModelProfiles />);
  await screen.findByLabelText('Build thinking', { selector: 'input' });
  choose('Build thinking', 'Thinking: high');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<PiModelProfiles />);
  await screen.findByRole('button', { name: 'Saving…' });
  await act(async () => { finish(); });
  await waitFor(() => expect(refresh).toBeDefined());
  expect(screen.getByText('Refreshing model profiles…')).toBeInTheDocument();
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeDisabled();
  await act(async () => { refresh({ settings: updated }); });
  await waitFor(() => expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toHaveValue('Thinking: high'));
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeEnabled();
});

it('keeps profiles locked and offers a retry if the post-save refresh fails', async () => {
  let finish!: () => void;
  let saved = false;
  let failRefresh = true;
  const initial = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  const updated = { profiles: { ...initial.profiles, build: { thinking: 'high' } } };
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (path === 'settings/pi/patch') return new Promise((resolve) => { finish = () => { saved = true; resolve({ settings: updated }); }; }) as never;
    if (saved && failRefresh) throw new Error('Settings unavailable');
    return { settings: structuredClone(saved ? updated : initial) } as never;
  });
  const first = render(<PiModelProfiles />);
  await screen.findByLabelText('Build thinking', { selector: 'input' });
  choose('Build thinking', 'Thinking: high');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<PiModelProfiles />);
  await screen.findByRole('button', { name: 'Saving…' });
  await act(async () => { finish(); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Retry before changing them');
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeDisabled();
  failRefresh = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry model profiles' }));
  await waitFor(() => expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toHaveValue('Thinking: high'));
  expect(screen.getByLabelText('Build thinking', { selector: 'input' })).toBeEnabled();
});

it('retries when loading model profiles fails', async () => {
  let fail = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (fail) throw new Error('Service unavailable');
    return { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
  });
  render(<PiModelProfiles />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry model profiles' }));
  expect(await screen.findByRole('region', { name: 'Model profiles' })).toBeInTheDocument();
});

it('saves a build model without discarding other Pi settings', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'settings/pi/models') return { gpt: ['gpt-5'], claude: ['sonnet'] } as never;
    if (!body) return { settings: { extensions: true, profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
    return { settings: { extensions: true, profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit', gpt_model: 'gpt-5' }, review: { thinking: 'inherit' } } } } as never;
  });
  render(<PiModelProfiles />);
  await screen.findByRole('region', { name: 'Model profiles' });
  choose('Build ChatGPT model', 'gpt-5');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi/patch', expect.objectContaining({ changes: { profiles: { build: { gpt_model: 'gpt-5' } } } })));
});

it('reads like the prototype Models page: a row per kind of work the engine keeps, then the fallback, which each team sets; the page heading is Settings\' own', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: ['gpt-5'], claude: ['sonnet'] } as never;
    return { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
  });
  render(<PiModelProfiles />);
  const section = await screen.findByRole('region', { name: 'Model profiles' });
  expect(section).not.toHaveTextContent('global');
  const rows = within(section).getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter(Boolean);
  expect(rows).toEqual(['Chat', 'Build', 'Review', 'Fallback']);
  expect(within(section).getByRole('group', { name: 'Fallback' })).toHaveTextContent('Fallback when a subscription limit is hit');
  expect(section).toHaveTextContent('Only ChatGPT and Claude can be a default; pick any other model in the chat or lane itself.');
  expect(within(section).getByRole('group', { name: 'Fallback' })).toHaveTextContent('Automatic switching to a smaller model is not available yet');
});

it('preserves a model draft, shows a conflicting current value, and requires an explicit decision', async () => {
  let settings = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (path === 'settings/pi/patch') {
      const patch = body as { changes: { profiles: { build: { thinking: string } } } };
      settings = { ...settings, profiles: { ...settings.profiles, build: patch.changes.profiles.build } };
      return { settings } as never;
    }
    return { settings: structuredClone(settings) } as never;
  });
  const view = render(<PiModelProfiles />);
  await screen.findByRole('region', { name: 'Model profiles' });
  choose('Build thinking', 'Thinking: high');
  view.unmount();
  settings.profiles.build.thinking = 'low';
  render(<PiModelProfiles />);
  expect(await screen.findByRole('alert')).toHaveTextContent('current: "low"');
  expect(screen.getByRole('button', { name: 'Save model profiles' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(settings.profiles.build.thinking).toBe('high'));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it('saves an explicitly chosen original model value after a conflict', async () => {
  let settings = { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/pi/models') return { gpt: [], claude: [] } as never;
    if (path === 'settings/pi/patch') {
      expect(body).toMatchObject({ base: { profiles: { build: { thinking: 'low' } } }, changes: { profiles: { build: { thinking: 'inherit' } } } });
      settings.profiles.build.thinking = 'inherit'; return { settings } as never;
    }
    return { settings: structuredClone(settings) } as never;
  });
  const view = render(<PiModelProfiles />);
  await screen.findByRole('region', { name: 'Model profiles' });
  choose('Build thinking', 'Thinking: high');
  view.unmount();
  settings.profiles.build.thinking = 'low';
  render(<PiModelProfiles />);
  await screen.findByRole('alert');
  choose('Build thinking', 'Thinking: Pi default');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it("names the providers ChatGPT and Claude and shows each model under Pi's display name (sweep S10)", async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: ['gpt-5.6-luna'], claude: ['fable'], available: [{ provider: 'openai-codex', id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' }] } as never;
    return { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
  });
  render(<PiModelProfiles />);
  await screen.findByRole('region', { name: 'Model profiles' });
  expect(screen.getByLabelText('Chat ChatGPT model', { selector: 'input' })).toHaveValue('ChatGPT: Pi default');
  fireEvent.click(screen.getByLabelText('Chat ChatGPT model', { selector: 'input' }));
  expect(screen.getByRole('option', { name: 'GPT-5.6 Luna' })).toBeInTheDocument();
  expect(screen.queryByText(/^GPT: /)).toBeNull();
});

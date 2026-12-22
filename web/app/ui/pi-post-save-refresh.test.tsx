import { act, fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { PiLaunchSettings } from './pi-launch-settings';
import { PiRuntimeSettings } from './pi-runtime-settings';
import { HarnessSettings } from './harness-settings';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { request } from '../../lib/runner';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
afterEach(() => resetTrackedSettingsSavesForTests());

it.each([
  { label: 'Pi launch settings', read: 'settings/pi', patch: 'settings/pi/patch', element: <PiLaunchSettings />, role: 'switch', field: 'Skills', before: { settings: { skills: true }, version: '1' }, after: { settings: { skills: false }, version: '1' }, edit: (field: HTMLElement) => fireEvent.click(field) },
  { label: 'Pi runtime settings', read: 'settings/pi/runtime', patch: 'settings/pi/runtime/patch', element: <PiRuntimeSettings />, role: 'textbox', field: 'Maximum retries', before: { supported: true, overrides: { retry: { maxRetries: 4 } } }, after: { supported: true, overrides: { retry: { maxRetries: 6 } } }, edit: (field: HTMLElement) => fireEvent.change(field, { target: { value: '6' } }) },
  { label: 'harness settings', read: 'settings/harness', patch: 'settings/harness/patch', element: <HarnessSettings />, role: 'textbox', field: 'System instructions', before: { settings: { system_prompt: 'Original' }, defaults: { system_prompt: 'Original' } }, after: { settings: { system_prompt: 'Updated' }, defaults: { system_prompt: 'Original' } }, edit: (field: HTMLElement) => fireEvent.change(field, { target: { value: 'Updated' } }) },
])('locks $label after a failed post-save refresh until retry', async ({ label, read, patch, element, role, field, before, after, edit }) => {
  let finish!: () => void;
  let saved = false, failRefresh = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === patch) return new Promise((resolve) => { finish = () => { saved = true; resolve(after); }; }) as never;
    if (path === read && saved && failRefresh) throw new Error('Settings unavailable');
    return structuredClone(saved ? after : before) as never;
  });
  const first = render(element);
  edit(await screen.findByRole(role, { name: field }));
  fireEvent.click(screen.getByRole('button', { name: `Save ${label}` }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(element);
  expect(await screen.findByRole(role, { name: field })).toBeDisabled();
  await act(async () => { finish(); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Retry before changing them');
  expect(screen.getByRole(role, { name: field })).toBeDisabled();
  failRefresh = false;
  fireEvent.click(screen.getByRole('button', { name: `Retry ${label}` }));
  await waitFor(() => expect(screen.getByRole(role, { name: field })).toBeEnabled());
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === patch)).toHaveLength(1);
});

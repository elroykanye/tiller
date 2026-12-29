import { fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { HarnessSettings } from './harness-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());
it('locks an instruction draft after a failed manual check until retry succeeds', async () => {
  const settings = { system_prompt: 'Original', routing_provider: 'GPT' };
  const value = { settings, defaults: settings };
  vi.mocked(request).mockReset().mockResolvedValueOnce(value).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(value);
  render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'Draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check current Pi settings' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Current harness settings could not be checked');
  expect(screen.getByRole('alert')).not.toHaveTextContent('save was accepted');
  expect(screen.getByRole('textbox', { name: 'System instructions' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry harness settings' }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'System instructions' })).toBeEnabled());
  expect(screen.getByRole('textbox', { name: 'System instructions' })).toHaveValue('Draft');
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('keeps an in-flight harness save visible after reopening', async () => {
  let finish!: () => void, current = { system_prompt: 'Original', routing_provider: 'GPT' };
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'settings/harness/patch') return new Promise((resolve) => { finish = () => { current = { ...current, system_prompt: 'New instructions' }; resolve({ settings: current }); }; }) as never;
    return { settings: { ...current }, defaults: { ...current } } as never;
  });
  const first = render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'New instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save harness settings' }));
  first.unmount(); render(<HarnessSettings />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving harness settings');
  expect(await screen.findByRole('button', { name: 'Save harness settings' })).toBeDisabled();
  finish();
  expect(await screen.findByText('Harness settings saved.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'System instructions' })).toHaveValue('New instructions'));
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'settings/harness/patch')).toHaveLength(1);
});
it('retries a failed initial read and restores an existing instruction draft', async () => {
  const values = { system_prompt: 'Original', routing_provider: 'GPT' };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: values, defaults: values })
    .mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce({ settings: values, defaults: values });
  const first = render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'Unfinished draft' } });
  first.unmount();
  render(<HarnessSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load harness settings: Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Retry harness settings' }));
  expect(await screen.findByRole('textbox', { name: 'System instructions' })).toHaveValue('Unfinished draft');
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});
it('saves edited instructions without dropping other harness settings', async () => {
  const values = { routing_mode: 'conversation', routing_provider: 'GPT', system_prompt: 'Original', cross_chat: true };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: values, defaults: values }).mockResolvedValueOnce({ settings: { ...values, system_prompt: 'New instructions' } });
  render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'New instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save harness settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/harness/patch', { base: values, changes: { system_prompt: 'New instructions' } }));
});

it('keeps an instruction draft when reopened and preserves another changed field', async () => {
  let values = { routing_mode: 'conversation', routing_provider: 'GPT', system_prompt: 'Original', manager_prompt: 'Manager' };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/harness/patch') { values = { ...values, ...(body as { changes: object }).changes }; return { settings: values } as never; }
    return { settings: structuredClone(values), defaults: structuredClone(values) } as never;
  });
  const view = render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'My draft' } });
  view.unmount();
  values.manager_prompt = 'Changed elsewhere';
  render(<HarnessSettings />);
  expect(await screen.findByRole('textbox', { name: 'System instructions' })).toHaveValue('My draft');
  expect(screen.getByRole('textbox', { name: 'Manager instructions' })).toHaveValue('Changed elsewhere');
  fireEvent.click(screen.getByRole('button', { name: 'Save harness settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
  expect(values).toMatchObject({ system_prompt: 'My draft', manager_prompt: 'Changed elsewhere' });
});

it('requires review before replacing instructions changed in another window', async () => {
  let values = { routing_mode: 'conversation', routing_provider: 'GPT', system_prompt: 'Original' };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'settings/harness/patch') {
      expect(body).toMatchObject({ base: { system_prompt: 'Other edit' }, changes: { system_prompt: 'My draft' } });
      values.system_prompt = 'My draft'; return { settings: values } as never;
    }
    return { settings: structuredClone(values), defaults: structuredClone(values) } as never;
  });
  const view = render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'My draft' } });
  view.unmount(); values.system_prompt = 'Other edit';
  render(<HarnessSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Other edit');
  expect(screen.getByRole('button', { name: 'Save harness settings' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save harness settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('saved');
});

it('lets numeric fields be cleared and explains byte limits before saving', async () => {
  const values = { routing_provider: 'GPT', system_prompt: 'Original', question_limit: 16, reply_timeout_seconds: 300 };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: values, defaults: values });
  render(<HarnessSettings />);
  const questions = await screen.findByRole('spinbutton', { name: 'Questions per turn' });
  fireEvent.change(questions, { target: { value: '' } });
  expect(questions).toHaveValue(null);
  expect(screen.getByRole('alert')).toHaveTextContent('1–32');
  fireEvent.change(questions, { target: { value: '16' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'System instructions' }), { target: { value: 'é'.repeat(6001) } });
  expect(screen.getByText('12,002 / 12,000 bytes · required')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('at most 12,000 bytes');
  expect(screen.getByRole('button', { name: 'Save harness settings' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved changes' }));
});

it('names the routing provider ChatGPT, not GPT (sweep S10)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: { routing_provider: 'GPT' }, defaults: {} });
  render(<HarnessSettings />);
  expect(await screen.findByLabelText('Routing provider', { selector: 'input' })).toHaveValue('ChatGPT');
  expect(screen.getByRole('group', { name: 'Routing provider' })).toHaveTextContent('ChatGPT or Claude only');
});

// Elroy, 15 Dec: Settings looked poor. Each set of instructions was cut to two lines in the narrow control column.
it('gives each set of instructions the full width under its name and a box that grows with the text', async () => {
  const values = { routing_mode: 'conversation', routing_provider: 'GPT', system_prompt: 'One.\nTwo.\nThree.\nFour.' };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: values, defaults: values });
  render(<HarnessSettings />);
  const box = await screen.findByRole('textbox', { name: 'System instructions' });
  expect(screen.getByRole('group', { name: 'System instructions' })).toHaveClass('c-sfield-wide');
  expect(box).toHaveAttribute('data-autosize', 'true');
});

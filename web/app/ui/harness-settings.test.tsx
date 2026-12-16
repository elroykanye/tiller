import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { HarnessSettings } from './harness-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('saves edited instructions without dropping other harness settings', async () => {
  const values = { routing_mode: 'conversation', routing_provider: 'GPT', system_prompt: 'Original', cross_chat: true };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ settings: values, defaults: values }).mockResolvedValueOnce({});
  render(<HarnessSettings />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'System instructions' }), { target: { value: 'New instructions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save harness settings' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/harness', { ...values, system_prompt: 'New instructions' }));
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

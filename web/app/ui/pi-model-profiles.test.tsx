import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiModelProfiles } from './pi-model-profiles';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

it('saves a build model without discarding other Pi settings', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'settings/pi/models') return { gpt: ['gpt-5'], claude: ['sonnet'] } as never;
    if (!body) return { settings: { extensions: true, profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
    return {} as never;
  });
  render(<PiModelProfiles />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Build GPT model' }), { target: { value: 'gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi', expect.objectContaining({ extensions: true, profiles: expect.objectContaining({ build: expect.objectContaining({ gpt_model: 'gpt-5' }) }) })));
});

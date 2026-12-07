import { fireEvent, render, screen, waitFor, within } from './test-render';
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

it('reads like the prototype Models page: one global heading, a row per kind of work the engine keeps, then the fallback, which each team sets', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'settings/pi/models') return { gpt: ['gpt-5'], claude: ['sonnet'] } as never;
    return { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } } as never;
  });
  render(<PiModelProfiles />);
  const section = await screen.findByRole('region', { name: 'Model profiles' });
  expect(section).toHaveTextContent('Model for each kind of work');
  expect(section).toHaveTextContent('global');
  const rows = within(section).getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter(Boolean);
  expect(rows).toEqual(['Chat', 'Build', 'Review', 'Fallback']);
  expect(within(section).getByRole('group', { name: 'Fallback' })).toHaveTextContent('Fallback when a subscription limit is hit');
  expect(within(section).getByRole('group', { name: 'Fallback' })).toHaveTextContent('Each team sets this in Team settings');
});

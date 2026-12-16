import { fireEvent, render, screen, waitFor, within } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiModelProfiles } from './pi-model-profiles';
import { choose } from './settings-pick';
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
  await screen.findByRole('region', { name: 'Model profiles' });
  choose('Build ChatGPT model', 'gpt-5');
  fireEvent.click(screen.getByRole('button', { name: 'Save model profiles' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('settings/pi', expect.objectContaining({ extensions: true, profiles: expect.objectContaining({ build: expect.objectContaining({ gpt_model: 'gpt-5' }) }) })));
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
  expect(within(section).getByRole('group', { name: 'Fallback' })).toHaveTextContent('Each team sets this in Team settings');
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

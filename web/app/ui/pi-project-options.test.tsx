import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiProjectOptions } from './pi-project-options';
import { choose } from './settings-pick';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('inspects and saves a project override with the observed version', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: 1000, version: 'v1' }).mockResolvedValueOnce({ value: 2000, version: 'v2' });
  render(<PiProjectOptions />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  choose('Project', 'Project');
  expect(await screen.findByDisplayValue('1 000')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', version: 'v1', value: 2000 }));
});

it('inspects a provider/model compaction override', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: null, version: 'v1' }).mockResolvedValueOnce({ value: 3000, version: 'v1' });
  render(<PiProjectOptions />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  choose('Project', 'Project');
  await screen.findByRole('textbox', { name: 'Value' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Model override' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', model: 'openai-codex/gpt-5' }));
  expect(await screen.findByDisplayValue('3 000')).toBeInTheDocument();
});

it('takes the project chosen in the Settings page header and offers no second project choice (sweep S7)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ value: 500, version: 'v1' });
  render(<PiProjectOptions project="p" />);
  expect(await screen.findByDisplayValue('500')).toBeInTheDocument();
  expect(screen.queryByLabelText('Project')).toBeNull();
  expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens' });
});

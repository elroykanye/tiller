import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiProjectOptions } from './pi-project-options';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('inspects and saves a project override with the observed version', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: 1000, version: 'v1' }).mockResolvedValueOnce({ value: 2000, version: 'v2' });
  render(<PiProjectOptions />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p' } });
  expect(await screen.findByDisplayValue('1000')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', version: 'v1', value: 2000 }));
});

it('inspects a provider/model compaction override', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: null, version: 'v1' }).mockResolvedValueOnce({ value: 3000, version: 'v1' });
  render(<PiProjectOptions />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p' } });
  await screen.findByRole('spinbutton', { name: 'Value' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Model override' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', model: 'openai-codex/gpt-5' }));
  expect(await screen.findByDisplayValue('3000')).toBeInTheDocument();
});

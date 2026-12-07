import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SchedulesSettings } from './schedules-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('pauses a session schedule using its real id', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [{ id: 'c', title: 'Chat', archived: false }] })
    .mockResolvedValueOnce({ jobs: [{ id: 'job', prompt: 'Check status', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false }] })
    .mockResolvedValueOnce({ jobs: [{ id: 'job', prompt: 'Check status', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: true }] });
  render(<SchedulesSettings />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Chat' }), { target: { value: 'c' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/schedules', { action: 'pause', id: 'job', paused: true }));
});

it('shows the engine timeline and its diagnostics', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [] })
    .mockResolvedValueOnce({ events: [{ at: 1800000000000, chat: 'c', title: 'Chat', job: 'j', prompt: 'Review' }], diagnostics: ['A registry could not be read.'], truncated: false });
  render(<SchedulesSettings />);
  await waitFor(() => expect(request).toHaveBeenCalledWith('state'));
  fireEvent.click(screen.getByRole('button', { name: 'Show next 24 hours' }));
  expect(await screen.findByText(/Chat · Review/)).toBeInTheDocument();
  expect(screen.getByText('A registry could not be read.')).toBeInTheDocument();
});

import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { chooseListed } from './settings-pick';
import { expect, it, vi } from 'vitest';
import { SchedulesSettings } from './schedules-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('hides another chat’s schedule and delete confirmation while the selected chat loads', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.includes('/next-schedule-chat/')
    ? new Promise((resolve) => { finish = resolve; }) as never
    : { jobs: [{ id: 'old', prompt: 'old schedule', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false }] } as never);
  const view = render(<SchedulesSettings chat="old-schedule-chat" />);
  await screen.findByText('old schedule');
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(screen.getByRole('dialog', { name: 'Delete schedule' })).toBeInTheDocument();
  view.rerender(<SchedulesSettings chat="next-schedule-chat" />);
  expect(screen.queryByRole('dialog', { name: 'Delete schedule' })).not.toBeInTheDocument();
  expect(screen.queryByText('old schedule')).not.toBeInTheDocument();
  expect(screen.getByText('Reading schedules…')).toBeInTheDocument();
  finish({ jobs: [] });
  expect(await screen.findByText('No schedules for this chat.')).toBeInTheDocument();
});
it('recovers the chat picker after its initial read fails', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ chats: [{ id: 'retry-schedules', title: 'Recovered chat' }] })
    .mockResolvedValueOnce({ jobs: [] });
  render(<SchedulesSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load chats: Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats' }));
  await chooseListed('Chat', 'Recovered chat');
  expect(await screen.findByText('No schedules for this chat.')).toBeInTheDocument();
});
it('pauses a session schedule using its real id', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [{ id: 'c', title: 'Chat', archived: false }] })
    .mockResolvedValueOnce({ jobs: [{ id: 'job', prompt: 'Check status', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false }] })
    .mockResolvedValue({ jobs: [{ id: 'job', prompt: 'Check status', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: true }] });
  render(<SchedulesSettings />);
  await chooseListed('Chat', 'Chat');
  fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/schedules', { action: 'pause', id: 'job', paused: true }));
});

it('keeps schedule drafts per chat and ignores delayed results from a different chat', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'pause') return new Promise((resolve) => { finish = resolve; }) as never;
    return { jobs: [{ id: path.includes('/s1/') ? 'j1' : 'j2', prompt: path.includes('/s1/') ? 'first schedule' : 'second schedule', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false }] } as never;
  });
  const { rerender } = render(<SchedulesSettings chat="s1" />);
  await screen.findByText('first schedule');
  fireEvent.change(screen.getByLabelText('Prompt', { selector: 'textarea' }), { target: { value: 'draft for first chat' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  rerender(<SchedulesSettings chat="s2" />);
  await screen.findByText('second schedule');
  finish({ jobs: [{ id: 'old', prompt: 'wrong schedule', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: true }] });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled());
  expect(screen.queryByText('wrong schedule')).toBeNull();
  expect(screen.getByLabelText('Prompt', { selector: 'textarea' })).toHaveValue('');
  expect(screen.queryByText('Schedule paused.')).toBeNull();
  rerender(<SchedulesSettings chat="s1" />);
  await screen.findByText('first schedule');
  expect(screen.getByRole('status')).toHaveTextContent('Schedule paused.');
  expect(screen.getByLabelText('Prompt', { selector: 'textarea' })).toHaveValue('draft for first chat');
});

it('keeps a pending create visible and blocks duplicates after reopening', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'create') return new Promise((resolve) => { finish = resolve; }) as never;
    return { jobs: [] } as never;
  });
  const first = render(<SchedulesSettings chat="reopened-create" />);
  await screen.findByText('No schedules for this chat.');
  fireEvent.change(screen.getByLabelText('Prompt', { selector: 'textarea' }), { target: { value: 'First schedule' } });
  fireEvent.change(screen.getByLabelText('Cron or interval', { selector: 'input' }), { target: { value: '@every 3600s' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  first.unmount();
  render(<SchedulesSettings chat="reopened-create" />);
  expect(screen.getByRole('status')).toHaveTextContent('Creating schedule');
  expect(screen.getByRole('button', { name: 'Create schedule' })).toBeDisabled();
  expect(screen.getByLabelText('Prompt', { selector: 'textarea' })).toHaveValue('First schedule');
  await act(async () => { finish({ jobs: [] }); });
  expect(screen.getByRole('status')).toHaveTextContent('Schedule created.');
  expect(screen.getByLabelText('Prompt', { selector: 'textarea' })).toHaveValue('');
  expect(screen.getByLabelText('Cron or interval', { selector: 'input' })).toHaveValue('');
});

it('shows a failed create after reopening and keeps the draft', async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'create') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { jobs: [] } as never;
  });
  const first = render(<SchedulesSettings chat="reopened-failure" />);
  await screen.findByText('No schedules for this chat.');
  fireEvent.change(screen.getByLabelText('Prompt', { selector: 'textarea' }), { target: { value: 'Check things' } });
  fireEvent.change(screen.getByLabelText('Cron or interval', { selector: 'input' }), { target: { value: '@every 3600s' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  first.unmount();
  fail(new Error('Connection lost'));
  render(<SchedulesSettings chat="reopened-failure" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
  expect(screen.getByRole('alert')).toHaveTextContent('Check schedules before retrying.');
  expect(screen.getByLabelText('Prompt', { selector: 'textarea' })).toHaveValue('Check things');
});

it('dismisses a delete confirmation when changing chats', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ jobs: [{ id: 'j', prompt: 'schedule', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false }] });
  const { rerender } = render(<SchedulesSettings chat="first" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  expect(screen.getByRole('dialog', { name: 'Delete schedule' })).toBeInTheDocument();
  rerender(<SchedulesSettings chat="second" />);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete schedule' })).toBeNull());
});

it('shows the actual byte limit for non-ASCII prompts before creating a schedule', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ jobs: [] });
  render(<SchedulesSettings chat="bytes-test" />);
  await screen.findByText('No schedules for this chat.');
  fireEvent.change(screen.getByLabelText('Prompt', { selector: 'textarea' }), { target: { value: 'é'.repeat(4001) } });
  fireEvent.change(screen.getByLabelText('Cron or interval', { selector: 'input' }), { target: { value: '@every 3600s' } });
  expect(screen.getByRole('alert')).toHaveTextContent('over 8,000 bytes');
  expect(screen.getByRole('button', { name: 'Create schedule' })).toBeDisabled();
});

it('shows the engine timeline and its diagnostics', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [] })
    .mockResolvedValueOnce({ events: [{ at: 1800000000000, chat: 'c', title: 'Chat', job: 'j', prompt: 'Review' }], diagnostics: ['A registry could not be read.'], truncated: false });
  render(<SchedulesSettings />);
  await waitFor(() => expect(request).toHaveBeenCalledWith('state', undefined, undefined, expect.any(AbortSignal)));
  fireEvent.click(screen.getByRole('button', { name: 'Show next 24 hours' }));
  expect(await screen.findByText(/Chat · Review/)).toBeInTheDocument();
  expect(screen.getByText('A registry could not be read.')).toBeInTheDocument();
});

it('marks the upcoming timeline out of date after a schedule action and refreshes it', async () => {
  let paused = false;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'schedules/timeline') return { events: paused ? [] : [{ at: 1800000000000, chat: 'timeline-chat', title: 'Chat', job: 'timeline-job', prompt: 'Review' }], diagnostics: [], truncated: false } as never;
    if ((body as { action?: string } | undefined)?.action === 'pause') paused = true;
    return { jobs: [{ id: 'timeline-job', prompt: 'Review', cron: '@every 60s', timezone: 'UTC', recurring: true, paused }] } as never;
  });
  render(<SchedulesSettings chat="timeline-chat" />);
  await screen.findByRole('button', { name: 'Pause' });
  fireEvent.click(screen.getByRole('button', { name: 'Show next 24 hours' }));
  const timeline = await screen.findByRole('region', { name: 'Upcoming schedules' });
  expect(within(timeline).getByText(/Chat · Review/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(await within(timeline).findByText(/timeline may be out of date/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh next 24 hours' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Refresh next 24 hours' }));
  expect(await within(timeline).findByText('No scheduled deliveries.')).toBeInTheDocument();
  expect(within(timeline).queryByText(/timeline may be out of date/)).toBeNull();
});

it('marks the old timeline out of date when a refresh stalls and recovers on retry', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'schedules/timeline') {
      reads++;
      if (reads === 2) return new Promise(() => {}) as never;
      return { events: reads === 1 ? [{ at: 1800000000000, chat: 'c', title: 'Chat', job: 'j', prompt: 'Review' }] : [], diagnostics: [], truncated: false } as never;
    }
    return { jobs: [] } as never;
  });
  render(<SchedulesSettings chat="timeline-timeout" />);
  await screen.findByText('No schedules for this chat.');
  fireEvent.click(screen.getByRole('button', { name: 'Show next 24 hours' }));
  const timeline = await screen.findByRole('region', { name: 'Upcoming schedules' });
  expect(within(timeline).getByText(/Chat · Review/)).toBeInTheDocument();
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh next 24 hours' }));
    expect(screen.getByRole('status')).toHaveTextContent('Checking upcoming schedules');
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(within(timeline).getByText(/timeline may be out of date/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh next 24 hours' }));
    await act(async () => {});
    expect(within(timeline).getByText('No scheduled deliveries.')).toBeInTheDocument();
    expect(within(timeline).queryByText(/timeline may be out of date/)).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('allows a stalled schedule list to be refreshed without showing another chat’s data', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : { jobs: [] } as never);
  vi.useFakeTimers();
  try {
    render(<SchedulesSettings chat="list-timeout" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh schedules' }));
    await act(async () => {});
    expect(screen.getByText('No schedules for this chat.')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('offers common schedules without requiring cron syntax', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ jobs: [] });
  render(<SchedulesSettings chat="quick-schedule" />);
  await screen.findByText('No schedules for this chat.');
  fireEvent.click(screen.getByRole('button', { name: 'Every hour' }));
  expect(screen.getByLabelText('Cron or interval', { selector: 'input' })).toHaveValue('@every 3600s');
  fireEvent.change(screen.getByLabelText('Daily time'), { target: { value: '08:15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Use daily time' }));
  expect(screen.getByLabelText('Cron or interval', { selector: 'input' })).toHaveValue('15 8 * * *');
  fireEvent.change(screen.getByLabelText('Daily time'), { target: { value: '25:00' } });
  expect(screen.getByRole('button', { name: 'Use daily time' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Prompt', { selector: 'textarea' }), { target: { value: 'Check progress' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create schedule' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Schedule created.');
  expect(request).toHaveBeenCalledWith('chats/quick-schedule/schedules', expect.objectContaining({ action: 'create', cron: '15 8 * * *' }));
});

it('distinguishes expired and completed schedules from active ones', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ jobs: [
    { id: 'expired', prompt: 'Past expiry', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false, expires_at_ms: Date.now() - 1000 },
    { id: 'complete', prompt: 'Already delivered', cron: '@every 60s', timezone: 'UTC', recurring: false, paused: false, last_delivered_at_ms: 1 },
    { id: 'active', prompt: 'Still running', cron: '@every 60s', timezone: 'UTC', recurring: true, paused: false, expires_at_ms: Date.now() + 100000 },
  ] });
  render(<SchedulesSettings chat="schedule-statuses" />);
  expect(await screen.findByRole('region', { name: 'Past expiry' })).toHaveTextContent('Expired');
  expect(screen.getByRole('region', { name: 'Already delivered' })).toHaveTextContent('Completed');
  expect(screen.getByRole('region', { name: 'Still running' })).toHaveTextContent('Active');
  expect(within(screen.getByRole('region', { name: 'Past expiry' })).queryByRole('button', { name: /Pause|Resume/ })).toBeNull();
  expect(within(screen.getByRole('region', { name: 'Already delivered' })).queryByRole('button', { name: /Pause|Resume/ })).toBeNull();
});

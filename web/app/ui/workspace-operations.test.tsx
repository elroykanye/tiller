import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceOperations, resetWorkspaceOperationForTests } from './workspace-operations';
afterEach(() => resetWorkspaceOperationForTests());
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
const operationalBoard = (halted = false) => ({ policy: { halted, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: halted ? 'Stopped' : null, last_stop: null });

it('offers retry when the initial workspace status read stalls', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : operationalBoard() as never);
  vi.useFakeTimers();
  try {
    render(<WorkspaceOperations />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading workspace operations' }));
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Stop all' })).toBeEnabled();
  } finally { vi.useRealTimers(); }
});

it('reports an accepted operation when the status refresh stalls and allows recovery', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if (body) return {} as never;
    reads++;
    return reads === 2 ? new Promise(() => {}) as never : operationalBoard(reads > 2) as never;
  });
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop all' }));
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm stop all' }));
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller accepted the action');
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Resume dispatch' })).toBeEnabled();
    expect(vi.mocked(request).mock.calls.filter(([, body]) => !!body)).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it('can retry when workspace operations fail to load', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce(operationalBoard());
  render(<WorkspaceOperations />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading workspace operations' }));
  expect(await screen.findByRole('button', { name: 'Stop all' })).toBeEnabled();
});

it('shows progress while retrying a failed workspace status read', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Service unavailable'))
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }) as never);
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry loading workspace operations' }));
  expect(screen.getByRole('status')).toHaveTextContent('Checking workspace operations');
  expect(screen.getByRole('button', { name: 'Retry loading workspace operations' })).toBeDisabled();
  await act(async () => { finish(operationalBoard()); });
  expect(await screen.findByRole('button', { name: 'Stop all' })).toBeEnabled();
});

it('distinguishes a successful action from a failed refresh and blocks stale actions', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce(operationalBoard())
    .mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Refresh unavailable'))
    .mockRejectedValueOnce(new Error('Still unavailable')).mockResolvedValueOnce(operationalBoard(true));
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop all' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm stop all' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Tiller accepted the action');
  expect(screen.getByRole('button', { name: 'Stop all' })).toBeEnabled();
  expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  expect(await screen.findByText('Still unavailable')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Stop all' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  expect(await screen.findByRole('button', { name: 'Resume dispatch' })).toBeEnabled();
});

it('refreshes the actual state when an operation response is interrupted', async () => {
  let alerts = false;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if (body) { alerts = true; throw new Error('Connection interrupted'); }
    const board = operationalBoard(); board.policy.desktop_alerts = alerts;
    return board as never;
  });
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Desktop notifications' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted');
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeChecked());
  expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeEnabled();
});

it('blocks ordinary changes if an interrupted operation cannot be checked', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce(operationalBoard())
    .mockRejectedValueOnce(new Error('Connection interrupted')).mockRejectedValueOnce(new Error('State unavailable'))
    .mockResolvedValueOnce(operationalBoard());
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Desktop notifications' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted');
  expect(screen.getByRole('alert')).toHaveTextContent('State unavailable');
  expect(screen.getByText('Unknown until checked')).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Stop all' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeEnabled());
});

it('locks an existing view when a change elsewhere finishes but its refresh fails', async () => {
  let finish!: (value: unknown) => void;
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if (body) return new Promise((resolve) => { finish = resolve; }) as never;
    reads++;
    if (reads === 4) throw new Error('Status unavailable');
    return operationalBoard() as never;
  });
  const first = render(<WorkspaceOperations />);
  const second = render(<WorkspaceOperations />);
  await within(first.container).findByRole('switch', { name: 'Desktop notifications' });
  await within(second.container).findByRole('switch', { name: 'Desktop notifications' });
  fireEvent.click(within(first.container).getByRole('switch', { name: 'Desktop notifications' }));
  finish({});
  expect(await within(second.container).findByRole('alert')).toHaveTextContent('Status unavailable');
  expect(within(second.container).getByText('Unknown until checked')).toBeInTheDocument();
  expect(within(second.container).getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled();
  expect(within(second.container).getByRole('button', { name: 'Stop all' })).toBeEnabled();
  fireEvent.click(within(second.container).getByRole('button', { name: 'Check current settings' }));
  await waitFor(() => expect(within(second.container).getByRole('switch', { name: 'Desktop notifications' })).toBeEnabled());
});
it('confirms stop all before sending the operation', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ policy: { halted: false, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: null, last_stop: null }).mockResolvedValueOnce({}).mockResolvedValueOnce({ policy: { halted: true, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: 'Stopped', last_stop: null });
  render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop all' }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm stop all' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('operations', { action: 'stop_all' }));
});

it('keeps unsaved quiet hours and pause fields across unrelated actions and navigation', async () => {
  let alerts = false;
  let quiet: [string, string] | null = null;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    const action = body as { action?: string; enabled?: boolean; hours?: [string, string] } | undefined;
    if (action?.action === 'desktop_alerts') alerts = !!action.enabled;
    if (action?.action === 'quiet') quiet = action.hours ?? null;
    return { policy: { halted: false, desktop_alerts: alerts, quiet, until: null, from: null, reason: '' }, held: null, last_stop: null } as never;
  });
  const { unmount } = render(<WorkspaceOperations />);
  await screen.findByRole('switch', { name: 'Desktop notifications' });
  fireEvent.change(screen.getByLabelText('Start', { selector: 'input' }), { target: { value: '08:00' } });
  fireEvent.change(screen.getByLabelText('End', { selector: 'input' }), { target: { value: '09:00' } });
  fireEvent.change(screen.getByLabelText('Reason', { selector: 'input' }), { target: { value: 'Taking a break' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Desktop notifications' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Desktop notifications' })).toBeChecked());
  expect(screen.getByLabelText('Start', { selector: 'input' })).toHaveValue('08:00');
  unmount();
  render(<WorkspaceOperations />);
  await screen.findByRole('switch', { name: 'Desktop notifications' });
  expect(screen.getByLabelText('Reason', { selector: 'input' })).toHaveValue('Taking a break');
  expect(screen.getByText('Quiet hours have unsaved changes.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save quiet hours' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('operations', { action: 'quiet', hours: ['08:00', '09:00'], expected: { hours: null } }));
  await waitFor(() => expect(screen.queryByText('Quiet hours have unsaved changes.')).toBeNull());
});

it('keeps a quiet-hours draft when another window changes the saved hours', async () => {
  let quiet: [string, string] | null = null;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    const action = body as { action?: string; hours?: [string, string]; expected?: { hours: [string, string] | null } } | undefined;
    if (action?.action === 'quiet') {
      if (JSON.stringify(action.expected?.hours) !== JSON.stringify(quiet)) throw new Error('Quiet hours changed in another window.');
      quiet = action.hours ?? null;
    }
    return { policy: { halted: false, desktop_alerts: false, quiet, until: null, from: null, reason: '' }, held: null, last_stop: null } as never;
  });
  render(<WorkspaceOperations />);
  await screen.findByRole('switch', { name: 'Desktop notifications' });
  fireEvent.change(screen.getByLabelText('Start', { selector: 'input' }), { target: { value: '08:00' } });
  fireEvent.change(screen.getByLabelText('End', { selector: 'input' }), { target: { value: '09:00' } });
  quiet = ['22:00', '23:00'];
  fireEvent.click(screen.getByRole('button', { name: 'Save quiet hours' }));
  await screen.findByText('Quiet hours changed in another window.');
  fireEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  await screen.findByText(/Current hours: 22:00–23:00 UTC/);
  expect(screen.getByRole('button', { name: 'Save quiet hours' })).toBeDisabled();
  expect(screen.getByLabelText('Start', { selector: 'input' })).toHaveValue('08:00');
  fireEvent.click(screen.getByRole('button', { name: 'Use my times with current settings' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save quiet hours' }));
  await waitFor(() => expect(quiet).toEqual(['08:00', '09:00']));
});

it('shows and saves minute-precision quiet hours and rejects invalid times', async () => {
  const board = operationalBoard();
  board.policy.quiet = ['08:15', '09:45'] as never;
  vi.mocked(request).mockReset().mockResolvedValue(board);
  render(<WorkspaceOperations />);
  const start = await screen.findByLabelText('Start', { selector: 'input' });
  const end = screen.getByLabelText('End', { selector: 'input' });
  expect(start).toHaveValue('08:15');
  expect(end).toHaveValue('09:45');
  fireEvent.change(start, { target: { value: '25:00' } });
  expect(screen.getByRole('alert')).toHaveTextContent('24-hour HH:MM');
  expect(screen.getByRole('button', { name: 'Save quiet hours' })).toBeDisabled();
  fireEvent.change(start, { target: { value: '08:05' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save quiet hours' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('operations', { action: 'quiet', hours: ['08:05', '09:45'], expected: { hours: ['08:15', '09:45'] } }));
});

it('words operations plainly: a red Stop all, a pause instead of a "freeze window", and quiet hours in UTC', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ policy: { halted: false, desktop_alerts: false, quiet: null, until: null, from: null, reason: '' }, held: null, last_stop: null });
  render(<WorkspaceOperations />);
  const stop = await screen.findByRole('button', { name: 'Stop all' });
  expect(stop).toHaveAttribute('data-tone', 'danger');
  const region = screen.getByRole('region', { name: 'Workspace operations' });
  expect(region).not.toHaveTextContent('Dispatch is available');
  expect(region).not.toHaveTextContent('Freeze window');
  expect(region.querySelector('input[type="time"], input[type="number"], input[type="checkbox"]:not([role="switch"])')).toBeNull();
  expect(screen.getByRole('switch', { name: 'Desktop notifications' })).not.toBeChecked();
  expect(screen.getByText(/new work cannot start and notifications are suppressed/i)).toBeInTheDocument();
});


it('explains the requirements for pausing work and setting quiet hours', async () => {
  vi.mocked(request).mockReset().mockResolvedValue(operationalBoard());
  render(<WorkspaceOperations />);
  await screen.findByRole('button', { name: 'Stop all' });
  expect(screen.getByText('Enter 1 to 10,080 minutes (up to 7 days).')).toBeInTheDocument();
  expect(screen.getByText('Required; shown to teams while work is paused.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Reason', { selector: 'input' }), { target: { value: '' } });
  expect(screen.getByRole('button', { name: 'Pause now' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Start', { selector: 'input' }), { target: { value: '08:00' } });
  fireEvent.change(screen.getByLabelText('End', { selector: 'input' }), { target: { value: '08:00' } });
  expect(screen.getByRole('alert')).toHaveTextContent('Start and end must be different');
  expect(screen.getByRole('button', { name: 'Save quiet hours' })).toBeDisabled();
});


it('shows an in-flight change after reopening and refreshes after it finishes', async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise((resolve) => { finish = resolve; });
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if (body) return pending as never;
    return operationalBoard(true) as never;
  });
  const page = render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume dispatch' }));
  expect(screen.getByRole('status')).toHaveTextContent('Applying workspace change');
  page.unmount();
  render(<WorkspaceOperations />);
  expect(screen.getByRole('status')).toHaveTextContent('Applying workspace change');
  expect(screen.queryByRole('button', { name: 'Resume dispatch' })).toBeNull();
  finish({});
  expect(await screen.findByRole('button', { name: 'Resume dispatch' })).toBeEnabled();
  expect(vi.mocked(request).mock.calls.filter(([, body]) => !!body)).toHaveLength(1);
});

it('reports a failed change after reopening without losing the original reason', async () => {
  let fail!: (reason: Error) => void;
  const pending = new Promise((_resolve, reject) => { fail = reject; });
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => body ? pending as never : operationalBoard(true) as never);
  const page = render(<WorkspaceOperations />);
  fireEvent.click(await screen.findByRole('button', { name: 'Resume dispatch' }));
  page.unmount();
  render(<WorkspaceOperations />);
  fail(new Error('Service refused resume'));
  expect(await screen.findByText('Service refused resume')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Resume dispatch' })).toBeEnabled();
});

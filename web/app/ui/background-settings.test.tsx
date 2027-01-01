import { act, fireEvent, render, screen, waitFor } from './test-render';
import { chooseListed } from './settings-pick';
import { expect, it, vi } from 'vitest';
import { BackgroundSettings } from './background-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('follows selected output through completion without a manual refresh', async () => {
  let text = 'first';
  let phase = 'running';
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'output') return { text, phase, truncated: false } as never;
    return { tasks: [{ task_id: 't', script: 'watch', phase, elapsed_ms: 20 }] } as never;
  });
  render(<BackgroundSettings chat="live-output" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show output' }));
  expect(await screen.findByText('first')).toBeInTheDocument();
  expect(screen.getByText('Output updates while the task runs.')).toBeInTheDocument();
  text = 'first and more';
  expect(await screen.findByText('first and more', {}, { timeout: 3_000 })).toBeInTheDocument();
  text = 'final result'; phase = 'exited';
  expect(await screen.findByText('final result', {}, { timeout: 3_000 })).toBeInTheDocument();
  expect(screen.getByText(/Output is a snapshot/)).toBeInTheDocument();
});
it('does not let an older automatic read replace a newly selected task', async () => {
  let reads = 0;
  let finishOld!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    const action = body as { action?: string; task_id?: string } | undefined;
    if (action?.action === 'output' && action.task_id === 'first') {
      reads += 1;
      if (reads > 1) return new Promise((resolve) => { finishOld = resolve; }) as never;
      return { text: 'first output', phase: 'running', truncated: false } as never;
    }
    if (action?.action === 'output') return { text: 'second output', phase: 'running', truncated: false } as never;
    return { tasks: [
      { task_id: 'first', script: 'first command', phase: 'running', elapsed_ms: 20 },
      { task_id: 'second', script: 'second command', phase: 'running', elapsed_ms: 20 },
    ] } as never;
  });
  render(<BackgroundSettings chat="live-output-switch" />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Show output' }))[0]);
  expect(await screen.findByText('first output')).toBeInTheDocument();
  await waitFor(() => expect(reads).toBe(2), { timeout: 3_000 });
  fireEvent.click(screen.getByRole('button', { name: 'Show output' }));
  expect(await screen.findByText('second output')).toBeInTheDocument();
  await act(async () => { finishOld({ text: 'stale first output', phase: 'running', truncated: false }); });
  expect(screen.queryByText('stale first output')).not.toBeInTheDocument();
  expect(screen.getByText('second output')).toBeInTheDocument();
});
it('keeps output visible and reports a failed automatic refresh until it recovers', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'output') {
      reads += 1;
      if (reads === 2) throw new Error('unavailable');
      return { text: reads > 2 ? 'recovered output' : 'earlier output', phase: 'running', truncated: false } as never;
    }
    return { tasks: [{ task_id: 't', script: 'watch', phase: 'running', elapsed_ms: 20 }] } as never;
  });
  render(<BackgroundSettings chat="live-output-retry" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Show output' }));
  expect(await screen.findByText('earlier output')).toBeInTheDocument();
  expect(await screen.findByText('Could not update output; retrying.', {}, { timeout: 3_000 })).toBeInTheDocument();
  expect(screen.getByText('earlier output')).toBeInTheDocument();
  expect(await screen.findByText('recovered output', {}, { timeout: 3_000 })).toBeInTheDocument();
  expect(screen.queryByText('Could not update output; retrying.')).not.toBeInTheDocument();
});
it('updates an active task when it finishes without a manual refresh', async () => {
  let phase = 'starting';
  vi.mocked(request).mockReset().mockImplementation(async () => ({ tasks: [{
    task_id: 'task', script: 'short command', phase, elapsed_ms: 100,
    status: phase === 'exited' ? { success: true, code: 0, stopped: false } : null,
  }] }) as never);
  render(<BackgroundSettings chat="automatic-background-update" />);
  await screen.findByText(/Waiting for first output/);
  phase = 'exited';
  await waitFor(() => expect(screen.getByText(/Exited.*Succeeded/)).toBeInTheDocument(), { timeout: 3_000 });
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
});
it('lets the user retry a stalled task list', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : { tasks: [] } as never);
  vi.useFakeTimers();
  try {
    render(<BackgroundSettings chat="stalled-task-list" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh tasks' }));
    await act(async () => {});
    expect(screen.getByText('No background tasks for this chat.')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('reports a stalled output check and allows another attempt', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'output') return stalled ? new Promise(() => {}) as never : { text: 'Recovered output', truncated: false, phase: 'running' } as never;
    return { tasks: [{ task_id: 't', script: 'watch', phase: 'running', elapsed_ms: 20 }] } as never;
  });
  render(<BackgroundSettings chat="stalled-output" />);
  const show = await screen.findByRole('button', { name: 'Show output' });
  vi.useFakeTimers();
  try {
    fireEvent.click(show);
    expect(screen.getByRole('status')).toHaveTextContent('Checking task output');
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh task output: Tiller did not respond in time');
    expect(show).toBeEnabled();
    stalled = false;
    fireEvent.click(show);
    await act(async () => {});
    expect(screen.getByText('Recovered output')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});
it('hides another chat’s task and stop confirmation while the selected chat loads', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.includes('/next-task-chat/')
    ? new Promise((resolve) => { finish = resolve; }) as never
    : { tasks: [{ task_id: 'old', script: 'old task', phase: 'running', elapsed_ms: 0 }] } as never);
  const view = render(<BackgroundSettings chat="old-task-chat" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
  expect(screen.getByRole('dialog', { name: 'Stop background task' })).toBeInTheDocument();
  view.rerender(<BackgroundSettings chat="next-task-chat" />);
  expect(screen.queryByRole('dialog', { name: 'Stop background task' })).not.toBeInTheDocument();
  expect(screen.queryByText(/old task/)).not.toBeInTheDocument();
  expect(screen.getByText('Reading tasks…')).toBeInTheDocument();
  finish({ tasks: [] });
  expect(await screen.findByText('No background tasks for this chat.')).toBeInTheDocument();
});
it('recovers the chat picker after its initial read fails', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ chats: [{ id: 'retry-background', title: 'Recovered chat' }] })
    .mockResolvedValueOnce({ tasks: [] });
  render(<BackgroundSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load chats: Connection lost');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats' }));
  await chooseListed('Chat', 'Recovered chat');
  expect(await screen.findByText('No background tasks for this chat.')).toBeInTheDocument();
});
it('shows output for the task belonging to the selected chat', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [{ id: 'c', title: 'Chat' }] })
    .mockResolvedValueOnce({ tasks: [{ task_id: 't', script: 'npm test', phase: 'exited', elapsed_ms: 20 }] })
    .mockResolvedValueOnce({ text: 'tests passed', truncated: false, phase: 'exited' });
  render(<BackgroundSettings />);
  await chooseListed('Chat', 'Chat');
  fireEvent.click(await screen.findByRole('button', { name: 'Show output' }));
  expect(await screen.findByText('tests passed')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Refresh output' })).toBeEnabled();
  expect(screen.getByText(/Output is a snapshot/)).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/background', { action: 'output', task_id: 't' }, undefined, expect.any(AbortSignal)));
});

it('keeps a start pending across reopening and prevents a duplicate command', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'start') return new Promise((resolve) => { finish = resolve; }) as never;
    return { tasks: [] } as never;
  });
  const first = render(<BackgroundSettings chat="pending-background" />);
  await screen.findByText('No background tasks for this chat.');
  fireEvent.change(screen.getByLabelText("Command in this chat's project"), { target: { value: 'npm test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start background task' }));
  first.unmount();
  render(<BackgroundSettings chat="pending-background" />);
  expect(screen.getByRole('status')).toHaveTextContent('Starting background task');
  expect(screen.getByRole('button', { name: 'Start background task' })).toBeDisabled();
  finish({ task_id: 'task' });
  expect(await screen.findByText('Background task started.')).toBeInTheDocument();
  expect(screen.getByLabelText("Command in this chat's project")).toHaveValue('');
});

it('retains a failed command and warns to check the task list after reopening', async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'start') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { tasks: [] } as never;
  });
  const first = render(<BackgroundSettings chat="failed-background" />);
  await screen.findByText('No background tasks for this chat.');
  fireEvent.change(screen.getByLabelText("Command in this chat's project"), { target: { value: 'npm test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start background task' }));
  first.unmount();
  fail(new Error('Connection lost'));
  render(<BackgroundSettings chat="failed-background" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
  expect(screen.getByRole('alert')).toHaveTextContent('Check the task list before retrying.');
  expect(screen.getByLabelText("Command in this chat's project")).toHaveValue('npm test');
});

it('explains the difference between waiting for output and a silent exit', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ tasks: [
    { task_id: 'starting', script: 'first', phase: 'starting', elapsed_ms: 100, warning: "Tiller cannot confirm the task's exit. It will keep checking." },
    { task_id: 'silent', script: 'second', phase: 'exited_silent', elapsed_ms: 200, status: { success: true, code: 0, stopped: false } },
  ] });
  render(<BackgroundSettings chat="task-phases" />);
  expect(await screen.findByText(/Waiting for first output/)).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent("Tiller cannot confirm the task's exit");
  expect(screen.getByText(/Exited without output/)).toHaveTextContent('Succeeded');
  expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1);
});

it('shows an unconfirmed task outcome without offering stop', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ tasks: [{
    task_id: 'unknown', script: 'command', phase: 'unknown', elapsed_ms: 100,
    warning: 'Tiller cannot confirm whether this task and its child processes stopped.',
  }] });
  render(<BackgroundSettings chat="unknown-task" />);
  expect(await screen.findByText(/Outcome unknown/)).not.toHaveTextContent('0 s');
  expect(screen.getByRole('status')).toHaveTextContent('cannot confirm');
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
});

it('keeps commands with their chats and never displays delayed output under another chat', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if ((body as { action?: string } | undefined)?.action === 'output') return new Promise((resolve) => { finish = resolve; }) as never;
    return { tasks: [{ task_id: path.includes('/c1/') ? 't1' : 't2', script: path.includes('/c1/') ? 'first command' : 'second command', phase: 'running', elapsed_ms: 20 }] } as never;
  });
  const { rerender } = render(<BackgroundSettings chat="c1" />);
  await screen.findByText(/first command/);
  fireEvent.change(screen.getByLabelText("Command in this chat's project"), { target: { value: 'draft for first chat' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show output' }));
  rerender(<BackgroundSettings chat="c2" />);
  await screen.findByText(/second command/);
  finish({ text: 'private old output', truncated: false, phase: 'running' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Show output' })).toBeEnabled());
  expect(screen.queryByText('private old output')).toBeNull();
  expect(screen.getByLabelText("Command in this chat's project")).toHaveValue('');
  rerender(<BackgroundSettings chat="c1" />);
  await screen.findByText(/first command/);
  expect(screen.getByLabelText("Command in this chat's project")).toHaveValue('draft for first chat');
});

it('dismisses a stop confirmation on switching chats', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ tasks: [{ task_id: 't', script: 'running', phase: 'running', elapsed_ms: 10 }] });
  const { rerender } = render(<BackgroundSettings chat="first" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
  expect(screen.getByRole('dialog', { name: 'Stop background task' })).toBeInTheDocument();
  rerender(<BackgroundSettings chat="second" />);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop background task' })).toBeNull());
});

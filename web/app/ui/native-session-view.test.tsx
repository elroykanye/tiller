import { act, fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { NativeSessionView } from './native-session-view';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
const session = { version: 1, session: 's', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [{ entry: 'e', type: 'message', role: 'assistant', text: '**Hello**', model: 'GPT', tool: null, error: false, calls: [] }] };

it('explains why an idle Manager has no plan until the team state changes', async () => {
  vi.mocked(request).mockReset().mockResolvedValue(session);
  const result = render(<NativeSessionView project="p" session="s" title="Manager" planningStopped onBack={() => {}} />);
  expect(await screen.findByText(/Stopped before proposing a plan/)).toBeInTheDocument();
  result.rerender(<NativeSessionView project="p" session="s" title="Manager" planningStopped={false} onBack={() => {}} />);
  expect(screen.queryByText(/Stopped before proposing a plan/)).not.toBeInTheDocument();
});

it('renders Pi messages and retries a failed send with the same request ID', async () => {
  const sent: { request_id: string }[] = [];
  vi.mocked(request).mockReset().mockImplementation(async (path, data) => {
    if (path.endsWith('/input')) { sent.push(data as { request_id: string }); if (sent.length === 1) throw new Error('Connection lost'); return { accepted: true } as never; }
    return session as never;
  });
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  expect(await screen.findByText('Hello', { selector: 'strong' })).toBeInTheDocument();
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'hello' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
  expect(input).toHaveValue('hello');
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0].request_id).toEqual(sent[1].request_id);
  expect(await screen.findByRole('status')).toHaveTextContent('Message accepted.');
});
it('shows the exact edit request and records an explicit decision', async () => {
  const approval = { id: 'a', session: 's', entry: 'e', epoch: 'epoch', call: 'call', tool: 'write', path: 'file.txt', patch: '@@ -1 +1 @@\n-old\n+new', requested_ms: 1, input: {} };
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/edits/a') ? { recorded: true } as never : { ...session, state: 'working', owner: { surface: 'terminal', epoch: 'epoch' }, approvals: [approval] } as never);
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  expect(await screen.findByText(/\+new/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reject edit' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/s/edits/a', { epoch: 'epoch', approved: false }));
  // A working session also shows the "Pi working" status row, so the notice is found by its words and checked for its role.
  expect(await screen.findByText('Rejection recorded. Waiting for Pi.')).toHaveAttribute('role', 'status');
});

it('presents a command approval as a command and shows its project scope', async () => {
  const approval = { id: 'a', session: 's', entry: 'e', epoch: 'epoch', call: 'call', tool: 'bash', path: '.', patch: 'Approve bash:\nprintf ok\nThe project is read-only for this command.', requested_ms: 1, input: { command: 'printf ok' } };
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/edits/a') ? { recorded: true } as never : { ...session, state: 'working', owner: { surface: 'terminal', epoch: 'epoch' }, approvals: [approval] } as never);
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  expect(await screen.findByRole('article', { name: 'Command approval' })).toHaveTextContent('The project is read-only for this command.');
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/s/edits/a', { epoch: 'epoch', approved: true }));
});

it('does not present other approved actions as file edits', async () => {
  const approval = { id: 'a', session: 's', entry: 'e', epoch: 'epoch', call: 'call', tool: 'prepare_npm_dependencies', path: '.', patch: 'Approve dependency preparation', requested_ms: 1, input: {} };
  vi.mocked(request).mockReset().mockResolvedValue({ ...session, state: 'working', owner: { surface: 'terminal', epoch: 'epoch' }, approvals: [approval] } as never);
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  expect(await screen.findByRole('article', { name: 'Action approval' })).toHaveTextContent('Approve dependency preparation');
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Allow edit' })).not.toBeInTheDocument();
});

it('stops the exact observed chat turn', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/stop')
    ? { requested: true } as never
    : { ...session, state: 'working', owner: { surface: 'desktop', epoch: 'epoch' }, stopTurnId: 'turn-a' } as never);
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  const stop = await screen.findByRole('button', { name: 'Stop' });
  await waitFor(() => expect(stop).toBeEnabled());
  fireEvent.click(stop);
  await waitFor(() => expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/s/stop', { epoch: 'epoch', turn_id: 'turn-a' }));
});

it('requires confirmation before continuing an unknown attempt without replay', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/reply')
    ? { ok: true } as never
    : { ...session, unknownRecovery: { chatId: 'c', dispatchId: 'attempt-a' } } as never);
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Continue without replay' }));
  expect(screen.getByRole('dialog', { name: 'Continue without replay' })).toHaveTextContent('will not be sent again');
  fireEvent.click(screen.getByRole('button', { name: /^Continue$/ }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/reply', { action: 'continue_without_replay', expected_dispatch_id: 'attempt-a' }));
});

it('asks before discarding an unsent message when leaving the session', async () => {
  vi.mocked(request).mockReset().mockResolvedValue(session);
  const back = vi.fn();
  render(<NativeSessionView project="p" session="s" title="A session" onBack={back} />);
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: 'draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Back to sessions' }));
  expect(screen.getByRole('dialog', { name: 'Discard session draft' })).toBeInTheDocument();
  expect(back).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus(); // the safe choice is the default (Manager, 7 Dec)
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect(input).toHaveValue('draft');
});

it('refuses to use a snapshot for another session', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ ...session, session: 'someone-else' });
  render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('different session');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
});

it('disables sending and decisions when the session can no longer be refreshed', async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(request).mockReset().mockResolvedValueOnce(session).mockRejectedValueOnce(new Error('Offline'));
    render(<NativeSessionView project="p" session="s" title="A session" onBack={() => {}} />);
    await act(async () => {});
    const input = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(request).not.toHaveBeenCalledWith('v1/projects/p/sessions/s/input', expect.anything());
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Offline');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  } finally { vi.useRealTimers(); }
});
it('reads as a chat: the task an agent was given, its replies and one line per tool, never a raw payload (frame 118)', async () => {
  const payload = JSON.stringify({ from: 'm', message: `Work on the approved team task.\n${JSON.stringify({ checkpoint: null, task: 'Write the notes', taskId: 't' })}` });
  vi.mocked(request).mockReset().mockImplementation(async () => ({ ...session, entries: [
    { entry: 'a', type: 'custom_message', role: 'user', text: `Assigned project task. ${payload}`, model: null, tool: null, error: false, calls: [] },
    { entry: 'b', type: 'message', role: 'assistant', text: 'On it.', model: 'GPT', tool: null, error: false, calls: [{ call: 'c', name: 'read', path: 'README.md' }] },
    { entry: 'c', type: 'message', role: 'toolResult', text: '# Demo garden', model: null, tool: 'read', error: false, calls: [] },
  ] }) as never);
  render(<NativeSessionView project="p" session="s" title="Docs" onBack={() => {}} />);
  const task = await screen.findByRole('article', { name: 'Task given: Write the notes' });
  expect(task).toHaveTextContent('Work on the approved team task.');
  expect(screen.getByRole('article', { name: 'Reply' })).toHaveTextContent('On it.');
  expect(screen.getByRole('article', { name: 'Tool read' })).toHaveTextContent('README.md');
  const log = screen.getByRole('log', { name: 'Session' });
  expect(log).not.toHaveTextContent(/null|custom_message|checkpoint|Demo garden/);
});

// Sweep B13: a stopped lane's session header said "idle · fable" (Pi's word for a session with no turn), its tools were
// mono names with full /home paths, and a refused command showed `Forbidden("…")`.
it('says what its lane is doing, and lists tools in words with short paths and plain errors', async () => {
  const root = '/home/e/Dev/preview/tiller-worktree-mume1z';
  vi.mocked(request).mockReset().mockImplementation(async () => ({ ...session, state: 'idle', entries: [
    { entry: 'b', type: 'message', role: 'assistant', text: '', model: 'fable', tool: null, error: false, calls: [
      { call: 'c1', name: 'ls', path: root }, { call: 'c2', name: 'ls', path: `${root}/web/public` }, { call: 'c3', name: 'bash', path: null }] },
    { entry: 'c', type: 'message', role: 'toolResult', text: 'Could not authorize bash: Forbidden("Request approval with team_decide for this exact command first")', model: null, tool: 'bash', error: true, calls: [] },
  ] }) as never);
  render(<NativeSessionView project="p" session="s" title="Builder and reviewer · Review" ownerState="Stopped" onBack={() => {}} />);
  const log = await screen.findByRole('log', { name: 'Session' });
  await waitFor(() => expect(log).toHaveTextContent('Listed'));
  expect(screen.getByText(/^Stopped ·/)).toBeInTheDocument();
  expect(screen.queryByText(/^idle ·/)).toBeNull();
  expect(log).toHaveTextContent('the project folder');
  expect(log).toHaveTextContent('web/public');
  expect(log).not.toHaveTextContent('/home/e');
  expect(log).toHaveTextContent('Could not run a command');
  expect(log).toHaveTextContent('request approval with team_decide for this exact command first');
  expect(log).not.toHaveTextContent(/Forbidden\(/);
});

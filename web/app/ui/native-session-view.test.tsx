import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { NativeSessionView } from './native-session-view';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
const session = { version: 1, session: 's', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [{ entry: 'e', type: 'message', role: 'assistant', text: '**Hello**', model: 'GPT', tool: null, error: false, calls: [] }] };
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
  expect(await screen.findByRole('status')).toHaveTextContent('Rejection recorded. Waiting for Pi.');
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

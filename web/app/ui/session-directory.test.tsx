import { act, fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { SessionDirectory } from './session-directory';
import { SessionNavigator } from './session-navigator';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('lists the actual sessions and opens a selected session', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ version: 1, sessions: [{ id: 'a', title: 'Manager', role: 'Manager', model: 'GPT', busy: true, project_id: 'p' }], workers: [], hold: null });
  const open = vi.fn();
  render(<SessionDirectory onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: /Manager/ }));
  expect(open).toHaveBeenCalledWith('a', 'p', 'Manager');
});

it('sends a question between two sessions in the same project', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }, { id: 'b', title: 'Claude', role: 'Independent', model: 'Claude', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/mail') return { messages: [] } as never;
    return {} as never;
  });
  render(<SessionDirectory onOpen={() => {}} />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'From' }), { target: { value: 'a' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'To' }), { target: { value: 'b' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'What do you think?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to session' }));
  expect(await screen.findByText('No messages in this project.')).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('chats/a/ask', { chat_id: 'b', question: 'What do you think?', notify_when_idle: true });
});

it('clears a temporary live update error when polling recovers', async () => {
  vi.useFakeTimers();
  try {
    const snapshot = { sessions: [], hold: null };
    vi.mocked(request).mockReset().mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(snapshot);
    render(<SessionDirectory onOpen={() => {}} />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Live updates paused: Offline');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('opens the selected native session in its owning project', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'Manager', role: 'Manager', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
  expect(await screen.findByRole('heading', { name: 'Manager' })).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('v1/projects/p/sessions/a');
});

it('keeps drafts when switching between native session tabs', async () => {
  const sessions = [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }, { id: 'b', title: 'Claude', role: 'Independent', model: 'Claude', busy: false, project_id: 'p' }];
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions, hold: null } as never;
    if (path.startsWith('v1/projects/p/sessions/')) return { version: 1, session: path.split('/').at(-1), revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'GPT' }));
  const first = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(first).toBeEnabled());
  fireEvent.change(first, { target: { value: 'Draft for GPT' } });
  fireEvent.click(screen.getByRole('tab', { name: 'All sessions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Claude' }));
  fireEvent.click(screen.getByRole('tab', { name: 'GPT' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Draft for GPT');
});

it('keeps an unfinished cross-session question when opening another session', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Unfinished question' } });
  fireEvent.click(screen.getByRole('button', { name: 'GPT' }));
  await screen.findByRole('heading', { name: 'GPT' });
  fireEvent.click(screen.getByRole('tab', { name: 'All sessions' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Unfinished question');
});

it('discards a session draft when explicitly confirmed', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'v1/command-center') return { sessions: [{ id: 'a', title: 'GPT', role: 'Independent', model: 'GPT', busy: false, project_id: 'p' }], hold: null } as never;
    if (path === 'v1/projects/p/sessions/a') return { version: 1, session: 'a', revision: 'r', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] } as never;
    throw new Error(`Unexpected ${path}`);
  });
  render(<SessionNavigator />);
  fireEvent.click(await screen.findByRole('button', { name: 'GPT' }));
  const message = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(message).toBeEnabled());
  fireEvent.change(message, { target: { value: 'Discard me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Back to sessions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  fireEvent.click(screen.getByRole('tab', { name: 'GPT' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  expect(screen.queryByRole('dialog', { name: 'Discard session draft' })).not.toBeInTheDocument();
});

// Sweep SE1 to SE4: a bulleted list with raw absolute paths (Tiller's own runtime and worktree folders), Find with Refresh
// alone on the next line, "To" greyed with no reason, and "Session messages" a lone select with no explanation.
it('lists sessions as rows with their state and a short place, never a raw folder path', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ sessions: [
    { id: 'a', title: 'PA', role: 'Assistant', model: 'claude-code-cli', busy: false, project_id: null, cwd: '/home/e/Dev/preview/runtime/no-project' },
    { id: 'b', title: 'Review', role: 'Lane', model: 'fable', busy: true, project_id: 'p', cwd: '/home/e/Dev/preview/tiller-worktree-sguPCT' },
    { id: 'c', title: 'Notes', role: 'Independent', model: 'GPT', busy: false, project_id: 'q', cwd: '/home/e/Dev/notes' },
  ], hold: null } as never);
  render(<SessionDirectory onOpen={() => {}} />);
  const list = await screen.findByRole('list', { name: 'Sessions' });
  expect(list.querySelectorAll('.c-sym')).toHaveLength(3);
  expect(list).toHaveTextContent('No folder');
  expect(list).toHaveTextContent('A lane’s worktree');
  expect(list).toHaveTextContent('~/Dev/notes');
  expect(list).not.toHaveTextContent('/home/e');
  expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument();
});

it('keeps Find and Refresh on one row, says why To waits, and explains the messages list', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ sessions: [], hold: null } as never);
  render(<SessionDirectory onOpen={() => {}} />);
  const find = await screen.findByRole('searchbox', { name: 'Find session' });
  expect(find.closest('.c-crow')).toContainElement(screen.getByRole('button', { name: 'Refresh' }));
  expect(screen.getByRole('combobox', { name: 'To' })).toHaveAccessibleDescription('Choose who asks first.');
  expect(screen.getByText(/Questions sessions asked each other/)).toBeInTheDocument();
});

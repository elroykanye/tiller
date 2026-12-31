import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { choose } from './settings-pick';
import { afterEach, expect, it, vi } from 'vitest';
import { McpSettings } from './mcp-settings';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());

it('offers a retry when the initial MCP catalog read stalls', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return stalled ? new Promise(() => {}) as never : { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  vi.useFakeTimers();
  try {
    render(<McpSettings />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry MCP servers' }));
    await act(async () => {});
    expect(screen.getByRole('region', { name: 'MCP servers' })).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('offers separate retries when Pi server and saved key reads stall', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [{ id: 'p', name: 'Project', root: '/project' }] } as never;
    if (path === 'keys') return stalled ? new Promise(() => {}) as never : { keys: [] } as never;
    if (path.startsWith('connectors/pi?')) return stalled ? new Promise(() => {}) as never : { servers: [] } as never;
    return { approvals: [] } as never;
  });
  vi.useFakeTimers();
  try {
    render(<McpSettings />);
    await act(async () => {});
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByText(/Could not check saved keys: Tiller did not respond in time/)).toBeInTheDocument();
    expect(screen.getByText(/Could not read Pi servers: Tiller did not respond in time/)).toBeInTheDocument();
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry Pi server list' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry saved keys' })[0]);
    await act(async () => {});
    expect(screen.getByText('Pi has no MCP servers set up for this project.')).toBeInTheDocument();
    expect(screen.queryByText(/Could not check saved keys/)).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('keeps a custom server add pending and prevents a duplicate after reopening', async () => {
  let finish!: () => void;
  let servers: Record<string, object> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return new Promise((resolve) => { finish = () => { servers = { pendingfixture: { name: 'pendingfixture', type: 'http', url: 'https://example.test/mcp' } }; resolve({}); }; }) as never;
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'pendingfixture' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.test/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings />);
  expect(await screen.findByRole('status')).toHaveTextContent('Adding MCP server pendingfixture');
  expect(await screen.findByRole('button', { name: 'Add server' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('pendingfixture');
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAttribute('readonly');
  expect(screen.getByRole('textbox', { name: 'Server URL' })).toHaveAttribute('readonly');
  expect(screen.getByRole('textbox', { name: 'Transport' })).toHaveValue('Remote HTTP');
  expect(screen.getByRole('textbox', { name: 'Transport' })).toHaveAttribute('readonly');
  await act(async () => { finish(); });
  expect(await screen.findByRole('region', { name: 'pendingfixture' })).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue(''));
  expect(vi.mocked(request).mock.calls.filter(([path, body]) => path === 'connectors' && !!body)).toHaveLength(1);
});

it('keeps a server removal locked and visible after reopening settings', async () => {
  let finish!: () => void;
  let present = true;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors/server/demo' && (body as { action?: string })?.action === 'remove') return new Promise((resolve) => { finish = () => { present = false; resolve({}); }; }) as never;
    if (path === 'connectors') return { servers: present ? { demo: { name: 'demo', type: 'http', url: 'https://example.test' } } : {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove server' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings />);
  expect(await screen.findByRole('button', { name: 'Remove' })).toBeDisabled();
  expect(screen.getByText(/Removing server… demo/)).toBeInTheDocument();
  await act(async () => { finish(); });
  await waitFor(() => expect(screen.queryByRole('region', { name: 'demo' })).not.toBeInTheDocument());
  expect(vi.mocked(request).mock.calls.filter(([path, body]) => path === 'connectors/server/demo' && (body as { action?: string })?.action === 'remove')).toHaveLength(1);
});

it('keeps an open sign-out confirmation available while another server change finishes', async () => {
  let finish!: () => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors/server/demo' && (body as { action?: string })?.action === 'remove') return new Promise((resolve) => { finish = () => resolve({}); }) as never;
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.test' } }, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  const firstCard = await within(first.container).findByRole('region', { name: 'demo' });
  fireEvent.click(within(firstCard).getByRole('button', { name: 'Sign out' }));
  const confirmation = within(first.container).getByRole('dialog', { name: 'Sign out of MCP server' });
  const second = render(<McpSettings />);
  const secondCard = await within(second.container).findByRole('region', { name: 'demo' });
  fireEvent.click(within(secondCard).getByRole('button', { name: 'Remove' }));
  fireEvent.click(within(secondCard).getByRole('button', { name: 'Remove server' }));
  await waitFor(() => expect(finish).toBeDefined());
  expect(within(confirmation).getByRole('button', { name: 'Sign out' })).toBeDisabled();
  expect(within(confirmation).getByRole('status')).toHaveTextContent('Wait for the current server change');
  await act(async () => { finish(); });
  await waitFor(() => expect(within(confirmation).getByRole('button', { name: 'Sign out' })).toBeEnabled());
});

it('shows an interrupted server removal after reopening and checks the list', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors/server/demo' && (body as { action?: string })?.action === 'remove') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.test' } }, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove server' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings />);
  await act(async () => { fail(new Error('Connection interrupted')); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted Check the server list before retrying.');
  expect(await screen.findByRole('region', { name: 'demo' })).toBeInTheDocument();
});

it('shows an interrupted add after reopening and keeps its draft', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return new Promise((_resolve, reject) => { fail = reject; }) as never;
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'failedfixture' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.test/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings />);
  await act(async () => { fail(new Error('Connection interrupted')); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted');
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('failedfixture');
  fireEvent.click(screen.getByRole('button', { name: 'Discard server draft' }));
});

it('clears an old success message when another MCP action starts', async () => {
  const servers: Record<string, object> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) { servers.demo = body as object; return {} as never; }
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'demo' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.test/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  expect(await screen.findByText(/Added demo. All tools/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Inspect demo' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Inspect demo' }));
  await screen.findByText('No tools reported.');
  expect(screen.queryByText(/Added demo/)).not.toBeInTheDocument();
});

it('blocks retrying an interrupted add until the server list can be checked', async () => {
  let unavailable = false;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) { unavailable = true; throw new Error('Request interrupted'); }
    if (path === 'connectors') { if (unavailable) throw new Error('List unavailable'); return { servers: {}, sign_in: {} } as never; }
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'retryfixture' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.test/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  expect(await screen.findByText(/Request interrupted/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add server' })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('retryfixture');
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh MCP servers' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add server' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Discard server draft' }));
});

it('inspects a configured server and shows its real tools', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com/mcp' } }, sign_in: {} } as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    return { state: 'connected', tools: ['find_issue'] } as never;
  });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  expect(await screen.findByText('find_issue')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/demo', { action: 'inspect' }));
});

it('requires explicit trust before adding a local server', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ servers: {}, sign_in: {} }).mockResolvedValueOnce({}).mockResolvedValueOnce({ servers: {}, sign_in: {} });
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  choose('Transport', 'Local executable');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'local' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Executable' }), { target: { value: '/usr/bin/example' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Arguments, one per line' }), { target: { value: 'serve\n--stdio' } });
  expect(screen.getByRole('button', { name: 'Add server' })).toBeDisabled();
  expect(screen.getByText(/not what a script of yours downloads or starts by itself/)).toBeInTheDocument();
  expect(screen.getByText(/gets this computer’s language, time zone and certificate settings and the variables above, and no others/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'I trust this executable' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', { name: 'local', type: 'stdio', command: '/usr/bin/example', args: ['serve', '--stdio'], trusted: true }));
});

it('allows explicit read-only files or folders for a local server and rejects relative paths', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return {} as never;
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  choose('Transport', 'Local executable');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'local' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Executable' }), { target: { value: '/usr/bin/python3' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Arguments, one per line' }), { target: { value: '/srv/server.py' } });
  fireEvent.click(screen.getByRole('switch', { name: 'I trust this executable' }));
  const paths = screen.getByRole('textbox', { name: 'Extra files or folders, one per line' });
  fireEvent.change(paths, { target: { value: 'relative/path' } });
  expect(screen.getByText(/Enter up to 20 absolute or ~\/ paths/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add server' })).toBeDisabled();
  fireEvent.change(paths, { target: { value: '/srv/modules\n~/shared data' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', {
    name: 'local', type: 'stdio', command: '/usr/bin/python3', args: ['/srv/server.py'], trusted: true,
    mounts: ['/srv/modules', '~/shared data'],
  }));
});

it('saves the selected tools for a chosen project', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, projects: { p1: { demo: ['read'] } } } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    return {} as never;
  });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  await screen.findByRole('group', { name: 'Project access for demo' });
  choose('Project', 'Project one');
  expect(screen.getByRole('checkbox', { name: 'read' })).toBeChecked();
  fireEvent.click(screen.getByRole('checkbox', { name: 'search' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/demo', { action: 'tools', project: 'p1', tools: ['read', 'search'], expected: { current: ['read'], default: null } }));
  // Elroy, 18 Dec: no notice said it was saved.
  // Next to the server's own Save button, not at the top of the long page.
  expect(await within(screen.getByRole('region', { name: 'demo' })).findByRole('status')).toHaveTextContent('Saved tool access for demo.');
});

it('keeps a project tool save locked across reopening and shows its result', async () => {
  let finish!: () => void;
  let allowed = ['read'];
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, projects: { p1: { demo: allowed } } } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    if ((body as { action?: string })?.action === 'tools') return new Promise((resolve) => { finish = () => { allowed = ['read', 'search']; resolve({}); }; }) as never;
    return { keys: [], approvals: [] } as never;
  });
  const first = render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'search' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings project="p1" />);
  expect(await screen.findByRole('button', { name: 'Inspect demo' })).toBeDisabled();
  expect(screen.getByText('Saving tool access for demo in Project one…')).toBeInTheDocument();
  await act(async () => { finish(); });
  expect(await screen.findByText(/Saved tool access for demo in Project one. Check/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Inspect demo' })).toBeEnabled());
  expect(vi.mocked(request).mock.calls.filter(([, body]) => (body as { action?: string })?.action === 'tools')).toHaveLength(1);
});

it('keeps a tool selection after an interrupted save and reopening', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, projects: { p1: { demo: ['read'] } } } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    if ((body as { action?: string })?.action === 'tools') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { keys: [], approvals: [] } as never;
  });
  const first = render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'search' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings project="p1" />);
  await act(async () => { fail(new Error('Connection interrupted')); });
  expect(await screen.findByText(/Could not save tool access for demo in Project one: Connection interrupted/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Inspect demo' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  expect(await screen.findByRole('checkbox', { name: 'search' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Discard selection' }));
});

it('can remove a previously allowed tool when a server now reports no tools', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, projects: { p1: { demo: ['retired'] } } } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: [] } as never;
    return { keys: [], approvals: [] } as never;
  });
  render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  const old = await screen.findByRole('checkbox', { name: 'retired (not reported by server)' });
  expect(old).toBeChecked();
  fireEvent.click(old);
  fireEvent.click(screen.getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/demo', { action: 'tools', project: 'p1', tools: [], expected: { current: ['retired'], default: null } }));
});

it('keeps a project tool draft when the setup panel is closed and reopened', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, projects: { p1: { demo: ['read'] } } } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    return { keys: [], approvals: [] } as never;
  });
  const first = render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'search' }));
  first.unmount();
  render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  expect(await screen.findByRole('checkbox', { name: 'search' })).toBeChecked();
  expect(screen.getByText('Unsaved tool selection is kept while Tiller is open.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard selection' }));
});

it('keeps the project selection when its inherited default changes during editing', async () => {
  let defaults = ['read'];
  let saved: string[] | null = null;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {}, defaults: { demo: defaults }, projects: {} } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    if ((body as { action?: string })?.action === 'tools') {
      const write = body as { tools: string[]; expected: { default: string[] } };
      if (JSON.stringify(write.expected.default) !== JSON.stringify(defaults)) throw new Error('MCP tool access changed elsewhere. Refresh and review your selection before saving.');
      saved = write.tools;
      return {} as never;
    }
    return { keys: [], approvals: [] } as never;
  });
  render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  const group = await screen.findByRole('group', { name: 'Project access for demo' });
  fireEvent.click(within(group).getByRole('checkbox', { name: 'search' }));
  defaults = ['search'];
  fireEvent.click(within(group).getByRole('button', { name: 'Save tool access' }));
  expect(await within(group).findByText(/Project uses the general default: search/)).toHaveTextContent('Your selection is still here');
  expect(within(group).getByRole('checkbox', { name: 'read' })).toBeChecked();
  expect(within(group).getByRole('button', { name: 'Save tool access' })).toBeDisabled();
  fireEvent.click(within(group).getByRole('button', { name: 'Use my selection with current access' }));
  fireEvent.click(within(group).getByRole('button', { name: 'Save tool access' }));
  await waitFor(() => expect(saved).toEqual(['read', 'search']));
});

it('shows all inspected tools selected when the project inherits unrestricted defaults', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {} } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'Project one' }] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  await screen.findByRole('group', { name: 'Project access for demo' });
  choose('Project', 'Project one');
  expect(screen.getByRole('checkbox', { name: 'read' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'search' })).toBeChecked();
});

it('does not reopen project access for the wrong project after a delayed list request', async () => {
  let finish: (value: unknown) => void = () => {};
  let stateReads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {} } as never;
    if (path === 'state') {
      stateReads++;
      if (stateReads >= 2) return new Promise((resolve) => { finish = resolve; }) as never;
      return { projects: [{ id: 'p1', name: 'Project one' }, { id: 'p2', name: 'Project two' }] } as never;
    }
    if (path === 'keys') return { keys: [] } as never;
    if ((body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read'] } as never;
    return { approvals: [] } as never;
  });
  const { rerender } = render(<McpSettings project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose project tools' }));
  const finishOldRequest = finish;
  rerender(<McpSettings project="p2" />);
  finishOldRequest({ projects: [{ id: 'p1', name: 'Project one' }, { id: 'p2', name: 'Project two' }] });
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Project access for demo' })).toBeNull());
});

it('offers a retry when the MCP server list initially fails', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') { if (++reads === 1) throw new Error('Service unavailable'); return { servers: {}, sign_in: {} } as never; }
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry MCP servers' }));
  expect(await screen.findByRole('region', { name: 'MCP servers' })).toBeInTheDocument();
});

it('keeps an unfinished local server in memory across navigation and can discard it', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const { unmount } = render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  choose('Transport', 'Local executable');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'draft-server' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Executable' }), { target: { value: '/usr/bin/example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add variable' }));
  fireEvent.change(screen.getByLabelText('Variable 1 name'), { target: { value: 'API_TOKEN' } });
  fireEvent.change(screen.getByLabelText('Variable 1 value'), { target: { value: 'draft-secret' } });
  unmount();
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('draft-server');
  expect(screen.getByLabelText('Variable 1 value')).toHaveValue('draft-secret');
  expect(JSON.stringify(localStorage)).not.toContain('draft-secret');
  fireEvent.click(screen.getByRole('button', { name: 'Discard server draft' }));
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  expect(screen.queryByLabelText('Variable 1 value')).toBeNull();
});

it('does not display Pi servers from an earlier project after switching projects', async () => {
  let finishFirst: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [{ id: 'p1', name: 'One', root: '/one' }, { id: 'p2', name: 'Two', root: '/two' }] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if (path === 'connectors/pi?project=%2Fone') return new Promise((resolve) => { finishFirst = resolve; }) as never;
    if (path === 'connectors/pi?project=%2Ftwo') return { servers: [{ name: 'second-server', transport: 'stdio', adopted: false }] } as never;
    return { approvals: [] } as never;
  });
  const { rerender } = render(<McpSettings project="p1" />);
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi?project=%2Fone', undefined, undefined, expect.any(AbortSignal)));
  rerender(<McpSettings project="p2" />);
  expect(await screen.findByRole('switch', { name: 'Use second-server from Pi' })).toBeInTheDocument();
  finishFirst({ servers: [{ name: 'first-server', transport: 'stdio', adopted: false }] });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use second-server from Pi' })).toBeInTheDocument());
  expect(screen.queryByRole('switch', { name: 'Use first-server from Pi' })).toBeNull();
});

type Routes = { servers?: Record<string, object>; keys?: string[]; pi?: object | Error; projects?: object[] };
function engine({ servers = {}, keys = [], pi = { servers: [] }, projects = [{ id: 'p1', name: 'barme', root: '/home/u/barme' }] }: Routes) {
  const catalog = { servers: { ...servers } as Record<string, object>, sign_in: {} };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) { const b = body as { name: string; headerKeyRefs?: unknown; envKeyRefs?: unknown }; catalog.servers[b.name] = { ...b }; return {} as never; }
    if (path === 'connectors') return catalog as never;
    if (path === 'keys') return { keys: keys.map((name) => ({ name, usedBy: [] })) } as never;
    if (path === 'state') return { projects } as never;
    if (String(path).startsWith('connectors/pi?')) { if (pi instanceof Error) throw pi; return pi as never; }
    if (path === 'connectors/pi/adopt') return {} as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    return {} as never;
  });
  return catalog;
}

it('turns an existing server on with one switch, signing in through Pi’s own account', async () => {
  engine({});
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use Slack' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', { name: 'slack', type: 'http', url: 'https://mcp.slack.com/mcp', piAccount: true }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use Slack' })).toBeChecked());
  expect(screen.queryByRole('textbox', { name: 'Provider' })).toBeNull();
});

it('keeps a ready server add pending and locked after reopening', async () => {
  let finish!: () => void;
  const servers: Record<string, object> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return new Promise((resolve) => { finish = () => { servers.slack = body as object; resolve({}); }; }) as never;
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use Slack' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings />);
  expect(await screen.findByRole('switch', { name: 'Use Slack' })).toBeDisabled();
  expect(screen.getByText('Adding Slack…')).toBeInTheDocument();
  await act(async () => { finish(); });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use Slack' })).toBeChecked());
  expect(vi.mocked(request).mock.calls.filter(([path, body]) => path === 'connectors' && !!body)).toHaveLength(1);
});

it('shows an interrupted ready server add after reopening and checks its state', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return new Promise((_resolve, reject) => { fail = reject; }) as never;
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use Slack' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings />);
  await act(async () => { fail(new Error('Connection interrupted')); });
  expect(await screen.findByText(/Connection interrupted Check the server list before retrying/)).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use Slack' })).toBeEnabled());
});

it('reports a rolled-back ready server add after reopening', async () => {
  let finish!: () => void;
  const servers: Record<string, object> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) return new Promise((resolve) => { finish = () => { servers['github-token'] = { name: 'github-token', type: 'http' }; resolve({}); }; }) as never;
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    if (path === 'connectors/server/github-token') { delete servers['github-token']; return {} as never; }
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [{ name: 'GITHUB_TOKEN' }] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  const toggle = await screen.findByRole('switch', { name: 'Use GitHub with a token' });
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings />);
  await act(async () => { finish(); });
  expect(await screen.findByText(/cannot pass keys to MCP servers yet/)).toHaveTextContent('was not added');
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use GitHub with a token' })).not.toBeChecked());
});

it('asks for a token server’s keys first, then passes them by keyring name, never by value', async () => {
  engine({ keys: ['ATLASSIAN_EMAIL'] });
  render(<McpSettings />);
  const row = await screen.findByRole('region', { name: 'Bitbucket with a token' });
  expect(within(row).getByRole('switch', { name: 'Use Bitbucket with a token' })).toBeDisabled();
  expect(within(row).getByText(/Save the Bitbucket API token first/)).toBeInTheDocument();
  expect(within(row).getByText('npx -y --before=2026-12-16T00:00:00Z @aashari/mcp-server-atlassian-bitbucket@3.1.0')).toBeInTheDocument();
  // ChatGPT review, 16 Dec: say which keys the local process receives before it is switched on.
  expect(within(row).getByText(/It receives your Atlassian account email and Bitbucket API token\./)).toBeInTheDocument();
  expect(within(row).getByLabelText('Bitbucket API token', { selector: 'input' })).toHaveAttribute('type', 'password');
});

it('adds a token server with envKeyRefs once its keys are saved', async () => {
  engine({ keys: ['ATLASSIAN_EMAIL', 'BITBUCKET_API_TOKEN'] });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use Bitbucket with a token' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', {
    name: 'bitbucket', type: 'stdio', command: 'npx', args: ['-y', '--before=2026-12-16T00:00:00Z', '@aashari/mcp-server-atlassian-bitbucket@3.1.0'],
    envKeyRefs: { ATLASSIAN_USER_EMAIL: 'ATLASSIAN_EMAIL', ATLASSIAN_API_TOKEN: 'BITBUCKET_API_TOKEN' }, trusted: true,
  }));
});

it('sends a token as a header reference for a remote server', async () => {
  engine({ keys: ['GITHUB_TOKEN'] });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use GitHub with a token' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', {
    name: 'github-token', type: 'http', url: 'https://api.githubcopilot.com/mcp/', headerKeyRefs: { Authorization: { key: 'GITHUB_TOKEN', prefix: 'Bearer ' } },
  }));
});

it('takes a token server back out when the engine drops its key references, and says why', async () => {
  const catalog = engine({ keys: ['GITHUB_TOKEN'] });
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) { const { headerKeyRefs: _dropped, ...kept } = body as Record<string, unknown>; catalog.servers[kept.name as string] = kept; return {} as never; }
    if (path === 'connectors') return catalog as never;
    if (path === 'keys') return { keys: [{ name: 'GITHUB_TOKEN', usedBy: [] }] } as never;
    if (path === 'state') return { projects: [] } as never;
    if (String(path).startsWith('connectors/pi?')) throw new Error('Not found');
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use GitHub with a token' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/github-token', { action: 'remove' }));
  expect(await screen.findByText(/This Tiller build cannot pass keys to MCP servers yet/)).toBeInTheDocument();
});

it('switching a server off asks before removing it', async () => {
  engine({ servers: { slack: { name: 'slack', type: 'http', url: 'https://mcp.slack.com/mcp' } } });
  render(<McpSettings />);
  const toggle = await screen.findByRole('switch', { name: 'Use Slack' });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  expect(await screen.findByRole('dialog', { name: 'Remove MCP server' })).toBeInTheDocument();
});

it('lists the servers already set up in Pi and adopts one with its switch', async () => {
  engine({ pi: { servers: [{ name: 'context7', transport: 'stdio', executable: 'npx', enabled: true, adopted: false, changed: false }] } });
  render(<McpSettings />);
  const toggle = await screen.findByRole('switch', { name: 'Use context7 from Pi' });
  expect(request).toHaveBeenCalledWith('connectors/pi?project=%2Fhome%2Fu%2Fbarme', undefined, undefined, expect.any(AbortSignal));
  fireEvent.click(toggle);
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi/adopt', { project: '/home/u/barme', name: 'context7' }));
});

it('explains a failed Pi server read and retries it', async () => {
  let attempts = 0;
  engine({});
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path.startsWith('connectors/pi?') && ++attempts === 1) throw new Error('Service unavailable');
    return original(path, body);
  });
  render(<McpSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read Pi servers: Service unavailable');
  expect(screen.queryByText('Pi has no MCP servers set up for this project.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi server list' }));
  expect(await screen.findByText('Pi has no MCP servers set up for this project.')).toBeInTheDocument();
});

it('shows the labels the engine sends for a server from Pi, and nothing else it might send', async () => {
  engine({ pi: { servers: [
    { name: 'remote', transport: 'http', host: 'mcp.example.test', url: 'https://mcp.example.test/v1/tok_FAKE123/mcp?key=tok_FAKE123', enabled: true, adopted: false },
    { name: 'local', transport: 'stdio', executable: 'server-tool', command: '/opt/tok_FAKE123/server-tool', args: ['--token', 'tok_FAKE123'], enabled: true, adopted: true },
  ] } });
  render(<McpSettings />);
  await screen.findByRole('switch', { name: 'Use remote from Pi' });
  expect(screen.getByText('Remote · mcp.example.test')).toBeInTheDocument();
  expect(screen.getByText('Local · server-tool · added')).toBeInTheDocument();
  expect(document.body.innerHTML).not.toContain('tok_FAKE123');
});

it('says when a server from Pi changed, is off in Pi or has a taken name, and lets only the changed one be turned on', async () => {
  engine({ servers: { taken: { name: 'taken', type: 'http', url: 'https://example.test/mcp' }, moved: { name: 'moved', type: 'pi' } }, pi: { servers: [
    { name: 'moved', transport: 'http', host: 'new.example.test', enabled: true, adopted: false, changed: true },
    { name: 'off', transport: 'stdio', executable: 'node', enabled: false, adopted: false, changed: false },
    { name: 'taken', transport: 'stdio', executable: 'node', enabled: true, adopted: false, changed: false },
  ] } });
  render(<McpSettings />);
  const moved = await screen.findByRole('switch', { name: 'Use moved from Pi' });
  expect(moved).not.toBeChecked();
  expect(screen.getByText(/Its setup changed in Pi/)).toBeInTheDocument();
  expect(screen.getByText('Turned off in Pi.')).toBeInTheDocument();
  expect(screen.getByText('Another server already uses this name.')).toBeInTheDocument();
  expect(screen.getByRole('switch', { name: 'Use off from Pi' })).toBeDisabled();
  expect(screen.getByRole('switch', { name: 'Use taken from Pi' })).toBeDisabled();
  fireEvent.click(moved);
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi/adopt', { project: '/home/u/barme', name: 'moved' }));
});

it('turning off a server added from Pi asks before removing it', async () => {
  engine({ servers: { context7: { name: 'context7', type: 'pi' } }, pi: { servers: [{ name: 'context7', transport: 'stdio', executable: 'node', enabled: true, adopted: true }] } });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use context7 from Pi' }));
  expect(await screen.findByRole('dialog', { name: 'Remove MCP server' })).toBeInTheDocument();
});

// Walk of 17 Dec: every message was at the top of a page several screens long, so a refused "Add server" looked dead.
const after = (later: Element, earlier: Element) => !!(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

it('shows why a server was not added beside the Add server button, and keeps what was typed', async () => {
  engine({});
  const answer = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) throw new Error('Pin the package for npx.');
    return answer(path, body);
  });
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'loose' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.test/mcp' } });
  const button = screen.getByRole('button', { name: 'Add server' });
  fireEvent.click(button);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Pin the package for npx.');
  expect(after(alert, screen.getByRole('textbox', { name: 'Server URL' })) && after(button, alert)).toBe(true);
  expect(scrolled.mock.contexts).toContain(alert);
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('loose');
});

it('asks before removing, and reports a failed check, beside the server concerned', async () => {
  engine({ servers: { one: { name: 'one', type: 'http', url: 'https://one.test/mcp' }, two: { name: 'two', type: 'http', url: 'https://two.test/mcp' } } });
  const answer = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'connectors/server/one') throw new Error('Pi could not reach this MCP server in time.');
    return answer(path, body);
  });
  render(<McpSettings />);
  const second = await screen.findByRole('button', { name: 'Inspect two' });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect one' }));
  const alert = await screen.findByRole('alert');
  expect(after(alert, screen.getByRole('button', { name: 'Inspect one' })) && after(second, alert)).toBe(true);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Remove' })[0]).toBeEnabled());
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
  expect(after(second, await screen.findByRole('dialog', { name: 'Remove MCP server' }))).toBe(true);
});

it('says why a server did not start instead of listing no tools', async () => {
  engine({ servers: { demo: { name: 'demo', type: 'stdio', command: 'npx', args: [] } } });
  const answer = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body) => path === 'connectors/server/demo'
    ? { state: 'failed', tools: [], error: 'The server did not start. Run its command in a terminal to see why.' } as never : answer(path, body));
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect demo' }));
  expect(screen.getByText(/The first start of a local server can take a minute or two/)).toBeInTheDocument();
  expect(await screen.findByText(/Failed · The server did not start/)).toBeInTheDocument();
  expect(screen.queryByText('No tools reported.')).toBeNull();
});

it('uses the selected settings project for Pi server discovery', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'state') return { projects: [{ id: 'p1', name: 'First', root: '/first' }, { id: 'p2', name: 'Second', root: '/second' }] } as never;
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'keys') return { keys: [] } as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    return { servers: [] } as never;
  });
  render(<McpSettings project="p2" compact />);
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi?project=%2Fsecond', undefined, undefined, expect.any(AbortSignal)));
  expect(vi.mocked(request).mock.calls.some(([path]) => path === 'connectors/pi?project=%2Ffirst')).toBe(false);
});

it('distinguishes accepted server removal from a failed list refresh', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') {
      if (++reads === 2) throw new Error('Refresh unavailable');
      return { servers: reads === 1 ? { demo: { name: 'demo', type: 'http', url: 'https://example.com' } } : {}, sign_in: {} } as never;
    }
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if ((body as { action?: string })?.action === 'remove') return {} as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  const server = await screen.findByRole('region', { name: 'demo' });
  fireEvent.click(within(server).getByRole('button', { name: 'Remove' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove server' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('accepted the removal, but could not refresh');
  expect(within(server).getByRole('button', { name: 'Remove' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh MCP servers' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'demo' })).toBeNull());
  expect(vi.mocked(request).mock.calls.filter(([, body]) => (body as { action?: string })?.action === 'remove')).toHaveLength(1);
});

it('does not claim a remote server is being checked while sign-in is starting', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { demo: { name: 'demo', type: 'http', url: 'https://example.com' } }, sign_in: {} } as never;
    if ((body as { action?: string })?.action === 'login') return new Promise((resolve) => { finish = resolve; }) as never;
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  const server = await screen.findByRole('region', { name: 'demo' });
  fireEvent.click(within(server).getByRole('button', { name: 'Sign in' }));
  expect(within(server).getByRole('status')).toHaveTextContent('Starting sign-in');
  expect(within(server).queryByText(/Checking/)).toBeNull();
  expect(within(server).queryByText(/downloads/)).toBeNull();
  finish({});
  await waitFor(() => expect(within(server).getByRole('button', { name: 'Sign in' })).toBeEnabled());
});

it('reports a successful Pi server import separately from a failed list refresh', async () => {
  let reads = 0, adopted = false, writes = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') {
      if (++reads === 2) throw new Error('List unavailable');
      return { servers: adopted ? { context7: { name: 'context7', type: 'pi' } } : {}, sign_in: {} } as never;
    }
    if (path === 'connectors/pi/adopt') { adopted = true; writes++; return {} as never; }
    if (path.startsWith('connectors/pi?')) return { servers: [{ name: 'context7', transport: 'stdio', executable: 'node', enabled: true, adopted }] } as never;
    if (path === 'state') return { projects: [{ id: 'p', name: 'Project', root: '/tmp/project' }] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use context7 from Pi' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('context7 was added from Pi, but the server list could not refresh');
  expect(screen.getByRole('switch', { name: 'Use context7 from Pi' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh MCP servers' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use context7 from Pi' })).toBeChecked());
  expect(writes).toBe(1);
});

it('keeps a Pi server import pending across reopening and names its project', async () => {
  let finish!: () => void;
  let adopted = false;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: adopted ? { context7: { name: 'context7', type: 'pi' } } : {}, sign_in: {} } as never;
    if (path === 'connectors/pi/adopt') return new Promise((resolve) => { finish = () => { adopted = true; resolve({}); }; }) as never;
    if (path.startsWith('connectors/pi?')) return { servers: [{ name: 'context7', transport: 'stdio', executable: 'node', enabled: true, adopted }] } as never;
    if (path === 'state') return { projects: [{ id: 'p', name: 'Project one', root: '/tmp/project' }] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use context7 from Pi' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpSettings />);
  expect(await screen.findByRole('switch', { name: 'Use context7 from Pi' })).toBeDisabled();
  expect(screen.getByText('Adding context7 from Pi for Project one…')).toBeInTheDocument();
  await act(async () => { finish(); });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Use context7 from Pi' })).toBeChecked());
  expect(screen.getByText(/Added context7 from Pi for Project one/)).toBeInTheDocument();
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'connectors/pi/adopt')).toHaveLength(1);
});

it('reports an interrupted Pi server import after reopening', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'connectors/pi/adopt') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    if (path.startsWith('connectors/pi?')) return { servers: [{ name: 'context7', transport: 'stdio', executable: 'node', enabled: true, adopted: false }] } as never;
    if (path === 'state') return { projects: [{ id: 'p', name: 'Project one', root: '/tmp/project' }] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  const first = render(<McpSettings />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Use context7 from Pi' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings />);
  await act(async () => { fail(new Error('Connection interrupted')); });
  expect(await screen.findByText(/Could not add context7 from Pi for Project one: Connection interrupted/)).toHaveTextContent('Check the server list before retrying');
});

it('keeps a ready server addition separate from a failed verification read', async () => {
  let reads = 0, writes = 0;
  const servers: Record<string, object> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) { writes++; servers['github-token'] = body as object; return {} as never; }
    if (path === 'connectors') { if (++reads === 2) throw new Error('List unavailable'); return { servers, sign_in: {} } as never; }
    if (path === 'keys') return { keys: [{ name: 'GITHUB_TOKEN' }] } as never;
    if (path === 'state') return { projects: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  const toggle = await screen.findByRole('switch', { name: 'Use GitHub with a token' });
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  expect(await screen.findByRole('alert')).toHaveTextContent('was added, but Tiller could not verify its saved setup');
  expect(toggle).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh MCP servers' }));
  await waitFor(() => expect(toggle).toBeChecked());
  expect(toggle).toBeEnabled();
  expect(writes).toBe(1);
});

it('warns when a saved ready server is missing its key references', async () => {
  engine({ keys: ['GITHUB_TOKEN'], servers: { 'github-token': { name: 'github-token', type: 'http', url: 'https://example.test' } } });
  render(<McpSettings />);
  const row = await screen.findByRole('region', { name: 'GitHub with a token' });
  expect(within(row).getByRole('alert')).toHaveTextContent('missing or different key references');
});


it('does not treat partial key references as a verified ready server or delete it', async () => {
  const catalog = engine({ keys: ['ATLASSIAN_EMAIL', 'BITBUCKET_API_TOKEN'] });
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'connectors' && body) {
      const added = body as Record<string, unknown>;
      catalog.servers[added.name as string] = { ...added, envKeyRefs: { ATLASSIAN_USER_EMAIL: 'ATLASSIAN_EMAIL' } };
      return {} as never;
    }
    if (path === 'connectors') return catalog as never;
    if (path === 'keys') return { keys: [{ name: 'ATLASSIAN_EMAIL' }, { name: 'BITBUCKET_API_TOKEN' }] } as never;
    if (path === 'state') return { projects: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  const row = await screen.findByRole('region', { name: 'Bitbucket with a token' });
  await waitFor(() => expect(within(row).getByRole('switch', { name: 'Use Bitbucket with a token' })).toBeEnabled());
  fireEvent.click(within(row).getByRole('switch', { name: 'Use Bitbucket with a token' }));
  expect(await within(row).findByRole('alert')).toHaveTextContent('missing or different key references');
  expect(vi.mocked(request).mock.calls.some(([, body]) => (body as { action?: string })?.action === 'remove')).toBe(false);
});

it('explains and retries a project-folder read failure for Pi servers', async () => {
  let stateReads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'state') {
      if (++stateReads === 1) throw new Error('Workspace unavailable');
      return { projects: [{ id: 'p', name: 'Project', root: '/tmp/project' }] } as never;
    }
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path.startsWith('connectors/pi?')) return { servers: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load project folders: Workspace unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry Pi server list' }));
  expect(await screen.findByText('Pi has no MCP servers set up for this project.')).toBeInTheDocument();
});

it('reports an unavailable keyring status instead of saying saved keys are missing', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'keys') {
      if (++reads === 1) throw new Error('Keyring unavailable');
      return { keys: [{ name: 'GITHUB_TOKEN' }] } as never;
    }
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings compact />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not check saved keys: Keyring unavailable');
  const ready = screen.getByText('Ready servers');
  expect(ready.closest('details')).not.toHaveAttribute('open');
  const custom = screen.getByText('Add a custom server');
  expect(custom.compareDocumentPosition(ready) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(ready);
  expect(ready.closest('details')).toHaveAttribute('open');
  const row = screen.getByRole('region', { name: 'GitHub with a token' });
  expect(within(row).getByRole('switch', { name: 'Use GitHub with a token' })).toBeDisabled();
  expect(within(row).queryByText(/Save the GitHub/)).toBeNull();
  const draft = within(row).getByLabelText('GitHub personal access token', { selector: 'input' });
  fireEvent.change(draft, { target: { value: 'fixture-key-draft' } });
  expect(within(row).getByText(/Saved status unavailable; retry the key check to save/)).toBeInTheDocument();
  expect(within(row).getByRole('button', { name: 'Save GitHub personal access token' })).toBeDisabled();
  fireEvent.click(within(row).getByRole('button', { name: 'Retry saved keys for GitHub with a token' }));
  await waitFor(() => expect(within(row).getByRole('switch', { name: 'Use GitHub with a token' })).toBeEnabled());
  expect(draft).toHaveValue('fixture-key-draft');
  expect(within(row).getByRole('button', { name: 'Save GitHub personal access token' })).toBeEnabled();
  fireEvent.change(draft, { target: { value: '' } });
});

it('keeps another key draft visible while saved-key status refreshes', async () => {
  let reads = 0, finish!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'keys') {
      if (++reads === 2) return new Promise((resolve) => { finish = resolve; }) as never;
      return { keys: reads > 2 ? [{ name: 'BITBUCKET_API_TOKEN' }] : [] } as never;
    }
    if (path === 'connectors') return { servers: {}, sign_in: {} } as never;
    if (path === 'state') return { projects: [] } as never;
    return { approvals: [] } as never;
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  try {
    const page = render(<McpSettings />);
    let row = await screen.findByRole('region', { name: 'Bitbucket with a token' });
    const email = await within(row).findByLabelText('Atlassian account email', { selector: 'input' });
    fireEvent.change(email, { target: { value: 'unfinished@example.invalid' } });
    fireEvent.change(within(row).getByLabelText('Bitbucket API token', { selector: 'input' }), { target: { value: 'fixture-draft-token' } });
    fireEvent.click(within(row).getByRole('button', { name: 'Save Bitbucket API token' }));
    await waitFor(() => expect(reads).toBe(2));
    expect(email).toHaveValue('unfinished@example.invalid');
    expect(email).toBeEnabled();
    expect(within(row).getByRole('button', { name: 'Save Atlassian account email' })).toBeDisabled();
    expect(within(row).getAllByText(/Checking saved status; you can keep editing/).length).toBeGreaterThan(0);
    fireEvent.change(email, { target: { value: 'edited@example.invalid' } });
    finish({ keys: [{ name: 'BITBUCKET_API_TOKEN' }] });
    await waitFor(() => expect(within(row).getByRole('button', { name: 'Save Atlassian account email' })).toBeEnabled());
    expect(email).toHaveValue('edited@example.invalid');
    page.unmount();
    render(<McpSettings />);
    row = await screen.findByRole('region', { name: 'Bitbucket with a token' });
    const restored = await within(row).findByLabelText('Atlassian account email', { selector: 'input' });
    expect(restored).toHaveValue('edited@example.invalid');
    expect(document.body.innerHTML).not.toContain('fixture-draft-token');
    fireEvent.change(restored, { target: { value: '' } });
  } finally { vi.unstubAllGlobals(); }
});

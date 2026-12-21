import { fireEvent, render, screen, waitFor, within } from './test-render';
import { choose } from './settings-pick';
import { expect, it, vi } from 'vitest';
import { McpSettings } from './mcp-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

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
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/demo', { action: 'tools', project: 'p1', tools: ['read', 'search'] }));
  // Elroy, 18 Dec: no notice said it was saved.
  // Next to the server's own Save button, not at the top of the long page.
  expect(await within(screen.getByRole('region', { name: 'demo' })).findByRole('status')).toHaveTextContent('Saved tool access for demo.');
});

type Routes = { servers?: Record<string, object>; keys?: string[]; pi?: object | Error; projects?: object[] };
function engine({ servers = {}, keys = [], pi = new Error('Not found'), projects = [{ id: 'p1', name: 'barme', root: '/home/u/barme' }] }: Routes) {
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
  expect(request).toHaveBeenCalledWith('connectors/pi?project=%2Fhome%2Fu%2Fbarme');
  fireEvent.click(toggle);
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi/adopt', { project: '/home/u/barme', name: 'context7' }));
});

it('shows no Pi list on a build without the route', async () => {
  engine({});
  render(<McpSettings />);
  await screen.findByRole('switch', { name: 'Use Slack' });
  expect(screen.queryByRole('heading', { name: 'From Pi' })).toBeNull();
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
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/pi?project=%2Fsecond'));
  expect(request).not.toHaveBeenCalledWith('connectors/pi?project=%2Ffirst');
});

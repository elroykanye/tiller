import { fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolsConnections } from './tools-connections';
import { request } from '../../lib/runner';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));

beforeEach(() => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { atlas: { name: 'atlas', type: 'http', url: 'https://example.test' } }, defaults: { atlas: ['read'] }, projects: { p1: { atlas: ['search'] } }, sign_in: {} } as never;
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    if (path === 'integrations') return { github: { available: true, connected: false } } as never;
    if (path === 'connectors/scripts') return { scripts: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if (path === 'state') return { projects: [], chats: [] } as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    return {} as never;
  });
});
afterEach(() => vi.unstubAllGlobals());

it('shows real general access and lets a project return to its inherited default', async () => {
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  expect(within(row).getByText(/1 tool in general defaults/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(within(row).getByText(/Project override.*1 tool/)).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Use general default' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'inherit_tools', project: 'p1' }));
});

it('inspects actual tools before saving a general selection', async () => {
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'default_tools', tools: ['read', 'search'] }));
});

it('lets one project disable a script while keeping general approval defaults', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  expect(within(row).getByText(/General default: Requests approval/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(within(row).getByText(/Uses general default: Requests approval/)).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Disable for project' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/scripts/atlassian/access', { action: 'project', project: 'p1', enabled: false }));
});

it('does not pull open setup panels back into view on a settings refresh', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const view = render(<ToolsConnections {...props} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Add or manage MCP servers' }));
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.click(screen.getByRole('button', { name: 'Manage connectors and keys' }));
  scroll.mockClear();
  view.rerender(<ToolsConnections {...props} />);
  expect(scroll.mock.contexts.filter((node) => (node as Element)?.classList?.contains('c-tools-details'))).toHaveLength(0);
});

it('takes you back to connector setup when it is already open', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Manage connectors and keys' }));
  await screen.findByText('Service sign-ins');
  scroll.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(scroll).toHaveBeenCalledWith({ block: 'start' });
});

it('updates the summary when an MCP server is added from setup', async () => {
  const servers: Record<string, object> = {};
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors' && body) { const server = body as { name: string }; servers[server.name] = { ...server, type: 'http' }; return {} as never; }
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  await screen.findByText('No MCP servers added yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Add or manage MCP servers' }));
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.click(screen.getByText('Add a custom server'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'example' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.invalid/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  expect(await screen.findByText('Added example. Choose its tools above to use it.')).toBeInTheDocument();
  expect(await screen.findByRole('group', { name: 'example' })).toBeInTheDocument();
  expect(screen.queryByText('No MCP servers added yet.')).not.toBeInTheDocument();
});

it('updates the connector summary after saving details and does not claim a connection was verified', async () => {
  const names: string[] = [];
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'keys') return { keys: names.map((name) => ({ name })) } as never;
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    return original(path, body, ...rest);
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { names.push(url.split('/').pop()!); return new Response('{}', { status: 200 }); }));
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  fireEvent.click(within(row).getByRole('button', { name: 'Set up connector' }));
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  for (const label of ['Site address', 'Account email', 'API token']) fireEvent.change(within(form).getByLabelText(label, { selector: 'input' }), { target: { value: 'test' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(within(row).getByText(/Details saved; connection not checked/)).toBeInTheDocument());
});

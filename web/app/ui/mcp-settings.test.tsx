import { fireEvent, render, screen, waitFor } from './test-render';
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
});

it('fills the official Slack server details from the preset', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path === 'connectors' ? { servers: {}, sign_in: {} } as never : { approvals: [] } as never);
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
  choose('Provider', 'Slack');
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('slack');
  expect(screen.getByRole('textbox', { name: 'Server URL' })).toHaveValue('https://mcp.slack.com/mcp');
});

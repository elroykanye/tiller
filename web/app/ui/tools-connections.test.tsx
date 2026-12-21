import { fireEvent, render, screen, waitFor, within } from './test-render';
import { beforeEach, expect, it, vi } from 'vitest';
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

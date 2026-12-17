// Variables for an added local server (decided 16 Dec): typed here, kept by the keyring, given to that server alone.
import { fireEvent, render, screen, waitFor, within } from './test-render';
import { beforeEach, expect, it, vi } from 'vitest';
import { McpSettings } from './mcp-settings';
import { variableProblem } from './mcp-variables';
import { choose } from './settings-pick';
import table from '../../../tests/fixtures/mcp-variable-names.json';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

type Saved = { name: string; type: string; command?: string; variables?: Record<string, string | null>; variableProblem?: string };
let servers: Record<string, Saved>; let refuse: string | null;
beforeEach(() => {
  servers = {}; refuse = null;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    const b = body as { name: string; values?: { name: string; value: string; secret: boolean }[]; action?: string; variable: string; value: string; secret: boolean } | undefined;
    if (b && refuse) throw new Error(refuse);
    if (path === 'connectors' && b) { servers = { ...servers, [b.name]: { name: b.name, type: 'stdio', command: 'x', variables: Object.fromEntries((b.values ?? []).map((v) => [v.name, v.secret ? null : v.value])) } }; return {} as never; }
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if (path === 'state') return { projects: [] } as never;
    return {} as never;
  });
});
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const local = async () => {
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  choose('Transport', 'Local executable');
  type('Name', 'images'); type('Executable', '/usr/bin/example');
  fireEvent.click(screen.getByRole('switch', { name: 'I trust this executable' }));
};
const addButton = () => screen.getByRole('button', { name: 'Add server' });

it('judges names like the engine does', () => {
  for (const name of table.allowed) expect(variableProblem(name), name).toBeNull();
  for (const [name, reason] of Object.entries(table.refused)) expect(variableProblem(name), JSON.stringify(name)).toBe(reason);
});

it('adds a server with its variables, and the page then holds names only', async () => {
  await local();
  press('Add variable'); type('Variable 1 name', 'API_TOKEN'); type('Variable 1 value', 'fixture-secret');
  expect(screen.getByLabelText('Variable 1 value', { selector: 'input' })).toHaveAttribute('type', 'password');
  press('Add variable'); type('Variable 2 name', 'PORT'); type('Variable 2 value', '3000');
  fireEvent.click(screen.getByRole('switch', { name: 'Variable 2 is secret' }));
  expect(screen.getByLabelText('Variable 2 value', { selector: 'input' })).toHaveAttribute('type', 'text');
  expect(screen.getByText('Stored and shown as plain text.')).toBeInTheDocument();
  press('Add server');
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors', { name: 'images', type: 'stdio', command: '/usr/bin/example', args: [], trusted: true,
    values: [{ name: 'API_TOKEN', value: 'fixture-secret', secret: true }, { name: 'PORT', value: '3000', secret: false }] }));
  const card = await screen.findByRole('region', { name: 'images' });
  const list = within(card).getByRole('list', { name: 'Variables of images' });
  expect(list).toHaveTextContent('API_TOKEN'); expect(list).toHaveTextContent('Kept in your keyring'); expect(list).toHaveTextContent('3000');
  expect(document.body.innerHTML).not.toContain('fixture-secret');
  expect(screen.queryByLabelText('Variable 1 name', { selector: 'input' })).toBeNull();
});

it('says on the row why a name is refused, and does not add until it is right', async () => {
  await local();
  press('Add variable'); type('Variable 1 name', 'LD_PRELOAD'); type('Variable 1 value', 'x');
  expect(screen.getByText('This name changes how programs load.')).toBeInTheDocument();
  expect(addButton()).toBeDisabled();
  type('Variable 1 name', 'TOKEN'); expect(addButton()).toBeEnabled();
  press('Add variable'); type('Variable 2 name', 'TOKEN'); type('Variable 2 value', 'y');
  expect(screen.getByText('This name is already above.')).toBeInTheDocument(); expect(addButton()).toBeDisabled();
  press('Remove variable 2'); expect(addButton()).toBeEnabled();
  type('Variable 1 value', ''); expect(addButton()).toBeDisabled();
});

it('says that a provider’s key name gets its own copy', async () => {
  await local();
  press('Add variable'); type('Variable 1 name', 'OPENAI_API_KEY');
  expect(screen.getByText('This server gets its own copy. Tiller’s provider key is not used.')).toBeInTheDocument();
  type('Variable 1 name', 'JIRA_API_KEY');
  expect(screen.queryByText(/gets its own copy/)).toBeNull();
});

it('keeps what was typed when the keyring refuses', async () => {
  await local();
  press('Add variable'); type('Variable 1 name', 'TOKEN'); type('Variable 1 value', 'fixture-secret');
  refuse = 'Unlock the system keyring and try again.';
  press('Add server');
  expect(await screen.findByText(refuse)).toBeInTheDocument();
  expect(screen.getByLabelText('Variable 1 value', { selector: 'input' })).toHaveValue('fixture-secret');
});

it('replaces and removes a variable on the card, and shows why a server does not start', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: { TOKEN: null }, variableProblem: 'The value of TOKEN is missing, so this server does not start. Replace it below.' } };
  render(<McpSettings />);
  const card = await screen.findByRole('region', { name: 'images' });
  expect(within(card).getByText(/The value of TOKEN is missing/)).toBeInTheDocument();
  fireEvent.click(within(card).getByRole('button', { name: 'Replace TOKEN' }));
  const field = within(card).getByLabelText('New value of TOKEN', { selector: 'input' });
  expect(field).toHaveAttribute('type', 'password'); expect(field).toHaveValue('');
  fireEvent.change(field, { target: { value: 'fixture-new' } });
  fireEvent.click(within(card).getByRole('button', { name: 'Save TOKEN' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/images', { action: 'set_variable', variable: 'TOKEN', value: 'fixture-new', secret: true }));
  await waitFor(() => expect(within(card).queryByLabelText('New value of TOKEN', { selector: 'input' })).toBeNull());
  expect(document.body.innerHTML).not.toContain('fixture-new');
  const removals = () => vi.mocked(request).mock.calls.filter(([, body]) => (body as { action?: string } | undefined)?.action === 'remove_variable');
  fireEvent.click(within(card).getByRole('button', { name: 'Remove TOKEN' }));
  const question = within(card).getByRole('group', { name: 'Remove TOKEN?' });
  expect(removals()).toHaveLength(0);
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
  expect(within(card).queryByRole('group', { name: 'Remove TOKEN?' })).toBeNull();
  fireEvent.click(within(card).getByRole('button', { name: 'Remove TOKEN' }));
  fireEvent.click(within(within(card).getByRole('group', { name: 'Remove TOKEN?' })).getByRole('button', { name: 'Remove TOKEN' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/images', { action: 'remove_variable', variable: 'TOKEN' }));
});

it('adds a variable to a server that is already there, and keeps what was typed when it is refused', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: { TOKEN: null } }, bare: { name: 'bare', type: 'stdio', command: 'x' }, far: { name: 'far', type: 'http' } };
  render(<McpSettings />);
  const card = await screen.findByRole('region', { name: 'images' });
  expect(screen.getByRole('button', { name: 'Add variable to bare' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Add variable to far' })).toBeNull();
  fireEvent.click(within(card).getByRole('button', { name: 'Add variable to images' }));
  const save = () => within(card).getByRole('button', { name: 'Save variable' });
  expect(save()).toBeDisabled();
  type('New variable value', 'fixture-later');
  expect(screen.getByLabelText('New variable value', { selector: 'input' })).toHaveAttribute('type', 'password');
  type('New variable name', 'TOKEN'); expect(within(card).getByText('This server already has this variable.')).toBeInTheDocument(); expect(save()).toBeDisabled();
  type('New variable name', 'LD_PRELOAD'); expect(within(card).getByText('This name changes how programs load.')).toBeInTheDocument(); expect(save()).toBeDisabled();
  type('New variable name', 'LATER');
  refuse = 'Unlock the system keyring and try again.';
  fireEvent.click(save());
  expect(await within(card).findByText(refuse)).toBeInTheDocument();
  expect(screen.getByLabelText('New variable value', { selector: 'input' })).toHaveValue('fixture-later');
  refuse = null;
  await waitFor(() => expect(save()).toBeEnabled());
  fireEvent.click(save());
  await waitFor(() => expect(within(card).queryByRole('group', { name: 'New variable for images' })).toBeNull());
  expect(request).toHaveBeenLastCalledWith('connectors');
  expect(request).toHaveBeenCalledWith('connectors/server/images', { action: 'add_variable', variable: 'LATER', value: 'fixture-later', secret: true });
  expect(document.body.innerHTML).not.toContain('fixture-later');
});

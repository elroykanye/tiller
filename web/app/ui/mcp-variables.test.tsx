// Variables for an added local server (decided 16 Dec): typed here, kept by the keyring, given to that server alone.
import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { McpSettings } from './mcp-settings';
import { variableProblem } from './mcp-variables';
import { choose } from './settings-pick';
import table from '../../../tests/fixtures/mcp-variable-names.json';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
import { resetSetupDraftsForTests } from './setup-draft';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';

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
afterEach(() => { resetSetupDraftsForTests(); resetTrackedSettingsSavesForTests(); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const local = async () => {
  render(<McpSettings />);
  await screen.findByRole('region', { name: 'MCP servers' });
  const discard = screen.queryByRole('button', { name: 'Discard server draft' });
  if (discard) fireEvent.click(discard);
  choose('Transport', 'Local executable');
  type('Name', 'images'); type('Executable', '/usr/bin/example');
  fireEvent.click(screen.getByRole('switch', { name: 'I trust this executable' }));
};
const addButton = () => screen.getByRole('button', { name: 'Add server' });

it('judges names like the engine does', () => {
  for (const name of table.allowed) expect(variableProblem(name), name).toBeNull();
  for (const [name, reason] of Object.entries(table.refused)) expect(variableProblem(name), JSON.stringify(name)).toBe(reason);
});

it('preserves a new variable draft and its in-flight save across reopening', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: {} } };
  const original = vi.mocked(request).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/server/images' && (body as { action?: string })?.action === 'add_variable') return new Promise((resolve) => {
      finish = () => { servers.images.variables = { API_TOKEN: null }; resolve({}); };
    }) as never;
    return original(path, body, ...rest);
  });
  const first = render(<McpSettings />);
  let card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Add variable to images' }));
  type('New variable name', 'API_TOKEN'); type('New variable value', 'fixture-draft');
  first.unmount();
  const second = render(<McpSettings />);
  card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Resume variable to images' }));
  expect(within(card).getByLabelText('New variable value', { selector: 'input' })).toHaveValue('fixture-draft');
  fireEvent.click(within(card).getByRole('button', { name: 'Save variable' }));
  await waitFor(() => expect(finish).toBeDefined());
  // The server can persist the variable before the response reaches the page.
  servers.images.variables = { API_TOKEN: null };
  second.unmount(); render(<McpSettings />);
  card = await screen.findByRole('region', { name: 'images' });
  expect(within(card).getByRole('status')).toHaveTextContent('Saving variable change for images');
  expect(within(card).getByRole('button', { name: 'Resume variable to images' })).toBeDisabled();
  await act(async () => { finish(); });
  expect(await within(card).findByText('API_TOKEN')).toBeInTheDocument();
  await waitFor(() => expect(within(card).getByRole('button', { name: 'Add variable to images' })).toBeEnabled());
  expect(document.body.innerHTML).not.toContain('fixture-draft');
  expect(vi.mocked(request).mock.calls.filter(([path, body]) => path === 'connectors/server/images' && (body as { action?: string })?.action === 'add_variable')).toHaveLength(1);
});

it('explains why an open removal confirmation must wait for another server change', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: {} } };
  const original = vi.mocked(request).getMockImplementation()!;
  let finish!: () => void;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/server/images' && (body as { action?: string })?.action === 'add_variable') return new Promise((resolve) => {
      finish = () => { servers.images.variables = { API_TOKEN: null }; resolve({}); };
    }) as never;
    return original(path, body, ...rest);
  });
  const first = render(<McpSettings />);
  const firstCard = await within(first.container).findByRole('region', { name: 'images' });
  fireEvent.click(within(firstCard).getByRole('button', { name: 'Remove' }));
  const confirmation = within(firstCard).getByRole('dialog', { name: 'Remove MCP server' });
  const second = render(<McpSettings />);
  const secondCard = await within(second.container).findByRole('region', { name: 'images' });
  fireEvent.click(within(secondCard).getByRole('button', { name: 'Add variable to images' }));
  fireEvent.change(within(secondCard).getByLabelText('New variable name', { selector: 'input' }), { target: { value: 'API_TOKEN' } });
  fireEvent.change(within(secondCard).getByLabelText('New variable value', { selector: 'input' }), { target: { value: 'fixture' } });
  fireEvent.click(within(secondCard).getByRole('button', { name: 'Save variable' }));
  await waitFor(() => expect(finish).toBeDefined());
  expect(within(confirmation).getByRole('button', { name: 'Remove server' })).toBeDisabled();
  expect(within(confirmation).getByRole('status')).toHaveTextContent('Wait for the current server change');
  await act(async () => { finish(); });
  await waitFor(() => expect(within(confirmation).getByRole('button', { name: 'Remove server' })).toBeEnabled());
});

it('keeps a replacement value masked and resumable after reopening', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: { TOKEN: null } } };
  const first = render(<McpSettings />);
  let card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Replace TOKEN' }));
  fireEvent.change(within(card).getByLabelText('New value of TOKEN', { selector: 'input' }), { target: { value: 'fixture-replacement' } });
  first.unmount(); render(<McpSettings />);
  card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Resume TOKEN' }));
  const input = within(card).getByLabelText('New value of TOKEN', { selector: 'input' });
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toHaveValue('fixture-replacement');
  fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
  expect(within(card).getByRole('button', { name: 'Replace TOKEN' })).toBeEnabled();
});

it('shows a failed variable save after reopening and preserves its draft', async () => {
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: {} } };
  const original = vi.mocked(request).getMockImplementation()!;
  let fail!: (error: Error) => void;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/server/images' && (body as { action?: string })?.action === 'add_variable') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return original(path, body, ...rest);
  });
  const first = render(<McpSettings />);
  let card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Add variable to images' }));
  type('New variable name', 'API_TOKEN'); type('New variable value', 'fixture-draft');
  fireEvent.click(within(card).getByRole('button', { name: 'Save variable' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpSettings />);
  card = await screen.findByRole('region', { name: 'images' });
  await act(async () => { fail(new Error('Keyring unavailable')); });
  expect(await within(card).findByRole('alert')).toHaveTextContent('Keyring unavailable');
  await waitFor(() => expect(within(card).getByRole('button', { name: 'Resume variable to images' })).toBeEnabled());
  fireEvent.click(within(card).getByRole('button', { name: 'Resume variable to images' }));
  expect(within(card).getByLabelText('New variable value', { selector: 'input' })).toHaveValue('fixture-draft');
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
  expect(await screen.findByText(/Unlock the system keyring and try again/)).toBeInTheDocument();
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
  expect(await within(card).findByText(/Unlock the system keyring and try again/)).toBeInTheDocument();
  expect(screen.getByLabelText('New variable value', { selector: 'input' })).toHaveValue('fixture-later');
  refuse = null;
  await waitFor(() => expect(save()).toBeEnabled());
  fireEvent.click(save());
  await waitFor(() => expect(within(card).queryByRole('group', { name: 'New variable for images' })).toBeNull());
  expect(request).toHaveBeenLastCalledWith('connectors', undefined, undefined, expect.any(AbortSignal));
  expect(request).toHaveBeenCalledWith('connectors/server/images', { action: 'add_variable', variable: 'LATER', value: 'fixture-later', secret: true });
  expect(document.body.innerHTML).not.toContain('fixture-later');
});

it('reports a saved variable separately from a failed refresh and clears the secret', async () => {
  let reads = 0, writes = 0;
  servers = { images: { name: 'images', type: 'stdio', command: 'x', variables: { TOKEN: null } } };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') {
      if (++reads === 2) throw new Error('List unavailable');
      return { servers, sign_in: {} } as never;
    }
    if ((body as { action?: string })?.action === 'set_variable') { writes++; return {} as never; }
    if (path === 'state') return { projects: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    return { approvals: [] } as never;
  });
  render(<McpSettings />);
  const card = await screen.findByRole('region', { name: 'images' });
  fireEvent.click(within(card).getByRole('button', { name: 'Replace TOKEN' }));
  fireEvent.change(within(card).getByLabelText('New value of TOKEN', { selector: 'input' }), { target: { value: 'fixture-replacement-unique' } });
  fireEvent.click(within(card).getByRole('button', { name: 'Save TOKEN' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('variable change was saved, but the server list could not refresh');
  await waitFor(() => expect(within(card).queryByLabelText('New value of TOKEN', { selector: 'input' })).toBeNull());
  expect(within(card).getByRole('button', { name: 'Replace TOKEN' })).toBeDisabled();
  expect(document.body.innerHTML).not.toContain('fixture-replacement-unique');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh MCP servers' }));
  await waitFor(() => expect(within(card).getByRole('button', { name: 'Replace TOKEN' })).toBeEnabled());
  expect(writes).toBe(1);
});

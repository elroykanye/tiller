import { fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReadyConnectors } from './ready-connectors';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

const PLACEHOLDER = 'placeholder-value-for-tests';
let keys: { name: string; usedBy: string[] }[] = [];
let scripts: { name: string; command: string; keys: string[]; unavailable?: string; builtin?: boolean }[] = [];
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  const name = decodeURIComponent(String(_url).split('/').pop() ?? '');
  if (init?.method === 'PUT') keys = [...keys, { name, usedBy: [] }];
  return new Response(JSON.stringify({ name, stored: true }), { status: 200 });
});

beforeEach(() => {
  keys = []; scripts = [];
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'keys') return { keys } as never;
    if (path === 'connectors/scripts') return { scripts } as never;
    return {} as never;
  });
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

it('offers Jira and Confluence as a ready connector with its three keys, none saved yet', async () => {
  render(<ReadyConnectors />);
  const card = await screen.findByRole('group', { name: 'Jira and Confluence' });
  expect(within(card).getByText(/cheaper and faster than the Atlassian MCP server/i)).toBeInTheDocument();
  for (const label of ['Site address', 'Account email', 'API token']) {
    expect(within(card).getByLabelText(label, { selector: 'input' })).toBeInTheDocument();
  }
  expect(within(card).getAllByText('Not saved')).toHaveLength(3);
  expect(within(card).getByLabelText('API token', { selector: 'input' })).toHaveAttribute('type', 'password');
});

it('stores a key through the keyring route, clears the field, and never shows the value again', async () => {
  render(<ReadyConnectors />);
  const card = await screen.findByRole('group', { name: 'Jira and Confluence' });
  fireEvent.change(within(card).getByLabelText('API token', { selector: 'input' }), { target: { value: PLACEHOLDER } });
  fireEvent.click(within(card).getByRole('button', { name: 'Save API token' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/keys/ATLASSIAN_API_TOKEN', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ value: PLACEHOLDER }) })));
  await waitFor(() => expect(within(card).getByLabelText('API token', { selector: 'input' })).toHaveValue(''));
  expect(await within(card).findByText('Saved')).toBeInTheDocument();
  expect(document.body.textContent).not.toContain(PLACEHOLDER);
});

it('says plainly when this Tiller build has not installed the connector yet, and when it has', async () => {
  const { unmount } = render(<ReadyConnectors />);
  expect(await screen.findByText(/This Tiller build does not include the connector yet/)).toBeInTheDocument();
  unmount();
  scripts = [{ name: 'atlassian', command: 'python3 -I atlassian.py', keys: ['ATLASSIAN_SITE', 'ATLASSIAN_EMAIL', 'ATLASSIAN_API_TOKEN'] }];
  keys = [{ name: 'ATLASSIAN_SITE', usedBy: ['atlassian'] }, { name: 'ATLASSIAN_EMAIL', usedBy: ['atlassian'] }, { name: 'ATLASSIAN_API_TOKEN', usedBy: ['atlassian'] }];
  render(<ReadyConnectors />);
  expect(await screen.findByText(/Details saved\. Connection has not been checked/)).toBeInTheDocument();
});

it('gives the reason when the connector cannot run on this computer', async () => {
  scripts = [{ name: 'atlassian', command: '/usr/bin/python3 -I -B -', keys: [], unavailable: 'Needs Python 3 at /usr/bin/python3, which is not installed.' }];
  render(<ReadyConnectors />);
  expect(await screen.findByText(/Needs Python 3/)).toBeInTheDocument();
  expect(screen.queryByText(/Ready\. Lanes/)).not.toBeInTheDocument();
});

it('saves all entered setup details together and clears their inputs', async () => {
  scripts = [{ name: 'atlassian', command: '/usr/bin/true', keys: [], builtin: true }];
  render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.atlassian.net' } });
  fireEvent.change(within(form).getByLabelText('Account email', { selector: 'input' }), { target: { value: 'person@example.test' } });
  fireEvent.change(within(form).getByLabelText('API token', { selector: 'input' }), { target: { value: PLACEHOLDER } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(await within(form).findByRole('status')).toHaveTextContent('Details saved.');
  for (const label of ['Site address', 'Account email', 'API token']) expect(within(form).getByLabelText(label, { selector: 'input' })).toHaveValue('');
});

it('reports partial setup failure without discarding the value that was not saved', async () => {
  scripts = [{ name: 'atlassian', command: '/usr/bin/true', keys: [] }];
  fetchMock.mockImplementationOnce(async () => { keys.push({ name: 'ATLASSIAN_SITE', usedBy: [] }); return new Response('{}', { status: 200 }); });
  fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'Keyring unavailable' }), { status: 503 }));
  render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.atlassian.net' } });
  fireEvent.change(within(form).getByLabelText('Account email', { selector: 'input' }), { target: { value: 'person@example.test' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  expect(await within(form).findByRole('alert')).toHaveTextContent('Saved Site address. Could not save the remaining details: Keyring unavailable');
  expect(within(form).getByLabelText('Site address', { selector: 'input' })).toHaveValue('');
  expect(within(form).getByLabelText('Account email', { selector: 'input' })).toHaveValue('person@example.test');
});

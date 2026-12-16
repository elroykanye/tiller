import { fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReadyConnectors } from './ready-connectors';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

const PLACEHOLDER = 'placeholder-value-for-tests';
let keys: { name: string; usedBy: string[] }[] = [];
let scripts: { name: string; command: string; keys: string[]; unavailable?: string }[] = [];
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
  expect(await screen.findByText(/Ready\. Lanes and chats can use it/)).toBeInTheDocument();
});

it('gives the reason when the connector cannot run on this computer', async () => {
  scripts = [{ name: 'atlassian', command: '/usr/bin/python3 -I -B -', keys: [], unavailable: 'Needs Python 3 at /usr/bin/python3, which is not installed.' }];
  render(<ReadyConnectors />);
  expect(await screen.findByText(/Needs Python 3/)).toBeInTheDocument();
  expect(screen.queryByText(/Ready\. Lanes/)).not.toBeInTheDocument();
});

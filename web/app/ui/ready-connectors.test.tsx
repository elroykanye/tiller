import { fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReadyConnectors } from './ready-connectors';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { resetSetupDraftsForTests } from './setup-draft';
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
afterEach(() => { resetSetupDraftsForTests(); resetTrackedSettingsSavesForTests(); vi.unstubAllGlobals(); });

it('explains a failed connector check and retries it', async () => {
  vi.mocked(request).mockImplementationOnce(async () => { throw new Error('Keyring unavailable'); });
  render(<ReadyConnectors />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not check ready connectors: Keyring unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry ready connectors' }));
  expect(await screen.findByRole('group', { name: 'Jira and Confluence' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('keeps the setup draft but blocks saving when the saved-key check fails', async () => {
  let keyReads = 0, failStatus = true;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'keys') { if (++keyReads >= 2 && failStatus) throw new Error('Keyring status unavailable'); return { keys } as never; }
    if (path === 'connectors/scripts') return { scripts } as never;
    return {} as never;
  });
  fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ error: 'Write interrupted' }), { status: 503 }));
  render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  const token = within(form).getByLabelText('API token', { selector: 'input' });
  fireEvent.change(token, { target: { value: PLACEHOLDER } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  expect(await screen.findByText(/Could not check ready connectors: Keyring status unavailable/)).toBeInTheDocument();
  expect(within(form).getByRole('button', { name: 'Save details' })).toBeDisabled();
  expect(token).toHaveValue(PLACEHOLDER);
  expect(within(form).getAllByText(/Saved status unavailable/)).toHaveLength(3);
  failStatus = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry ready connectors' }));
  await waitFor(() => expect(within(form).getByRole('button', { name: 'Save details' })).toBeEnabled());
  expect(token).toHaveValue(PLACEHOLDER);
});

it('refreshes a save that finishes while the reopened connector page is still loading', async () => {
  let finishSave!: () => void;
  fetchMock.mockImplementationOnce(async () => new Promise<Response>((resolve) => {
    finishSave = () => { keys.push({ name: 'ATLASSIAN_SITE', usedBy: [] }); resolve(new Response('{}')); };
  }));
  const first = render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.atlassian.net' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(finishSave).toBeDefined());
  first.unmount();

  let finishOldRead!: () => void;
  let firstRead = true;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'keys' && firstRead) {
      firstRead = false;
      return new Promise((resolve) => { finishOldRead = () => resolve({ keys: [] } as never); });
    }
    if (path === 'keys') return { keys: [...keys] } as never;
    if (path === 'connectors/scripts') return { scripts } as never;
    return {} as never;
  });
  render(<ReadyConnectors compact />);
  await waitFor(() => expect(finishOldRead).toBeDefined());
  finishSave();
  const reopened = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  expect(within(reopened).getByLabelText('Site address', { selector: 'input' })).toHaveAttribute('placeholder', 'Saved');
  finishOldRead();
  await waitFor(() => expect(within(reopened).getByLabelText('Site address', { selector: 'input' })).toHaveAttribute('placeholder', 'Saved'));
});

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

it('rechecks an individual key after its save response is interrupted', async () => {
  fetchMock.mockImplementationOnce(async () => {
    keys.push({ name: 'ATLASSIAN_API_TOKEN', usedBy: [] });
    throw new Error('Connection interrupted');
  });
  render(<ReadyConnectors />);
  const card = await screen.findByRole('group', { name: 'Jira and Confluence' });
  const field = within(card).getByLabelText('API token', { selector: 'input' });
  fireEvent.change(field, { target: { value: PLACEHOLDER } });
  fireEvent.click(within(card).getByRole('button', { name: 'Save API token' }));
  expect(await within(card).findByRole('alert')).toHaveTextContent('Could not confirm the key change');
  await waitFor(() => expect(field).toHaveAttribute('placeholder', 'Saved; type to replace'));
  expect(field).toHaveValue(PLACEHOLDER);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.change(field, { target: { value: '' } });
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

it('keeps a multi-key setup pending across navigation and blocks overlapping key saves', async () => {
  let finish!: () => void;
  fetchMock.mockImplementationOnce(async () => new Promise<Response>((resolve) => { finish = () => { keys.push({ name: 'ATLASSIAN_SITE', usedBy: [] }); resolve(new Response('{}')); }; }));
  const first = render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.atlassian.net' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  first.unmount();
  const second = render(<ReadyConnectors />);
  const card = await screen.findByRole('group', { name: 'Jira and Confluence' });
  fireEvent.change(within(card).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'newer-draft' } });
  expect(within(card).getByRole('button', { name: 'Save Site address' })).toBeDisabled();
  expect(within(card).getByText('Waiting for another key save…')).toBeInTheDocument();
  fireEvent.change(within(card).getByLabelText('Site address', { selector: 'input' }), { target: { value: '' } });
  finish();
  await waitFor(() => expect(within(card).getByText('Saved')).toBeInTheDocument());
  second.unmount(); render(<ReadyConnectors compact />);
  expect(await screen.findByText('Details saved.')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps an individual key save pending when switching to connector setup', async () => {
  let finish!: () => void;
  fetchMock.mockImplementationOnce(async () => new Promise<Response>((resolve) => { finish = () => { keys.push({ name: 'ATLASSIAN_API_TOKEN', usedBy: [] }); resolve(new Response('{}')); }; }));
  const first = render(<ReadyConnectors />);
  const card = await screen.findByRole('group', { name: 'Jira and Confluence' });
  fireEvent.change(within(card).getByLabelText('API token', { selector: 'input' }), { target: { value: PLACEHOLDER } });
  fireEvent.click(within(card).getByRole('button', { name: 'Save API token' }));
  first.unmount(); render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  expect(within(form).getByRole('status')).toHaveTextContent('Waiting for another key save');
  expect(within(form).getByLabelText('API token', { selector: 'input' })).toBeDisabled();
  finish();
  await waitFor(() => expect(within(form).getByLabelText('API token', { selector: 'input' })).toBeEnabled());
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('keeps an unsaved setup in memory when settings closes and reopens', async () => {
  const first = render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('API token', { selector: 'input' }), { target: { value: PLACEHOLDER } });
  first.unmount();
  render(<ReadyConnectors compact />);
  const reopened = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  expect(within(reopened).getByLabelText('API token', { selector: 'input' })).toHaveValue(PLACEHOLDER);
  expect(localStorage.getItem('ATLASSIAN_API_TOKEN')).toBeNull();
  fireEvent.click(within(reopened).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(within(reopened).getByLabelText('API token', { selector: 'input' })).toHaveValue(''));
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
  expect(await within(form).findByRole('alert')).toHaveTextContent('Saved Site address. Could not confirm the remaining details: Keyring unavailable');
  expect(within(form).getByLabelText('Site address', { selector: 'input' })).toHaveValue('');
  expect(within(form).getByLabelText('Account email', { selector: 'input' })).toHaveValue('person@example.test');
});

it('preserves partial-save details and the failed draft after reopening', async () => {
  let fail!: () => void;
  fetchMock.mockImplementationOnce(async () => { keys.push({ name: 'ATLASSIAN_SITE', usedBy: [] }); return new Response('{}'); });
  fetchMock.mockImplementationOnce(async () => new Promise<Response>((resolve) => { fail = () => resolve(new Response(JSON.stringify({ error: 'Keyring unavailable' }), { status: 503 })); }));
  const first = render(<ReadyConnectors compact />);
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.atlassian.net' } });
  fireEvent.change(within(form).getByLabelText('Account email', { selector: 'input' }), { target: { value: 'person@example.test' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<ReadyConnectors compact />);
  const reopened = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  expect(within(reopened).getByRole('status')).toHaveTextContent('Saving details');
  fail();
  expect(await within(reopened).findByRole('alert')).toHaveTextContent('Saved Site address. Could not confirm the remaining details: Keyring unavailable');
  expect(within(reopened).getByLabelText('Site address', { selector: 'input' })).toHaveValue('');
  expect(within(reopened).getByLabelText('Account email', { selector: 'input' })).toHaveValue('person@example.test');
  fireEvent.change(within(reopened).getByLabelText('Account email', { selector: 'input' }), { target: { value: '' } });
});

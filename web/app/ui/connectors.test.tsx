// Connectors (TILLER-SPEC-0.1.0 section 6, row 6). Every shape below is the engine's own:
// - accounts: GET /api/integrations, tokens kept in the system keyring;
// - script connectors: GET/POST /api/connectors/scripts -> {scripts:[{name,command,keys}]}, DELETE …/{name} -> {name,deleted}
//   (crates/server/src/script_connectors.rs:13-38; Script is {name,command,keys}, crates/connectors/src/scripts.rs:13-17);
// - keys: GET /api/keys -> {keys:[{name,usedBy}]}, PUT /api/keys/{name} {value} -> {name,stored}, DELETE -> {name,deleted}
//   (script_connectors.rs:39-81): write-only, so no value ever comes back and none is ever shown;
// - the ticket board: GET /api/integrations/jira/board?jql=&next= -> {issues:[{key,title,status,statusCategory,priority,
//   assignee,url}],next} (crates/integrations/src/jira_board.rs:44,127), or 400 {error} with the reason (lib.rs:237-240).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ConnectorsSection } from './connectors';
import { resetSetupDraftsForTests } from './setup-draft';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { KeyField } from './ready-connectors';

const calls: { url: string; method: string; body?: unknown }[] = [];
function serve(handler: (url: string, method: string, body?: unknown) => unknown) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const sent = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body: sent });
    const body = handler(url, init?.method ?? 'GET', sent);
    return body instanceof Error ? new Response(JSON.stringify({ error: body.message }), { status: 400 }) : new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
  }));
}
afterEach(() => { resetSetupDraftsForTests(); resetTrackedSettingsSavesForTests(); vi.unstubAllGlobals(); });

const off = { available: true, connected: false, pending: false, url: null, error: null };
const all = {
  github: { ...off, connected: true }, slack: off, jira: { ...off, error: 'Token expired' }, gmail: { ...off, available: false },
  calendar: off, linear: off, figma: off, confluence: off, bitbucket: { ...off, connected: true },
};

describe('accounts', () => {
  it('keeps an in-flight service connection visible and locked after reopening', async () => {
    let finish!: () => void;
    let slack: { available: boolean; connected: boolean; pending: boolean; url: string | null; error: string | null } = off;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/integrations/slack' && init?.method === 'POST') return new Promise<Response>((resolve) => {
        finish = () => { slack = { ...off, pending: true, url: 'https://example.test/sign-in' }; resolve(new Response(JSON.stringify({ status: slack }))); };
      });
      if (url === '/api/integrations') return new Response(JSON.stringify({ slack }));
      if (url === '/api/keys') return new Response(JSON.stringify({ keys: [] }));
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts: [] }));
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const first = render(<ConnectorsSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }));
    await waitFor(() => expect(finish).toBeDefined());
    first.unmount(); render(<ConnectorsSection />);
    const region = screen.getByRole('region', { name: 'Services' });
    expect(within(region).getByRole('status')).toHaveTextContent('Updating Slack connection');
    expect(await within(region).findByRole('button', { name: 'Connect Slack' })).toBeDisabled();
    await act(async () => { finish(); });
    expect(await within(region).findByRole('link', { name: 'Continue connecting Slack in your browser' })).toHaveAttribute('href', 'https://example.test/sign-in');
    expect(fetcher.mock.calls.filter(([url, init]) => url === '/api/integrations/slack' && init?.method === 'POST')).toHaveLength(1);
  });

  it('retries a failed service list check without making up a connection state', async () => {
    let checks = 0;
    serve((url) => url === '/api/integrations' ? ++checks === 1 ? new Error('Service unavailable') : { slack: off }
      : url === '/api/connectors/scripts' ? { scripts: [] } : url === '/api/keys' ? { keys: [] } : undefined);
    render(<ConnectorsSection />);
    const region = screen.getByRole('region', { name: 'Services' });
    expect(await within(region).findByRole('alert')).toHaveTextContent('Service unavailable');
    expect(within(region).queryByRole('button', { name: 'Connect Slack' })).toBeNull();
    fireEvent.click(within(region).getByRole('button', { name: 'Retry service status' }));
    expect(await within(region).findByRole('button', { name: 'Connect Slack' })).toBeEnabled();
  });

  it('does not let an older status poll undo a completed cancellation', async () => {
    let checks = 0;
    let finishOld!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/integrations/slack' && init?.method === 'POST') return new Response(JSON.stringify({ status: off }));
      if (url === '/api/integrations') {
        if (++checks === 1) return new Response(JSON.stringify({ slack: { ...off, pending: true } }));
        return new Promise<Response>((resolve) => { finishOld = resolve; });
      }
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts: [] }));
      if (url === '/api/keys') return new Response(JSON.stringify({ keys: [] }));
      return new Response('{}', { status: 404 });
    }));
    vi.useFakeTimers();
    try {
      await act(async () => { render(<ConnectorsSection />); });
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(finishOld).toBeDefined();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
      expect(screen.getByRole('button', { name: 'Connect Slack' })).toBeEnabled();
      await act(async () => { finishOld(new Response(JSON.stringify({ slack: { ...off, pending: true } }))); });
      expect(screen.getByRole('button', { name: 'Connect Slack' })).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('notifies the settings summary when a pending sign-in completes', async () => {
    let checks = 0;
    const onChanged = vi.fn();
    serve((url) => url === '/api/integrations' ? { slack: ++checks === 1 ? { ...off, pending: true } : { ...off, connected: true } }
      : url === '/api/connectors/scripts' ? { scripts: [] } : url === '/api/keys' ? { keys: [] } : undefined);
    vi.useFakeTimers();
    try {
      await act(async () => { render(<ConnectorsSection onChanged={onChanged} />); });
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
      expect(onChanged).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(screen.getByRole('button', { name: 'Disconnect Slack' })).toBeInTheDocument();
      expect(onChanged).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('lists every account the engine reports, in its order, with its state', async () => {
    serve((url) => (url === '/api/integrations' ? all : undefined));
    render(<ConnectorsSection />);
    const list = await screen.findByRole('list', { name: 'Services' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['GitHub', 'Slack', 'Jira', 'Google Calendar', 'Linear', 'Figma', 'Confluence', 'Bitbucket']);
    expect(rows[0]).toHaveTextContent('Connected');
    expect(rows[2]).toHaveTextContent('Token expired');
    expect(rows[7]).toHaveTextContent('Connected');
  });

  it('does not call Jira and Confluence missing, or ask to connect Jira where no button does', async () => {
    const gone = { ...off, available: false };
    serve((url) => (url === '/api/integrations' ? { ...all, slack: gone, jira: gone, confluence: gone } : undefined));
    render(<ConnectorsSection />);
    expect(await screen.findByLabelText('Not available in this build')).toHaveTextContent('Not built in yet: Slack, Gmail. Use them');
    expect(screen.getByText(/This build cannot show a Jira board yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Connect Jira above/)).toBeNull();
  });

  it('puts every service this build cannot connect on one line, not a row each (sweep S9)', async () => {
    serve((url) => (url === '/api/integrations' ? { ...all, slack: { ...off, available: false } } : undefined));
    render(<ConnectorsSection />);
    const line = await screen.findByLabelText('Not available in this build');
    expect(line).toHaveTextContent('Not built in yet: Slack, Gmail. Use them through MCP servers.');
    expect(screen.getAllByText(/Not built in yet/)).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Accounts' })).toBeNull();
  });

  it('connects, follows the sign-in and disconnects through the engine', async () => {
    serve((url) => (url === '/api/integrations' ? all
      : url === '/api/integrations/slack' ? { status: { ...off, pending: true, url: 'https://slack.com/oauth' } }
        : url === '/api/integrations/github' ? { status: off } : undefined));
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    await user.click(await screen.findByRole('button', { name: 'Connect Slack' }));
    expect(calls.find((c) => c.url === '/api/integrations/slack')?.body).toEqual({ action: 'start' });
    expect(await screen.findByRole('link', { name: 'Continue connecting Slack in your browser' })).toHaveAttribute('href', 'https://slack.com/oauth');
    await user.click(screen.getByRole('button', { name: 'Disconnect GitHub' }));
    expect(calls.find((c) => c.url === '/api/integrations/github')?.body).toEqual({ action: 'disconnect' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeInTheDocument());
  });

  it('shows the engine’s reason when the accounts cannot be read', async () => {
    serve(() => new Error('Keyring locked'));
    render(<ConnectorsSection />);
    // Every section now reads the engine, so each shows its own reason; this one is the accounts'.
    expect(await within(screen.getByRole('region', { name: 'Services' })).findByRole('alert')).toHaveTextContent('Keyring locked');
  });
});

describe('your own connectors and keys', () => {
  it('recovers when the script connector list stalls', async () => {
    let stalled = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/connectors/scripts' && stalled) return new Promise<Response>(() => {});
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts: [] }));
      if (url === '/api/integrations') return new Response(JSON.stringify(all));
      if (url === '/api/keys') return new Response(JSON.stringify({ keys: [] }));
      return new Response('{}');
    }));
    vi.useFakeTimers();
    try {
      render(<ConnectorsSection />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      const section = screen.getByRole('region', { name: 'Your script connectors' });
      expect(within(section).getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
      expect(within(section).getByRole('button', { name: 'Add connector' })).toBeDisabled();
      stalled = false;
      fireEvent.click(within(section).getByRole('button', { name: 'Retry connector list' }));
      await act(async () => {});
      expect(within(section).getByText('No script connectors yet.')).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
  it('preserves a generic key draft and blocks another view from saving during its write', async () => {
    let finish!: () => void;
    let keys: { name: string; usedBy: string[] }[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/keys/ATLASSIAN_API_TOKEN' && init?.method === 'PUT') return new Promise<Response>((resolve) => {
        finish = () => { keys = [{ name: 'ATLASSIAN_API_TOKEN', usedBy: [] }]; resolve(new Response('{}')); };
      });
      if (url === '/api/keys') return new Response(JSON.stringify({ keys }));
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts: [] }));
      if (url === '/api/integrations') return new Response('{}');
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const first = render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Keys' });
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/keys', expect.anything()));
    fireEvent.change(within(region).getByRole('textbox', { name: 'Key name' }), { target: { value: 'ATLASSIAN_API_TOKEN' } });
    fireEvent.change(within(region).getByLabelText('Key value', { selector: 'input' }), { target: { value: 'fixture-one' } });
    await waitFor(() => expect(within(region).getByRole('button', { name: 'Save key' })).toBeEnabled());
    first.unmount();
    const second = render(<ConnectorsSection />);
    const reopened = await screen.findByRole('region', { name: 'Keys' });
    expect(within(reopened).getByLabelText('Key value', { selector: 'input' })).toHaveValue('fixture-one');
    await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Save key' })).toBeEnabled());
    fireEvent.click(within(reopened).getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(finish).toBeDefined());
    second.unmount();
    const other = render(<KeyField need={{ name: 'ATLASSIAN_API_TOKEN', label: 'API token', secret: true }} saved={false} onSaved={() => {}} />);
    fireEvent.change(screen.getByLabelText('API token', { selector: 'input' }), { target: { value: 'fixture-two' } });
    expect(screen.getByRole('button', { name: 'Save API token' })).toBeDisabled();
    expect(screen.getByText('Waiting for another key save…')).toBeInTheDocument();
    await act(async () => { finish(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save API token' })).toBeEnabled());
    other.unmount(); render(<ConnectorsSection />);
    const after = await screen.findByRole('region', { name: 'Keys' });
    expect(within(after).getByLabelText('Key value', { selector: 'input' })).toHaveValue('');
    expect(await within(after).findByText('ATLASSIAN_API_TOKEN')).toBeInTheDocument();
    expect(fetcher.mock.calls.filter(([url, init]) => url === '/api/keys/ATLASSIAN_API_TOKEN' && init?.method === 'PUT')).toHaveLength(1);
  });

  it('warns before replacing a key and disables saving when the list cannot be checked', async () => {
    let fail = false;
    serve((url) => url === '/api/integrations' ? all : url === '/api/connectors/scripts' ? { scripts: [] }
      : url === '/api/keys' ? fail ? new Error('Keyring unavailable') : { keys: [{ name: 'MY_KEY', usedBy: [] }] } : undefined);
    const first = render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Keys' });
    await within(region).findByText('MY_KEY');
    fireEvent.change(within(region).getByRole('textbox', { name: 'Key name' }), { target: { value: 'MY_KEY' } });
    fireEvent.change(within(region).getByLabelText('Key value', { selector: 'input' }), { target: { value: 'fixture-value' } });
    expect(within(region).getByText(/Saving replaces its value/)).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Replace key' })).toBeEnabled();
    first.unmount(); fail = true; render(<ConnectorsSection />);
    const reopened = await screen.findByRole('region', { name: 'Keys' });
    expect(await within(reopened).findByRole('alert')).toHaveTextContent('Keyring unavailable');
    expect(within(reopened).getByRole('button', { name: 'Save key' })).toBeDisabled();
    expect(within(reopened).getByLabelText('Key value', { selector: 'input' })).toHaveValue('fixture-value');
    fail = false;
    fireEvent.click(within(reopened).getByRole('button', { name: 'Retry stored keys' }));
    await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Replace key' })).toBeEnabled());
  });
  it('asks before replacing an existing script connector', async () => {
    let scripts = [{ name: 'custom', command: '/usr/bin/old', keys: [] as string[] }];
    serve((url, method, body) => {
      if (url === '/api/integrations') return all;
      if (url === '/api/keys') return { keys: [] };
      if (url === '/api/connectors/scripts' && method === 'POST') { scripts = [body as typeof scripts[0]]; return { scripts }; }
      if (url === '/api/connectors/scripts') return { scripts };
      return undefined;
    });
    render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Your script connectors' });
    await within(region).findByRole('button', { name: 'Remove custom' });
    fireEvent.change(within(region).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom' } });
    fireEvent.change(within(region).getByRole('textbox', { name: 'Command' }), { target: { value: '/usr/bin/new' } });
    fireEvent.click(within(region).getByRole('button', { name: 'Add connector' }));
    const dialog = within(region).getByRole('dialog', { name: 'Replace script connector' });
    expect(dialog).toHaveTextContent('already exists');
    expect(calls.some((call) => call.url === '/api/connectors/scripts' && call.method === 'POST')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace connector' }));
    await waitFor(() => expect(scripts[0].command).toBe('/usr/bin/new'));
    expect(await within(region).findByText('/usr/bin/new')).toBeInTheDocument();
  });

  it('requires a fresh review if another editor changes a replacement draft', async () => {
    serve((url) => url === '/api/integrations' ? all : url === '/api/keys' ? { keys: [] }
      : url === '/api/connectors/scripts' ? { scripts: [{ name: 'custom', command: '/usr/bin/old', keys: [] }] } : undefined);
    const first = render(<ConnectorsSection />);
    const second = render(<ConnectorsSection />);
    const one = await within(first.container).findByRole('region', { name: 'Your script connectors' });
    const two = await within(second.container).findByRole('region', { name: 'Your script connectors' });
    await within(one).findByRole('button', { name: 'Remove custom' });
    await within(two).findByRole('button', { name: 'Remove custom' });
    fireEvent.change(within(one).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom' } });
    fireEvent.change(within(one).getByRole('textbox', { name: 'Command' }), { target: { value: '/usr/bin/first' } });
    fireEvent.click(within(one).getByRole('button', { name: 'Add connector' }));
    const dialog = within(one).getByRole('dialog', { name: 'Replace script connector' });
    expect(within(one).getByRole('textbox', { name: 'Command' })).toHaveAttribute('readonly');
    fireEvent.change(within(two).getByRole('textbox', { name: 'Command' }), { target: { value: '/usr/bin/second' } });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('draft changed elsewhere');
    expect(within(dialog).getByRole('button', { name: 'Replace connector' })).toBeDisabled();
    expect(calls.some((call) => call.url === '/api/connectors/scripts' && call.method === 'POST')).toBe(false);
  });

  it('retries an unavailable script connector list without losing the draft', async () => {
    let reads = 0;
    serve((url) => url === '/api/integrations' ? all : url === '/api/keys' ? { keys: [] }
      : url === '/api/connectors/scripts' ? ++reads <= 2 ? new Error('List unavailable') : { scripts: [] } : undefined);
    render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Your script connectors' });
    expect(await within(region).findByRole('alert')).toHaveTextContent('List unavailable');
    fireEvent.change(within(region).getByRole('textbox', { name: 'Name' }), { target: { value: 'draft' } });
    fireEvent.click(within(region).getByRole('button', { name: 'Retry connector list' }));
    expect(await within(region).findByText('No script connectors yet.')).toBeInTheDocument();
    expect(within(region).getByRole('textbox', { name: 'Name' })).toHaveValue('draft');
  });

  it('preserves a script draft and an in-flight add across reopening', async () => {
    let finish!: () => void;
    let scripts: { name: string; command: string; keys: string[] }[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connectors/scripts' && init?.method === 'POST') return new Promise<Response>((resolve) => {
        finish = () => { scripts = [{ name: 'custom', command: '/usr/bin/true', keys: [] }]; resolve(new Response(JSON.stringify({ scripts }))); };
      });
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts }));
      if (url === '/api/integrations') return new Response('{}');
      if (url === '/api/keys') return new Response(JSON.stringify({ keys: [] }));
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const first = render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Your script connectors' });
    await within(region).findByText('No script connectors yet.');
    fireEvent.change(within(region).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom' } });
    fireEvent.change(within(region).getByRole('textbox', { name: 'Command' }), { target: { value: '/usr/bin/true' } });
    first.unmount();
    const second = render(<ConnectorsSection />);
    const reopened = await screen.findByRole('region', { name: 'Your script connectors' });
    expect(within(reopened).getByRole('textbox', { name: 'Name' })).toHaveValue('custom');
    await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Add connector' })).toBeEnabled());
    fireEvent.click(within(reopened).getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(finish).toBeDefined());
    second.unmount(); render(<ConnectorsSection />);
    const pending = await screen.findByRole('region', { name: 'Your script connectors' });
    expect(within(pending).getByRole('status')).toHaveTextContent('Adding connector custom');
    expect(within(pending).getByRole('button', { name: 'Add connector' })).toBeDisabled();
    await act(async () => { finish(); });
    expect(await within(pending).findByText('Connector change saved.')).toBeInTheDocument();
    expect(within(pending).getByRole('textbox', { name: 'Name' })).toHaveValue('');
    expect(await within(pending).findByRole('button', { name: 'Remove custom' })).toBeEnabled();
    expect(fetcher.mock.calls.filter(([url, init]) => url === '/api/connectors/scripts' && init?.method === 'POST')).toHaveLength(1);
  });

  it('lists the engine’s script connectors, adds one, and removes one', async () => {
    let scripts = [{ name: 'jira', command: '/usr/bin/jira-cli', keys: ['JIRA_TOKEN'] }];
    serve((url, method, body) => {
      if (url === '/api/integrations') return all;
      if (url === '/api/keys') return { keys: [] };
      if (url === '/api/connectors/scripts' && method === 'POST') { scripts = [...scripts, body as typeof scripts[0]]; return { scripts }; }
      if (url === '/api/connectors/scripts') return { scripts };
      if (url === '/api/connectors/scripts/jira' && method === 'DELETE') { scripts = scripts.filter((x) => x.name !== 'jira'); return { name: 'jira', deleted: true }; }
      return undefined;
    });
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Your script connectors' });
    const list = await within(section).findByRole('list', { name: 'Script connectors' });
    expect(within(list).getByRole('listitem')).toHaveTextContent('jira/usr/bin/jira-cliKeys: JIRA_TOKEN');
    await user.type(within(section).getByRole('textbox', { name: 'Name' }), 'slack');
    await user.type(within(section).getByRole('textbox', { name: 'Command' }), '/usr/bin/slack-cli');
    await user.type(within(section).getByRole('textbox', { name: 'Keys it needs' }), 'SLACK_TOKEN, SLACK_TEAM');
    await user.click(within(section).getByRole('button', { name: 'Add connector' }));
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/connectors/scripts')?.body)
      .toEqual({ name: 'slack', command: '/usr/bin/slack-cli', keys: ['SLACK_TOKEN', 'SLACK_TEAM'] });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(within(section).getByRole('textbox', { name: 'Name' })).toHaveValue('');
    await user.click(within(list).getByRole('button', { name: 'Remove jira' }));
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/connectors/scripts/jira')).toBe(false);
    await user.click(within(within(section).getByRole('dialog', { name: 'Remove script connector' })).getByRole('button', { name: 'Remove connector' }));
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/connectors/scripts/jira')).toBe(true);
    await waitFor(() => expect(within(list).getAllByRole('listitem').map((r) => r.textContent)).toEqual([expect.stringContaining('slack')]));
  });

  it('shows the engine’s reason when a script is refused, and keeps what was typed', async () => {
    serve((url, method) => (url === '/api/integrations' ? all : url === '/api/keys' ? { keys: [] }
      : url === '/api/connectors/scripts' && method === 'POST' ? new Error('Key PATH is reserved.') : url === '/api/connectors/scripts' ? { scripts: [] } : undefined));
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Your script connectors' });
    await user.type(within(section).getByRole('textbox', { name: 'Name' }), 'bad');
    await user.type(within(section).getByRole('textbox', { name: 'Command' }), '/usr/bin/true');
    await user.type(within(section).getByRole('textbox', { name: 'Keys it needs' }), 'PATH');
    await user.click(within(section).getByRole('button', { name: 'Add connector' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent('Key PATH is reserved.');
    expect(within(section).getByRole('textbox', { name: 'Name' })).toHaveValue('bad');
  });

  it('keeps both the action error and the list error when recovery also fails', async () => {
    let failed = false;
    serve((url, method) => {
      if (url === '/api/integrations') return all;
      if (url === '/api/keys') return { keys: [] };
      if (url === '/api/connectors/scripts' && method === 'POST') { failed = true; return new Error('Write interrupted'); }
      if (url === '/api/connectors/scripts') return failed ? new Error('List unavailable') : { scripts: [] };
      return undefined;
    });
    render(<ConnectorsSection />);
    const region = await screen.findByRole('region', { name: 'Your script connectors' });
    await within(region).findByText('No script connectors yet.');
    fireEvent.change(within(region).getByRole('textbox', { name: 'Name' }), { target: { value: 'custom' } });
    fireEvent.change(within(region).getByRole('textbox', { name: 'Command' }), { target: { value: '/usr/bin/true' } });
    fireEvent.click(within(region).getByRole('button', { name: 'Add connector' }));
    await waitFor(() => expect(within(region).getAllByRole('alert').map((node) => node.textContent).join(' ')).toContain('Write interrupted'));
    expect(within(region).getAllByRole('alert').map((node) => node.textContent).join(' ')).toContain('List unavailable');
    expect(within(region).getByRole('button', { name: 'Add connector' })).toBeDisabled();
    expect(within(region).getByRole('button', { name: 'Retry connector list' })).toBeEnabled();
  });

  it('keeps a key write-only: saves it, clears the field, lists only names and who uses them', async () => {
    let keys: { name: string; usedBy: string[] }[] = [];
    serve((url, method) => {
      if (url === '/api/integrations') return all;
      if (url === '/api/connectors/scripts') return { scripts: [] };
      if (url === '/api/keys') return { keys };
      if (url === '/api/keys/JIRA_TOKEN' && method === 'PUT') { keys = [{ name: 'JIRA_TOKEN', usedBy: ['jira'] }]; return { name: 'JIRA_TOKEN', stored: true }; }
      if (url === '/api/keys/JIRA_TOKEN' && method === 'DELETE') { keys = []; return { name: 'JIRA_TOKEN', deleted: true }; }
      return undefined;
    });
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Keys' });
    const value = within(section).getByLabelText('Key value', { selector: 'input' });
    expect(value).toHaveAttribute('type', 'password');
    await user.type(within(section).getByRole('textbox', { name: 'Key name' }), 'JIRA_TOKEN');
    await user.type(value, 'secret-fixture-value');
    await user.click(within(section).getByRole('button', { name: 'Save key' }));
    expect(calls.find((c) => c.method === 'PUT')).toEqual({ url: '/api/keys/JIRA_TOKEN', method: 'PUT', body: { value: 'secret-fixture-value' } });
    const list = await within(section).findByRole('list', { name: 'Stored keys' });
    expect(within(list).getByRole('listitem')).toHaveTextContent('JIRA_TOKENUsed by jira');
    expect(value).toHaveValue('');
    expect(document.body.textContent).not.toContain('secret-fixture-value');
    await user.click(within(list).getByRole('button', { name: 'Remove JIRA_TOKEN' }));
    const confirmation = within(section).getByRole('dialog', { name: 'Remove stored key' });
    expect(confirmation).toHaveTextContent('Used by jira');
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/keys/JIRA_TOKEN')).toBe(false);
    await user.click(within(confirmation).getByRole('button', { name: 'Remove key' }));
    expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/keys/JIRA_TOKEN')).toBe(true);
    await waitFor(() => expect(within(section).queryByRole('list', { name: 'Stored keys' })).toBeNull());
  });

  it('says why keys cannot be listed when the keyring is unavailable', async () => {
    serve((url) => (url === '/api/integrations' ? all : url === '/api/connectors/scripts' ? { scripts: [] } : url === '/api/keys' ? new Error('The system keyring is locked.') : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Keys' });
    expect(await within(section).findByRole('alert')).toHaveTextContent('The system keyring is locked.');
  });
});

const issue = (key: string, statusCategory: string, status: string) =>
  ({ key, title: `Fix ${key}`, status, statusCategory, priority: 'High', assignee: 'Elroy', url: `https://x.atlassian.net/browse/${key}` });

describe('a key and the script that uses it', () => {
  it('says which script uses a key as soon as the script is added', async () => {
    let used: string[] = [];
    serve((url, method) => {
      if (url === '/api/integrations') return all;
      if (url === '/api/keys') return { keys: [{ name: 'DEMO_TOKEN', usedBy: used }] };
      if (url === '/api/connectors/scripts') { if (method === 'POST') used = ['demo']; return { scripts: used.map((name) => ({ name, command: '/opt/demo', keys: ['DEMO_TOKEN'] })) }; }
      return undefined;
    });
    render(<ConnectorsSection />);
    expect(await screen.findByText('Not used by a script or server')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'demo');
    await userEvent.type(screen.getByRole('textbox', { name: 'Command' }), '/opt/demo');
    await userEvent.click(screen.getByRole('button', { name: 'Add connector' }));
    expect(await screen.findByText('Used by demo')).toBeInTheDocument();
  });
});

describe('the ticket board', () => {
  it('asks for Jira first while Jira is not connected, and reads no board', async () => {
    serve((url) => (url === '/api/integrations' ? all : url === '/api/connectors/scripts' ? { scripts: [] } : url === '/api/keys' ? { keys: [] } : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Ticket board' });
    expect(section).toHaveTextContent('Jira is not connected, so there is no board to show. Connect Jira above to see your sprint or ticket board here.');
    expect(calls.some((c) => c.url.startsWith('/api/integrations/jira/board'))).toBe(false);
  });

  it('with Jira connected, reads the board for the query, grouped by status category, and pages with next', async () => {
    serve((url) => {
      if (url === '/api/integrations') return { ...all, jira: { ...off, connected: true } };
      if (url === '/api/connectors/scripts') return { scripts: [] };
      if (url === '/api/keys') return { keys: [] };
      if (url === '/api/integrations/jira/board?jql=project%20%3D%20SD') return { issues: [issue('SD-1', 'new', 'To Do'), issue('SD-2', 'indeterminate', 'In Progress')], next: 'c2' };
      if (url === '/api/integrations/jira/board?jql=project%20%3D%20SD&next=c2') return { issues: [issue('SD-3', 'done', 'Done')], next: null };
      return undefined;
    });
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Ticket board' });
    const jql = within(section).getByRole('textbox', { name: 'Board query (JQL)' });
    await user.clear(jql);
    await user.type(jql, 'project = SD');
    await user.click(within(section).getByRole('button', { name: 'Show board' }));
    const todo = await within(section).findByRole('list', { name: 'To do' });
    expect(within(todo).getByRole('link', { name: /SD-1/ })).toHaveAttribute('href', 'https://x.atlassian.net/browse/SD-1');
    expect(within(section).getByRole('list', { name: 'In progress' })).toHaveTextContent('SD-2');
    expect(within(section).queryByRole('list', { name: 'Done' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'More tickets' }));
    expect(await within(section).findByRole('list', { name: 'Done' })).toHaveTextContent('SD-3');
    expect(within(section).getByRole('list', { name: 'To do' })).toHaveTextContent('SD-1');
    expect(within(section).queryByRole('button', { name: 'More tickets' })).toBeNull();
  });

  it('shows the engine’s reason when the board cannot be read', async () => {
    serve((url) => (url === '/api/integrations' ? { ...all, jira: { ...off, connected: true } } : url === '/api/connectors/scripts' ? { scripts: [] } : url === '/api/keys' ? { keys: [] }
      : url.startsWith('/api/integrations/jira/board') ? new Error('No Jira site grants read:jira-work to this connection.') : undefined));
    const user = userEvent.setup();
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Ticket board' });
    await user.click(within(section).getByRole('button', { name: 'Show board' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent('No Jira site grants read:jira-work to this connection.');
  });
});

describe('row layout', () => {
  it('puts each script’s and key’s parts in one spaced text group', async () => {
    serve((url) => (url === '/api/integrations' ? all : url === '/api/connectors/scripts' ? { scripts: [{ name: 'jira', command: '/usr/bin/jira-cli', keys: ['JIRA_TOKEN'] }] }
      : url === '/api/keys' ? { keys: [{ name: 'JIRA_TOKEN', usedBy: ['jira'] }] } : undefined));
    render(<ConnectorsSection />);
    const script = within(await screen.findByRole('list', { name: 'Script connectors' })).getByRole('listitem');
    expect(script.querySelector('.c-conn-item-text')?.children).toHaveLength(3);
    const key = within(await screen.findByRole('list', { name: 'Stored keys' })).getByRole('listitem');
    expect(key.querySelector('.c-conn-item-text')?.children).toHaveLength(2);
  });

  it('lists only your own scripts; the built-in one has its card under Ready connectors', async () => {
    serve((url) => (url === '/api/integrations' ? all : url === '/api/connectors/scripts' ? { scripts: [
      { name: 'atlassian', command: '/usr/bin/python3 -I -B -', keys: ['ATLASSIAN_API_TOKEN'], builtin: true }, { name: 'mine', command: '/opt/mine', keys: [] }] }
      : url === '/api/keys' ? { keys: [] } : undefined));
    render(<ConnectorsSection />);
    expect(within(await screen.findByRole('list', { name: 'Script connectors' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Remove atlassian' })).not.toBeInTheDocument();
    expect(screen.getByText(/not what it downloads or starts by itself/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Jira and Confluence' })).toBeInTheDocument();
  });
});

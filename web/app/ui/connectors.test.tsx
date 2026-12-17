// Connectors (TILLER-SPEC-0.1.0 section 6, row 6). Every shape below is the engine's own:
// - accounts: GET /api/integrations, tokens kept in the system keyring;
// - script connectors: GET/POST /api/connectors/scripts -> {scripts:[{name,command,keys}]}, DELETE …/{name} -> {name,deleted}
//   (crates/server/src/script_connectors.rs:13-38; Script is {name,command,keys}, crates/connectors/src/scripts.rs:13-17);
// - keys: GET /api/keys -> {keys:[{name,usedBy}]}, PUT /api/keys/{name} {value} -> {name,stored}, DELETE -> {name,deleted}
//   (script_connectors.rs:39-81): write-only, so no value ever comes back and none is ever shown;
// - the ticket board: GET /api/integrations/jira/board?jql=&next= -> {issues:[{key,title,status,statusCategory,priority,
//   assignee,url}],next} (crates/integrations/src/jira_board.rs:44,127), or 400 {error} with the reason (lib.rs:237-240).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ConnectorsSection } from './connectors';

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
afterEach(() => vi.unstubAllGlobals());

const off = { available: true, connected: false, pending: false, url: null, error: null };
const all = {
  github: { ...off, connected: true }, slack: off, jira: { ...off, error: 'Token expired' }, gmail: { ...off, available: false },
  calendar: off, linear: off, figma: off, confluence: off, bitbucket: { ...off, connected: true },
};

describe('accounts', () => {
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

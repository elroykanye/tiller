// Connectors (TILLER-SPEC-0.1.0 section 6, row 6). The accounts the engine connects (GET /api/integrations, tokens kept in
// the system keyring) are live; your own script connectors, the keys they take and the ticket board wait for engine
// routes, so they are shown disabled with the reason and never take a key or a query Tiller could not keep or run.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ConnectorsSection } from './connectors';

const calls: { url: string; method: string; body?: unknown }[] = [];
function serve(handler: (url: string) => unknown) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = handler(url);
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
    const list = await screen.findByRole('list', { name: 'Accounts' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['GitHub', 'Slack', 'Jira', 'Gmail', 'Google Calendar', 'Linear', 'Figma', 'Confluence', 'Bitbucket']);
    expect(rows[0]).toHaveTextContent('Connected');
    expect(rows[2]).toHaveTextContent('Token expired');
    expect(rows[3]).toHaveTextContent('Not available in this build');
    expect(within(rows[3]).queryByRole('button')).toBeNull();
    expect(rows[8]).toHaveTextContent('Connected');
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
    expect(await screen.findByRole('alert')).toHaveTextContent('Keyring locked');
  });
});

describe('your own connectors and keys', () => {
  it('shows the script connector form disabled with the reason, so no script is taken that could not run', async () => {
    serve((url) => (url === '/api/integrations' ? all : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Your script connectors' });
    for (const box of within(section).getAllByRole('textbox')) expect(box).toBeDisabled();
    expect(within(section).getByRole('button', { name: 'Add connector' })).toBeDisabled();
    expect(within(section).getByRole('textbox', { name: 'Command' })).toHaveAccessibleDescription(/engine cannot run your own connector scripts yet/);
  });

  it('never takes a key it could not keep: the key field is disabled and says why', async () => {
    serve((url) => (url === '/api/integrations' ? all : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Keys' });
    const value = within(section).getByLabelText('Key value');
    expect(value).toBeDisabled();
    expect(value).toHaveAttribute('type', 'password');
    expect(value).toHaveAccessibleDescription(/engine cannot store a custom key in the system keyring yet/);
  });
});

describe('the ticket board', () => {
  it('asks for Jira first while Jira is not connected', async () => {
    serve((url) => (url === '/api/integrations' ? all : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Ticket board' });
    expect(section).toHaveTextContent('Connect Jira above to see your sprint or ticket board here.');
  });

  it('with Jira connected, shows the board query disabled with the reason until the engine can read it', async () => {
    serve((url) => (url === '/api/integrations' ? { ...all, jira: { ...off, connected: true } } : undefined));
    render(<ConnectorsSection />);
    const section = await screen.findByRole('region', { name: 'Ticket board' });
    const jql = within(section).getByRole('textbox', { name: 'Board query (JQL)' });
    expect(jql).toBeDisabled();
    expect(jql).toHaveAccessibleDescription(/engine reads Jira only to plan a team so far/);
  });
});

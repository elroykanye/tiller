// The side panels that read the engine for the open project: Files, Search, Terminal and Integrations.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FilesPanel, IntegrationsPanel, SearchPanel, TerminalPanel } from './panels';

type Handler = (url: string, init?: RequestInit) => unknown;
const calls: { url: string; method: string; body?: unknown }[] = [];
function serve(handler: Handler) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = handler(url, init);
    return body instanceof Error ? new Response(JSON.stringify({ error: body.message }), { status: 400 }) : new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
  }));
}
afterEach(() => vi.unstubAllGlobals());

describe('Files', () => {
  it('lists the project’s files, narrows them with the filter, and opens one in a file view', async () => {
    serve((url) => url === '/api/projects/p1/files' ? { paths: ['README.md', 'src/app.ts', 'src/lib/util.ts'] }
      : url === '/api/projects/p1/files?path=src%2Fapp.ts' ? { text: 'export const app = 1;\n' } : undefined);
    const user = userEvent.setup();
    render(<FilesPanel project="p1" />);
    const list = await screen.findByRole('list', { name: 'Project files' });
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['README.md', 'src/app.ts', 'src/lib/util.ts']);
    await user.type(screen.getByRole('searchbox', { name: 'Filter files' }), 'src/');
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    await user.click(within(list).getByRole('button', { name: 'src/app.ts' }));
    const view = await screen.findByRole('region', { name: 'src/app.ts' });
    expect(view).toHaveTextContent('export const app = 1;');
    await user.click(screen.getByRole('button', { name: 'Back to files' }));
    expect(screen.getByRole('list', { name: 'Project files' })).toBeInTheDocument();
  });

  it('opens straight on a file it is asked to show', async () => {
    serve((url) => url.startsWith('/api/projects/p1/files?path=') ? { text: 'hello' } : { paths: ['a.txt'] });
    render(<FilesPanel project="p1" open="a.txt" />);
    expect(await screen.findByRole('region', { name: 'a.txt' })).toHaveTextContent('hello');
  });

  it('shows the engine’s reason when the files cannot be read', async () => {
    serve(() => new Error('The project folder is unavailable.'));
    render(<FilesPanel project="p1" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The project folder is unavailable.');
  });
});

describe('Search', () => {
  it('searches file contents with an optional path filter and opens a hit', async () => {
    serve(() => ({ hits: [{ path: 'src/app.ts', line: 3, excerpt: 'const needle = 1' }], limited: false }));
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(<SearchPanel project="p1" onOpen={onOpen} />);
    await user.type(screen.getByRole('searchbox', { name: 'Search file contents' }), 'needle');
    await user.type(screen.getByRole('textbox', { name: 'Filter paths' }), 'ext:ts');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const hit = await screen.findByRole('button', { name: /src\/app\.ts:3/ });
    expect(hit).toHaveTextContent('const needle = 1');
    expect(calls[0].url).toBe('/api/projects/p1/search?query=needle&path=ext%3Ats');
    await user.click(hit);
    expect(onOpen).toHaveBeenCalledWith('src/app.ts', 3);
  });

  it('says when nothing matched, and when the list was cut at 200', async () => {
    serve(() => ({ hits: [], limited: false }));
    const user = userEvent.setup();
    const { unmount } = render(<SearchPanel project="p1" onOpen={() => {}} />);
    await user.type(screen.getByRole('searchbox', { name: 'Search file contents' }), 'zzz{Enter}');
    expect(await screen.findByText('No matches.')).toBeInTheDocument();
    unmount();
    serve(() => ({ hits: [{ path: 'a', line: 1, excerpt: 'x' }], limited: true }));
    render(<SearchPanel project="p1" onOpen={() => {}} />);
    await user.type(screen.getByRole('searchbox', { name: 'Search file contents' }), 'x{Enter}');
    expect(await screen.findByText(/first 200 matches/)).toBeInTheDocument();
  });
});

describe('Terminal', () => {
  it('runs a command in the project folder and shows its output and result', async () => {
    serve((url, init) => url === '/api/projects/p1/terminal' && init?.method === 'POST' ? { success: false, output: 'ls: missing: No such file\n' } : undefined);
    const user = userEvent.setup();
    render(<TerminalPanel project="p1" />);
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'ls missing{Enter}');
    const log = screen.getByRole('log', { name: 'Terminal output' });
    await waitFor(() => expect(log).toHaveTextContent('ls: missing: No such file'));
    expect(log).toHaveTextContent('$ ls missing');
    expect(log).toHaveTextContent('Exited with an error');
    expect(calls[0]).toEqual({ url: '/api/projects/p1/terminal', method: 'POST', body: { command: 'ls missing' } });
    expect(screen.getByRole('textbox', { name: 'Command' })).toHaveValue('');
  });

  it('shows the engine’s refusal in the log', async () => {
    serve(() => new Error('Use the local Tiller UI.'));
    const user = userEvent.setup();
    render(<TerminalPanel project="p1" />);
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'pwd{Enter}');
    expect(await screen.findByText('Use the local Tiller UI.')).toBeInTheDocument();
  });
});

describe('Integrations', () => {
  const status = (over: object = {}) => ({ available: true, connected: false, pending: false, ...over });
  it('lists GitHub, Slack, Jira and Gmail with their state, and connects and disconnects them', async () => {
    let github = status({ connected: true });
    serve((url, init) => {
      if (url === '/api/integrations') return { github, slack: status(), jira: status({ error: 'Token expired' }), gmail: status({ available: false }), linear: status({ available: false }) };
      if (url === '/api/integrations/slack') return { status: status({ pending: true, url: 'https://slack.com/oauth' }) };
      if (url === '/api/integrations/github' && init?.method === 'POST') { github = status(); return { status: github }; }
      return undefined;
    });
    const user = userEvent.setup();
    render(<IntegrationsPanel />);
    const rows = await screen.findAllByRole('group');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['GitHub', 'Slack', 'Jira', 'Gmail']);
    expect(rows[0]).toHaveTextContent('Connected');
    expect(rows[2]).toHaveTextContent('Token expired');
    expect(rows[3]).toHaveTextContent('Not available in this build');
    expect(within(rows[3]).queryByRole('button')).not.toBeInTheDocument();
    await user.click(within(rows[1]).getByRole('button', { name: 'Connect Slack' }));
    expect(calls.find((c) => c.url === '/api/integrations/slack')?.body).toEqual({ action: 'start' });
    expect(await screen.findByRole('link', { name: 'Continue connecting Slack in your browser' })).toHaveAttribute('href', 'https://slack.com/oauth');
    await user.click(within(screen.getByRole('group', { name: 'GitHub' })).getByRole('button', { name: 'Disconnect GitHub' }));
    expect(calls.find((c) => c.url === '/api/integrations/github')?.body).toEqual({ action: 'disconnect' });
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'GitHub' })).getByRole('button', { name: 'Connect GitHub' })).toBeInTheDocument());
  });

  it('shows the engine’s reason when integrations cannot be read', async () => {
    serve(() => new Error('Keyring locked'));
    render(<IntegrationsPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Keyring locked');
  });
});

it('explains an incomplete content scan without claiming no matches overall', async () => {
  serve(() => ({ hits: [], limited: false, incomplete: true }));
  const user = userEvent.setup();
  render(<SearchPanel project="p1" onOpen={() => {}} />);
  await user.type(screen.getByRole('searchbox', { name: 'Search file contents' }), 'needle');
  await user.click(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByText('No matches in the files searched.')).toBeInTheDocument();
  expect(screen.getByText('Some files or folders were not searched. Results may be incomplete.')).toBeInTheDocument();
});

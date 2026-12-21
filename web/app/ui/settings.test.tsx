// Settings in the Calm frame (prototype settings.png): Pi and Tiller groups. Every value shown is read from the local
// runner; a route that fails says so, and a setting with no route says where it lives instead of offering a dead control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CalmSettings, INTRO, KEYS, SETTINGS_GROUPS } from './settings';

const routes: Record<string, unknown> = {
  '/api/settings/pi/models': { gpt: ['gpt-5-codex', 'gpt-5-mini'], claude: ['claude-sonnet', 'claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-sonnet' },
  '/api/settings/pi': { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } },
  '/api/connections': { gpt: true, claude: false, problems: { Claude: 'Sign-in expired' } },
};
const serve = (over: Record<string, unknown> = {}) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const body = { ...routes, ...over }[url];
  return body instanceof Error ? new Response(JSON.stringify({ error: body.message }), { status: 500 })
    : body === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
}));
afterEach(() => vi.unstubAllGlobals());
const open = (section: string) => {
  const user = userEvent.setup();
  render(<CalmSettings theme="light" onTheme={() => {}} initial={section as never} />);
  return user;
};
const body = () => screen.getByRole('tabpanel');

describe('Settings sections', () => {
  it('puts the folders outside a project on its Project overrides page (Elroy, 15 Dec: Pi had no access beside barme)', async () => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'barme', root: '/home/u/barme/workspace', check: '', extra_roots: [] }], chats: [] } });
    open('Project overrides');
    expect(await within(body()).findByRole('heading', { name: 'Folders outside the project' })).toBeInTheDocument();
    expect(await within(body()).findByRole('button', { name: 'Choose a folder' })).toBeInTheDocument();
  });
  it('groups the sections under five short headings, as the prototype groups its nav', () => {
    expect(SETTINGS_GROUPS).toEqual([
      { label: 'Models and access', sections: ['Models', 'Accounts', 'Permissions', 'Phone access'] },
      { label: 'Running Pi', sections: ['Pi launch', 'Compaction and retries', 'Project overrides', 'Diagnostics'] },
      { label: 'Extensions', sections: ['Tools & connections', 'Project resources', 'Packages'] },
      { label: 'Automation', sections: ['Harness', 'Operations', 'Background tasks', 'Schedules'] },
      { label: 'Workspace', sections: ['Appearance', 'Keyboard', 'Gaming mode', 'Workspace backup'] },
    ]);
    expect(SETTINGS_GROUPS.every((g) => g.sections.length <= 4)).toBe(true);
    serve();
    render(<CalmSettings theme="light" onTheme={() => {}} />);
    const tabs = screen.getByRole('tablist', { name: 'Settings sections' });
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(SETTINGS_GROUPS.flatMap((g) => g.sections));
    for (const g of SETTINGS_GROUPS) expect(within(tabs).getByText(g.label)).toBeInTheDocument();
  });

  it('scrolls a long section inside its own body, beside a nav that stays put', () => {
    serve();
    render(<CalmSettings theme="light" onTheme={() => {}} />);
    expect(screen.getByRole('tabpanel').closest('.c-settings')).not.toBeNull();
    expect(screen.getByRole('tabpanel')).toHaveClass('c-settings-body');
  });

  it('moves between sections with the arrow keys', async () => {
    serve();
    const user = open('Models');
    screen.getByRole('tab', { name: 'Models' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Accounts' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Accounts' })).toHaveFocus();
  });
});

describe('Models', () => {
  it('shows each provider default model and the models it offers, read from Pi', async () => {
    serve();
    open('Models');
    const defaults = await within(body()).findByRole('group', { name: 'Pi defaults' });
    expect(defaults).toHaveTextContent('gpt-5-codex');
    expect(defaults).toHaveTextContent('claude-sonnet');
    expect(defaults).toHaveTextContent('2 models');
  });

  it('says one model in the singular (run 4 item 6: "1 models")', async () => {
    serve({ '/api/settings/pi/models': { gpt: ['gpt-5-codex'], claude: ['claude-sonnet', 'claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-sonnet' } });
    open('Models');
    const defaults = await within(body()).findByRole('group', { name: 'Pi defaults' });
    expect(defaults).toHaveTextContent(/ChatGPT.*gpt-5-codex · 1 model/);
    expect(defaults).not.toHaveTextContent('1 models');
    expect(defaults).toHaveTextContent(/Claude.*claude-sonnet · 2 models/);
  });

  it('puts each kind of work on one row, its name then its GPT, Claude and thinking choices (prototype .srow)', async () => {
    serve();
    open('Models');
    const profiles = await within(body()).findByRole('region', { name: 'Model profiles' });
    expect(within(profiles).queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    for (const kind of ['Chat', 'Build', 'Review']) {
      const row = within(profiles).getByRole('group', { name: kind });
      expect([...row.querySelectorAll('input[aria-label]')].map((c) => c.getAttribute('aria-label'))).toEqual([`${kind} ChatGPT model`, `${kind} Claude model`, `${kind} thinking`]);
    }
  });

  it('offers model profiles for chat, build and review', async () => {
    serve();
    open('Models');
    expect(await within(body()).findByLabelText('Build ChatGPT model', { selector: 'input' })).toBeInTheDocument();
    expect(within(body()).getByLabelText('Review Claude model', { selector: 'input' })).toBeInTheDocument();
  });

  it('shows the error when Pi cannot list its models', async () => {
    serve({ '/api/settings/pi/models': new Error('Pi is not installed') });
    open('Models');
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Pi is not installed');
  });
});

describe('Accounts', () => {
  it('shows which subscriptions are signed in, with the reported problem, and offers sign-in for the other', async () => {
    serve();
    open('Accounts');
    const gpt = await within(body()).findByRole('group', { name: 'ChatGPT' });
    expect(gpt).toHaveTextContent('Signed in');
    expect(within(gpt).queryByRole('button')).not.toBeInTheDocument();
    const claude = within(body()).getByRole('group', { name: 'Claude' });
    expect(within(claude).getByRole('button', { name: 'Sign in to Claude' })).toBeEnabled();
    expect(claude).toHaveTextContent('Sign-in expired');
  });

  it('runs Pi’s sign-in from here: a browser link while it waits, then Signed in once it connects', async () => {
    let connected = false;
    const posts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: true, claude: connected }));
      if (url === '/api/connect/Claude' && init?.method === 'POST') { posts.push(url); return new Response(JSON.stringify({ pending: true, url: 'https://claude.ai/oauth/start' })); }
      if (url === '/api/connect/Claude') { connected = true; return new Response(JSON.stringify({ connected: true })); }
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    await user.click(await within(body()).findByRole('button', { name: 'Sign in to Claude' }));
    expect(posts).toEqual(['/api/connect/Claude']);
    expect(await within(body()).findByRole('link', { name: /Continue signing in to Claude/ })).toHaveAttribute('href', 'https://claude.ai/oauth/start');
    expect(within(body()).getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    await waitFor(() => expect(within(body()).getByRole('group', { name: 'Claude' })).toHaveTextContent('Signed in'), { timeout: 3000 });
  });

  it('shows the engine’s reason when sign-in cannot start', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/connections'
      ? new Response(JSON.stringify({ gpt: false, claude: false }))
      : url === '/api/providers' ? new Response(JSON.stringify({ providers: [], problem: null }))
      : init?.method === 'POST' ? new Response(JSON.stringify({ error: 'Pi is not installed' }), { status: 500 }) : new Response('{}', { status: 404 })));
    const user = open('Accounts');
    await user.click(await within(body()).findByRole('button', { name: 'Sign in to ChatGPT' }));
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Pi is not installed');
  });
});

describe('Keyboard and Appearance', () => {
  it('lists the keys the frame and composer answer to', () => {
    serve();
    open('Keyboard');
    for (const k of ['Ctrl K', 'Ctrl N', 'Ctrl ,', 'Ctrl \\', 'Ctrl 1–9', 'Alt ↵', 'Shift Tab', 'Esc']) expect(body()).toHaveTextContent(k);
  });

  it('switches the theme between Light and Dark', async () => {
    serve();
    const onTheme = vi.fn();
    const user = userEvent.setup();
    render(<CalmSettings theme="light" onTheme={onTheme} initial="Appearance" />);
    await user.click(within(body()).getByRole('radio', { name: 'Dark' }));
    expect(onTheme).toHaveBeenCalledWith('dark');
  });
});

describe('every page reads alike (sweep c5363ff)', () => {
  it('opens each section with its name as the heading and one line on what it holds (S3)', () => {
    serve();
    for (const section of SETTINGS_GROUPS.flatMap((g) => g.sections)) {
      const { unmount } = render(<CalmSettings theme="light" onTheme={() => {}} initial={section} />);
      expect(within(screen.getByRole('tabpanel')).getByRole('heading', { level: 2, name: section })).toBeInTheDocument();
      expect(INTRO[section].length).toBeGreaterThan(10);
      expect(screen.getByRole('tabpanel')).toHaveTextContent(INTRO[section]);
      unmount();
    }
  });

  it('says New chat for Ctrl N, as the button it opens says (S13)', () => {
    expect(KEYS.find(([k]) => k === 'Ctrl N')?.[1]).toBe('New chat');
  });

  it('chooses the project once in the page header for project pages, defaulting to the first project (S7)', async () => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'pi-workbench-int' }, { id: 'p2', name: 'other' }], chats: [] } });
    open('Packages');
    const header = within(body()).getByRole('banner');
    expect(await within(header).findByLabelText('Project', { selector: 'input' })).toHaveValue('pi-workbench-int');
    expect(within(body()).getAllByLabelText('Project', { selector: 'input' })).toHaveLength(1);
  });

  it('puts the chat choice first on Schedules, above the 24-hour view (S7)', async () => {
    serve({ '/api/state': { projects: [], chats: [{ id: 'c1', title: 'Fix tests' }] } });
    open('Schedules');
    const chat = await within(body()).findByLabelText('Chat', { selector: 'input' });
    const next = within(body()).getByRole('button', { name: 'Show next 24 hours' });
    expect(chat.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('a section with no controls', () => {
  it('Permissions says where each kind of permission is set, as rows, with no dead controls (S8)', () => {
    serve();
    for (const s of ['Permissions']) {
      const { unmount } = render(<CalmSettings theme="light" onTheme={() => {}} initial={s as never} />);
      expect(within(screen.getByRole('tabpanel')).queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByRole('tabpanel').textContent?.length).toBeGreaterThan(20);
      expect(within(screen.getByRole('tabpanel')).getAllByRole('group').length).toBeGreaterThanOrEqual(3);
      unmount();
    }
  });
});

it('filters settings sections by name', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'mcp');
  expect(screen.getByRole('tab', { name: 'Tools & connections' })).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'Models' })).not.toBeInTheDocument();
});

it('finds a section from the name of a control inside it', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'warming');
  expect(screen.getByRole('tab', { name: 'Compaction and retries' })).toBeInTheDocument();
});

it('says a subscription with no models needs a sign-in, not "0 models"', async () => {
  serve({ '/api/settings/pi/models': { gpt: [], claude: ['claude-sonnet'], default_gpt: '', default_claude: 'claude-sonnet' } });
  open('Models');
  const defaults = await screen.findByRole('group', { name: 'Pi defaults' });
  expect(defaults).toHaveTextContent('No models. Sign in under Accounts.');
  expect(defaults).not.toHaveTextContent('0 models');
});

// Elroy, 16 Dec: other models could not be found from the Models page, and titles read like the text under them.
it('adds other models from the Models page itself, under its own title', async () => {
  serve({ '/api/providers': { providers: [{ id: 'deepseek', name: 'DeepSeek', acceptsKey: true, models: 4, available: 0, keyed: false }], problem: null } });
  open('Models');
  expect(await screen.findByRole('button', { name: 'Add DeepSeek key' })).toBeInTheDocument();
  expect(within(screen.getByRole('tabpanel')).getAllByRole('heading').map((h) => `${h.tagName} ${h.textContent}`))
    .toEqual(['H2 Models', 'H3 Subscriptions', 'H3 Other models', 'H3 Default models']);
});

it.each(['glm', 'deepseek', 'kimi'])('finds the Models page by typing %s', async (word) => {
  serve();
  const user = open('Appearance');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), word);
  expect(screen.getByRole('tab', { name: 'Models' })).toBeInTheDocument();
});

it('draws a section title larger and darker than the text under it', () => {
  const css = readFileSync(join(process.cwd(), 'app/ui/look.css'), 'utf8');
  const rule = (selector: string) => css.split('\n').find((line) => line.startsWith(`${selector} {`)) ?? '';
  const size = (selector: string) => Number(/font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)px/.exec(rule(selector))?.[1]);
  expect(size('.c-spage-h > h2')).toBeGreaterThan(size('.c-ssub'));
  expect(size('.c-ssub')).toBeGreaterThan(size('.c-sfield-name'));
  expect(size('.c-sfield-name')).toBeGreaterThan(size('.c-meta'));
  expect(rule('.c-ssub')).toContain('color: var(--ink);');
  expect(rule('.c-ssub')).not.toContain('uppercase');
});

// Settings in the Calm frame (prototype settings.png): Pi and Tiller groups. Every value shown is read from the local
// runner; a route that fails says so, and a setting with no route says where it lives instead of offering a dead control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmSettings, SETTINGS_GROUPS } from './settings';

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
  it('groups the sections under five short headings, as the prototype groups its nav', () => {
    expect(SETTINGS_GROUPS).toEqual([
      { label: 'Models and access', sections: ['Models', 'Accounts', 'Permissions', 'Phone access'] },
      { label: 'Running Pi', sections: ['Pi launch', 'Compaction and retries', 'Project overrides', 'Diagnostics'] },
      { label: 'Extensions', sections: ['Project resources', 'Packages', 'MCP servers', 'Connectors'] },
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
    expect(await within(body()).findByText('gpt-5-codex')).toBeInTheDocument();
    expect(body()).toHaveTextContent('claude-sonnet');
    expect(body()).toHaveTextContent('2 models');
  });

  it('says one model in the singular (run 4 item 6: "1 models")', async () => {
    serve({ '/api/settings/pi/models': { gpt: ['gpt-5-codex'], claude: ['claude-sonnet', 'claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-sonnet' } });
    open('Models');
    await within(body()).findByText('gpt-5-codex');
    expect(body()).toHaveTextContent('GPT · 1 model');
    expect(body()).not.toHaveTextContent('1 models');
    expect(body()).toHaveTextContent('Claude · 2 models');
  });

  it('puts each kind of work on one row, its name then its GPT, Claude and thinking choices (prototype .srow)', async () => {
    serve();
    open('Models');
    const profiles = await within(body()).findByRole('region', { name: 'Model profiles' });
    expect(within(profiles).queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    for (const kind of ['Chat', 'Build', 'Review']) {
      const row = within(profiles).getByRole('group', { name: kind });
      expect(within(row).getAllByRole('combobox').map((c) => c.getAttribute('aria-label'))).toEqual([`${kind} GPT model`, `${kind} Claude model`, `${kind} thinking`]);
    }
  });

  it('offers model profiles for chat, build and review', async () => {
    serve();
    open('Models');
    expect(await within(body()).findByRole('combobox', { name: 'Build GPT model' })).toBeInTheDocument();
    expect(within(body()).getByRole('combobox', { name: 'Review Claude model' })).toBeInTheDocument();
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
    const gpt = await within(body()).findByRole('group', { name: 'GPT' });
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

describe('a section with no controls', () => {
  it('Permissions says where who-decides is set, with no dead controls', () => {
    serve();
    for (const s of ['Permissions']) {
      const { unmount } = render(<CalmSettings theme="light" onTheme={() => {}} initial={s as never} />);
      expect(within(screen.getByRole('tabpanel')).queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByRole('tabpanel').textContent?.length).toBeGreaterThan(20);
      unmount();
    }
  });
});

it('filters settings sections by name', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'mcp');
  expect(screen.getByRole('tab', { name: 'MCP servers' })).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'Models' })).not.toBeInTheDocument();
});

it('finds a section from the name of a control inside it', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'warming');
  expect(screen.getByRole('tab', { name: 'Compaction and retries' })).toBeInTheDocument();
});

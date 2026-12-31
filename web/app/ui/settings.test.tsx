// Settings in the Calm frame (prototype settings.png): Pi and Tiller groups. Every value shown is read from the local
// runner; a route that fails says so, and a setting with no route says where it lives instead of offering a dead control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CalmSettings, INTRO, KEYS, SETTINGS_GROUPS } from './settings';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';

const routes: Record<string, unknown> = {
  '/api/settings/pi/models': { gpt: ['gpt-5-codex', 'gpt-5-mini'], claude: ['claude-sonnet', 'claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-sonnet' },
  '/api/settings/pi': { settings: { profiles: { chat: { thinking: 'inherit' }, build: { thinking: 'inherit' }, review: { thinking: 'inherit' } } } },
  '/api/connections': { gpt: true, claude: false, problems: { Claude: 'Sign-in expired' } },
  '/api/connect/GPT': {}, '/api/connect/Claude': {},
};
const serve = (over: Record<string, unknown> = {}) => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
  const body = { ...routes, ...over }[url];
  return body instanceof Error ? new Response(JSON.stringify({ error: body.message }), { status: 500 })
    : body === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
}));
afterEach(() => { vi.unstubAllGlobals(); resetTrackedSettingsSavesForTests(); });
const open = (section: string, initialProject?: string) => {
  const user = userEvent.setup();
  render(<CalmSettings theme="light" onTheme={() => {}} initial={section as never} initialProject={initialProject} />);
  return user;
};
const body = () => screen.getByRole('tabpanel');

describe('Settings sections', () => {
  it('recovers the scoped project and chat list after a stalled read', async () => {
    let stalled = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/state') return stalled ? new Promise(() => {}) : new Response(JSON.stringify({ projects: [], chats: [] }));
      return new Response('{}', { status: 404 });
    }));
    vi.useFakeTimers();
    try {
      render(<CalmSettings theme="light" onTheme={() => {}} initial="Packages" />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(within(body()).getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
      stalled = false;
      fireEvent.click(within(body()).getByRole('button', { name: 'Retry loading projects and chats' }));
      await act(async () => {});
      expect(within(body()).getByText(/Add a project first/)).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
  it.each(['Project overrides', 'Project resources', 'Packages', 'Background tasks', 'Schedules'])('shows a retry instead of a false empty state when workspace loading fails on %s', async (section) => {
    let available = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/state') return available
        ? new Response(JSON.stringify({ projects: [], chats: [] }))
        : new Response(JSON.stringify({ error: 'Service unavailable' }), { status: 503 });
      return new Response('{}', { status: 404 });
    }));
    const user = open(section);
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Could not load projects and chats: Service unavailable');
    expect(body()).not.toHaveTextContent('No chats yet.');
    expect(body()).not.toHaveTextContent('Add a project first');
    available = true;
    await user.click(within(body()).getByRole('button', { name: 'Retry loading projects and chats' }));
    expect(await within(body()).findByText(section === 'Background tasks' || section === 'Schedules' ? 'No chats yet.' : 'Add a project first; these settings belong to one project.')).toBeInTheDocument();
  });

  it('keeps general tools available when the project list fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/state') return new Response(JSON.stringify({ error: 'Unavailable' }), { status: 503 });
      if (url === '/api/connectors') return new Response(JSON.stringify({ servers: {} }));
      if (url === '/api/integrations') return new Response('{}');
      if (url === '/api/connectors/scripts') return new Response(JSON.stringify({ scripts: [] }));
      if (url === '/api/keys') return new Response(JSON.stringify({ keys: [] }));
      return new Response('{}', { status: 404 });
    }));
    open('Tools & connections');
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Could not load projects and chats');
    expect(await within(body()).findByRole('button', { name: 'General defaults' })).toBeEnabled();
    expect(within(body()).getByRole('button', { name: 'Project settings' })).toBeDisabled();
    expect(body()).not.toHaveTextContent('Add a project to choose its tools.');
  });
  it.each(['Background tasks', 'Schedules'])('gives a usable empty state for %s when there are no chats', async (section) => {
    serve({ '/api/state': { projects: [], chats: [] } });
    open(section);
    expect(await screen.findByText('No chats yet.')).toBeInTheDocument();
    expect(body()).toHaveTextContent('Start or select a chat');
    expect(body()).not.toHaveTextContent('Choose a chat above');
  });
  it('puts the folders outside a project on its Project overrides page (Elroy, 15 Dec: Pi had no access beside barme)', async () => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'barme', root: '/home/u/barme/workspace', check: '', extra_roots: [] }], chats: [] } });
    open('Project overrides', 'p1');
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

  it('starts a newly selected section at the top without moving the navigation', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmSettings theme="light" onTheme={() => {}} />);
    const navigation = screen.getByRole('tablist', { name: 'Settings sections' }).closest('.c-settings-nav') as HTMLElement;
    navigation.scrollTop = 80;
    screen.getByRole('tabpanel').scrollTop = 250;
    await user.click(screen.getByRole('tab', { name: 'Accounts' }));
    expect(screen.getByRole('tabpanel', { name: 'Accounts' }).scrollTop).toBe(0);
    expect(navigation.scrollTop).toBe(80);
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

  it('keeps late provider rows below the model controls rather than moving them', async () => {
    let finishProviders!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/providers') return await new Promise<Response>((resolve) => { finishProviders = resolve; });
      const value = routes[url];
      return value === undefined ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(value));
    }));
    open('Models');
    const input = await within(body()).findByLabelText('Build thinking', { selector: 'input' });
    expect(screen.getByText('Reading Pi’s providers…')).toBeInTheDocument();
    finishProviders(new Response(JSON.stringify({ providers: [{ id: 'deepseek', name: 'DeepSeek', acceptsKey: true, models: 4, available: 0, keyed: false }], problem: null })));
    await screen.findByRole('button', { name: 'Add DeepSeek key' });
    expect(within(body()).getByLabelText('Build thinking', { selector: 'input' })).toBe(input);
    expect(input.compareDocumentPosition(screen.getByRole('button', { name: 'Add DeepSeek key' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the error when Pi cannot list its models', async () => {
    serve({ '/api/settings/pi/models': new Error('Pi is not installed') });
    open('Models');
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Pi is not installed');
  });
});

it('links runtime settings to project overrides and observed diagnostics without losing a draft', async () => {
  serve({ '/api/settings/pi/runtime': { supported: true, overrides: {} }, '/api/state': { projects: [], chats: [] }, '/api/settings/pi/diagnostics': { tiller_version:'0.2.1', pi_version:'1.4.0', bundled_runtime:true, parked_pi_workers:0, subscriptions:{ gpt:false, claude:false }, last_run_turn:null } });
  const user = open('Compaction and retries');
  const retries = await within(body()).findByRole('textbox', { name:'Maximum retries' });
  await user.type(retries, '3');
  await user.click(within(body()).getByRole('button', { name:'Open project overrides' }));
  expect(within(body()).getByRole('heading', { name:'Project overrides' })).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name:'Compaction and retries' }));
  expect(await within(body()).findByRole('textbox', { name:'Maximum retries' })).toHaveValue('3');
  await user.click(within(body()).getByRole('button', { name:'View settings observed on the last run' }));
  expect(within(body()).getByRole('heading', { name:'Diagnostics' })).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name:'Compaction and retries' }));
  await user.click(await within(body()).findByRole('button', { name:'Discard unsaved changes' }));
});

it('shows automatic compaction defaults and the last observed run status', async () => {
  serve({ '/api/settings/pi/runtime': { supported: true, overrides: {} }, '/api/settings/pi/diagnostics': { tiller_version:'0.2.1', pi_version:'1.4.0', bundled_runtime:true, parked_pi_workers:0, subscriptions:{ gpt:false, claude:false }, last_run_turn:{ observed_at_ms: 1_700_000_000_000, settings:{compaction_enabled:false} } } });
  open('Compaction and retries');
  await waitFor(() => expect(within(body()).getByText(/Automatic compaction is on by default/)).toHaveTextContent('Off. This reflects that run'));
});

describe('Accounts', () => {
  it('shows which subscriptions are signed in, with the reported problem, and offers sign-in for the other', async () => {
    serve();
    open('Accounts');
    const gpt = await within(body()).findByRole('group', { name: 'ChatGPT' });
    expect(gpt).toHaveTextContent('Signed in');
    expect(within(gpt).queryByRole('button')).not.toBeInTheDocument();
    const claude = within(body()).getByRole('group', { name: 'Claude' });
    await waitFor(() => expect(within(claude).getByRole('button', { name: 'Sign in to Claude' })).toBeEnabled());
    expect(claude).toHaveTextContent('Sign-in expired');
  });

  it('runs Pi’s sign-in from here: a browser link while it waits, then Signed in once it connects', async () => {
    let connected = false;
    const posts: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: true, claude: connected }));
      if (url === '/api/connect/Claude' && init?.method === 'POST') { posts.push(url); return new Response(JSON.stringify({ pending: true, url: 'https://claude.ai/oauth/start' })); }
      if (url === '/api/connect/Claude' && posts.length) { connected = true; return new Response(JSON.stringify({ connected: true })); }
      if (url === '/api/connect/Claude' || url === '/api/connect/GPT') return new Response('{}');
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    const signIn = await within(body()).findByRole('button', { name: 'Sign in to Claude' });
    await waitFor(() => expect(signIn).toBeEnabled());
    await user.click(signIn);
    expect(posts).toEqual(['/api/connect/Claude']);
    expect(await within(body()).findByRole('link', { name: /Continue signing in to Claude/ })).toHaveAttribute('href', 'https://claude.ai/oauth/start');
    expect(within(body()).getByRole('button', { name: 'Signing in…' })).toBeDisabled();
    await waitFor(() => expect(within(body()).getByRole('group', { name: 'Claude' })).toHaveTextContent('Signed in'), { timeout: 3000 });
  });

  it('shows the engine’s reason when sign-in cannot start', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/connections'
      ? new Response(JSON.stringify({ gpt: false, claude: false }))
      : url === '/api/providers' ? new Response(JSON.stringify({ providers: [], problem: null }))
      : (url === '/api/connect/GPT' || url === '/api/connect/Claude') && !init?.method ? new Response('{}')
      : init?.method === 'POST' ? new Response(JSON.stringify({ error: 'Pi is not installed' }), { status: 500 }) : new Response('{}', { status: 404 })));
    const user = open('Accounts');
    const signIn = await within(body()).findByRole('button', { name: 'Sign in to ChatGPT' });
    await waitFor(() => expect(signIn).toBeEnabled());
    await user.click(signIn);
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Pi is not installed');
  });

  it('allows another provider while a sign-in is pending and allows stopping the wait', async () => {
    let started = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: false, claude: false }));
      if (url === '/api/connect/GPT' && init?.method === 'POST') { started = true; return new Response(JSON.stringify({ pending: true, url: 'https://example.com/login' })); }
      if (url === '/api/connect/GPT') return new Response(JSON.stringify(started ? { pending: true, url: 'https://example.com/login' } : {}));
      if (url === '/api/connect/Claude') return new Response('{}');
      if (url === '/api/providers') return new Response(JSON.stringify({ providers: [], problem: null }));
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    const signIn = await within(body()).findByRole('button', { name: 'Sign in to ChatGPT' });
    await waitFor(() => expect(signIn).toBeEnabled());
    await user.click(signIn);
    expect(await within(body()).findByRole('button', { name: 'Stop waiting for ChatGPT' })).toBeEnabled();
    expect(within(body()).getByRole('button', { name: 'Sign in to Claude' })).toBeEnabled();
    expect(body()).toHaveTextContent('Stopping the wait does not cancel the sign-in.');
    await user.click(within(body()).getByRole('button', { name: 'Stop waiting for ChatGPT' }));
    expect(within(body()).getByRole('button', { name: 'Sign in to Claude' })).toBeEnabled();
    expect(within(body()).getByRole('button', { name: 'Sign in to ChatGPT' })).toBeDisabled();
    await user.click(within(body()).getByRole('button', { name: 'Check sign-in status' }));
    expect(await within(body()).findByRole('link', { name: /Continue signing in to ChatGPT/ })).toHaveAttribute('href', 'https://example.com/login');
  });

  it('requires a successful status check before starting a sign-in after a failed check', async () => {
    let fail = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: false, claude: false }));
      if (url === '/api/connect/GPT' && fail) throw new Error('offline');
      if (url === '/api/connect/GPT' || url === '/api/connect/Claude') return new Response('{}');
      if (url === '/api/providers') return new Response(JSON.stringify({ providers: [], problem: null }));
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    expect(await within(body()).findByText(/Could not check sign-in status for ChatGPT/)).toBeInTheDocument();
    expect(within(body()).getByRole('button', { name: 'Sign in to ChatGPT' })).toBeDisabled();
    expect(within(body()).getByRole('button', { name: 'Sign in to Claude' })).toBeEnabled();
    fail = false;
    await user.click(within(body()).getByRole('button', { name: 'Check sign-in status' }));
    await waitFor(() => expect(within(body()).getByRole('button', { name: 'Sign in to ChatGPT' })).toBeEnabled());
    expect(within(body()).queryByText(/Could not check sign-in status for ChatGPT/)).not.toBeInTheDocument();
  });

  it('starts Claude while ChatGPT is already awaiting sign-in', async () => {
    let claudeStarts = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: false, claude: false }));
      if (url === '/api/connect/GPT') return new Response(JSON.stringify({ pending: true, url: 'https://example.com/gpt' }));
      if (url === '/api/connect/Claude' && init?.method === 'POST') { claudeStarts++; return new Response(JSON.stringify({ pending: true, url: 'https://example.com/claude' })); }
      if (url === '/api/connect/Claude') return new Response('{}');
      if (url === '/api/providers') return new Response(JSON.stringify({ providers: [], problem: null }));
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    const signIn = await within(body()).findByRole('button', { name: 'Sign in to Claude' });
    await waitFor(() => expect(signIn).toBeEnabled());
    await user.click(signIn);
    expect(await within(body()).findByRole('link', { name: /Continue signing in to Claude/ })).toBeInTheDocument();
    expect(within(body()).getByRole('link', { name: /Continue signing in to ChatGPT/ })).toBeInTheDocument();
    expect(claudeStarts).toBe(1);
  });

  it('restores all in-progress sign-ins and their links after leaving and returning', async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: false, claude: false }));
      if (url === '/api/connect/GPT') return new Response(JSON.stringify({ pending: true, url: 'https://auth.openai.com/fixture' }));
      if (url === '/api/connect/Claude') return new Response(JSON.stringify({ pending: true, url: 'https://claude.ai/fixture' }));
      if (url === '/api/providers') return new Response(JSON.stringify({ providers: [], problem: null }));
      if (url === '/api/settings/pi/models') return new Response(JSON.stringify(routes['/api/settings/pi/models']));
      if (url === '/api/settings/pi') return new Response(JSON.stringify(routes['/api/settings/pi']));
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetcher);
    const user = open('Accounts');
    expect(await within(body()).findByRole('link', { name: /Continue signing in to ChatGPT/ })).toHaveAttribute('href', 'https://auth.openai.com/fixture');
    expect(within(body()).getByRole('group', { name: 'ChatGPT' })).toHaveTextContent('Sign-in in progress.');
    expect(within(body()).getByRole('link', { name: /Continue signing in to Claude/ })).toHaveAttribute('href', 'https://claude.ai/fixture');
    await user.click(screen.getByRole('tab', { name: 'Models' }));
    await user.click(screen.getByRole('tab', { name: 'Accounts' }));
    expect(await within(body()).findByRole('link', { name: /Continue signing in to ChatGPT/ })).toBeInTheDocument();
    expect(within(body()).getByRole('link', { name: /Continue signing in to Claude/ })).toBeInTheDocument();
    expect(fetcher.mock.calls.some(([url, init]) => url.startsWith('/api/connect/') && init?.method === 'POST')).toBe(false);
  });

  it('keeps a sign-in start locked across navigation and recovers the browser link', async () => {
    let finish!: () => void;
    let pending = false;
    let posts = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/connections') return new Response(JSON.stringify({ gpt: false, claude: false }));
      if (url === '/api/connect/GPT' && init?.method === 'POST') { posts++; return new Promise<Response>((resolve) => { finish = () => { pending = true; resolve(new Response(JSON.stringify({ pending: true, url: 'https://auth.openai.com/fixture' }))); }; }); }
      if (url === '/api/connect/GPT') return new Response(JSON.stringify(pending ? { pending: true, url: 'https://auth.openai.com/fixture' } : {}));
      if (url === '/api/connect/Claude') return new Response('{}');
      if (url === '/api/providers') return new Response(JSON.stringify({ providers: [], problem: null }));
      if (url === '/api/settings/pi/models') return new Response(JSON.stringify(routes['/api/settings/pi/models']));
      if (url === '/api/settings/pi') return new Response(JSON.stringify(routes['/api/settings/pi']));
      return new Response('{}', { status: 404 });
    }));
    const user = open('Accounts');
    const signIn = await within(body()).findByRole('button', { name: 'Sign in to ChatGPT' });
    await waitFor(() => expect(signIn).toBeEnabled());
    await user.click(signIn);
    await waitFor(() => expect(finish).toBeDefined());
    await user.click(screen.getByRole('tab', { name: 'Models' }));
    await user.click(screen.getByRole('tab', { name: 'Accounts' }));
    expect(await within(body()).findByRole('button', { name: 'Signing in…' })).toBeDisabled();
    expect(within(body()).getByRole('button', { name: 'Sign in to Claude' })).toBeDisabled();
    finish();
    expect(await within(body()).findByRole('link', { name: /Continue signing in to ChatGPT/ })).toHaveAttribute('href', 'https://auth.openai.com/fixture');
    expect(posts).toBe(1);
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

  it('uses the open project in the page header for project pages', async () => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'pi-workbench-int' }, { id: 'p2', name: 'other' }], chats: [] } });
    open('Packages', 'p1');
    const header = within(body()).getByRole('banner');
    expect(await within(header).findByLabelText('Project', { selector: 'input' })).toHaveValue('pi-workbench-int');
    expect(within(body()).getAllByLabelText('Project', { selector: 'input' })).toHaveLength(1);
  });

  it('distinguishes same-named project folders and keeps the selected folder visible', async () => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'repo', root: '/home/a/repo' }, { id: 'p2', name: 'repo', root: '/home/b/repo' }], chats: [] },
      '/api/projects/p1/pi/packages': { packages: [] }, '/api/projects/p2/pi/packages': { packages: [] } });
    const user = open('Packages', 'p1');
    const picker = await within(body()).findByLabelText('Project', { selector: 'input' });
    expect(picker).toHaveValue('repo · /home/a/repo');
    expect(within(body()).getByText('/home/a/repo')).toBeInTheDocument();
    await user.click(picker);
    await user.click(screen.getByRole('option', { name: 'repo · /home/b/repo' }));
    expect(picker).toHaveValue('repo · /home/b/repo');
    expect(within(body()).getByText('/home/b/repo')).toBeInTheDocument();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/projects/p2/pi/packages', expect.anything()));
  });

  it.each(['Project overrides', 'Project resources', 'Packages'])('asks for a project on %s when none is open', async (section) => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }], chats: [] } });
    open(section);
    const picker = await within(body()).findByLabelText('Project', { selector: 'input' });
    expect(picker).toHaveValue('');
    expect(picker).toHaveAttribute('placeholder', 'Choose a project');
    expect(body()).toHaveTextContent('Choose a project to view or change its settings.');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/projects/'))).toBe(false);
  });

  it('does not switch to another project if the open project is no longer available', async () => {
    serve({ '/api/state': { projects: [{ id: 'p2', name: 'Other project' }], chats: [] } });
    open('Packages', 'missing-project');
    const picker = await within(body()).findByLabelText('Project', { selector: 'input' });
    await waitFor(() => expect(picker).toHaveValue(''));
    expect(body()).toHaveTextContent('Choose a project to view or change its settings.');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/projects/'))).toBe(false);
  });

  it('puts the chat choice first on Schedules, above the 24-hour view (S7)', async () => {
    serve({ '/api/state': { projects: [], chats: [{ id: 'c1', title: 'Fix tests' }] } });
    open('Schedules');
    const chat = await within(body()).findByLabelText('Chat', { selector: 'input' });
    const next = within(body()).getByRole('button', { name: 'Show next 24 hours' });
    expect(chat.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('refreshes the chat list and clears a selection that is no longer available', async () => {
    let chats = [{ id: 'c1', title: 'First chat' }];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/state') return new Response(JSON.stringify({ projects: [], chats }));
      if (url === '/api/chats/c1/schedules') return new Response(JSON.stringify({ jobs: [] }));
      return new Response('{}', { status: 404 });
    }));
    const user = open('Schedules');
    const picker = await within(body()).findByLabelText('Chat', { selector: 'input' });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'First chat · No project' }));
    await within(body()).findByText('No schedules for this chat.');
    chats = [{ id: 'c1', title: 'First chat' }, { id: 'c2', title: 'New chat' }];
    await user.click(within(body()).getByRole('button', { name: 'Refresh projects and chats' }));
    await waitFor(() => expect(within(body()).getByRole('button', { name: 'Refresh projects and chats' })).toBeEnabled());
    expect(picker).toHaveValue('First chat · No project');
    expect(within(body()).getByText('No schedules for this chat.')).toBeInTheDocument();
    chats = [{ id: 'c2', title: 'New chat' }];
    await user.click(within(body()).getByRole('button', { name: 'Refresh projects and chats' }));
    await waitFor(() => expect(picker).toHaveValue(''));
    expect(within(body()).queryByText('No schedules for this chat.')).toBeNull();
    await user.click(picker);
    expect(await screen.findByRole('option', { name: 'New chat · No project' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'First chat · No project' })).toBeNull();
  });

  it.each(['Schedules', 'Background tasks'])('distinguishes chats with the same title in %s', async (section) => {
    serve({ '/api/state': { projects: [{ id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }], chats: [
      { id: 'chat-one', title: 'Build', project_id: 'p1' }, { id: 'chat-two', title: 'Build', project_id: 'p2' },
      { id: 'chat-three', title: 'Build', project_id: 'p1' }, { id: 'chat-four', title: 'Notes', project_id: null },
    ] } });
    const user = open(section);
    await user.click(await within(body()).findByLabelText('Chat', { selector: 'input' }));
    expect(screen.getByRole('option', { name: 'Build · Alpha · chat-one' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Build · Alpha · chat-three' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Build · Beta' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Notes · No project' })).toBeInTheDocument();
  });
});

describe('Permissions', () => {
  it('explains where access is set and opens project and tool access', async () => {
    serve();
    const user = open('Permissions');
    expect(within(body()).getByText('Known credential locations and key files are blocked.')).toBeInTheDocument();
    await user.click(within(body()).getByRole('button', { name: 'Open project folder access' }));
    expect(screen.getByRole('tabpanel', { name: 'Project overrides' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Permissions' }));
    await user.click(within(body()).getByRole('button', { name: 'Open tools and connections' }));
    expect(screen.getByRole('tabpanel', { name: 'Tools & connections' })).toBeInTheDocument();
  });
});

it('filters settings sections by name', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'mcp');
  expect(screen.getByRole('tab', { name: 'Tools & connections' })).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'Models' })).not.toBeInTheDocument();
});

it('does not navigate away from the current page while searching', async () => {
  serve();
  const user = open('Appearance');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'mcp');
  expect(screen.getByRole('tabpanel', { name: 'Appearance' })).toBeInTheDocument();
  expect(screen.getByText('Select a result to open it.')).toBeInTheDocument();
  await user.click(screen.getByRole('tab', { name: 'Tools & connections' }));
  expect(screen.getByRole('tabpanel', { name: 'Tools & connections' })).toBeInTheDocument();
});

it('finds a section from the name of a control inside it', async () => {
  serve();
  const user = open('Models');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'warming');
  expect(screen.getByRole('tab', { name: 'Compaction and retries' })).toBeInTheDocument();
});

it('finds settings when search words are in a different order', async () => {
  serve();
  const user = open('Appearance');
  await user.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'claude model');
  expect(screen.getByRole('tab', { name: 'Models' })).toBeInTheDocument();
  expect(screen.queryByRole('tab', { name: 'Appearance' })).not.toBeInTheDocument();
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
    .toEqual(['H2 Models', 'H3 Subscriptions', 'H3 Default models', 'H3 Other models']);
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

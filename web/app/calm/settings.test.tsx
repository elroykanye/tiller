// Settings in the Calm frame (prototype settings.png): Pi and Tiller groups. Every value shown is read from the local
// runner; a route that fails says so, and a setting with no route says where it lives instead of offering a dead control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmSettings, SETTINGS_GROUPS } from './settings';

const routes: Record<string, unknown> = {
  '/api/settings/pi/models': { gpt: ['gpt-5-codex', 'gpt-5-mini'], claude: ['claude-sonnet', 'claude-opus'], default_gpt: 'gpt-5-codex', default_claude: 'claude-sonnet' },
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
  it('groups the sections under Pi and Tiller in the prototype order, keeping every 0.1.0 home', () => {
    expect(SETTINGS_GROUPS).toEqual([
      { label: 'Pi', sections: ['Models', 'Permissions', 'Compaction and queues', 'MCP servers', 'Accounts'] },
      { label: 'Tiller', sections: ['Appearance', 'Keyboard', 'Connectors', 'GitHub watches', 'Harness'] },
    ]);
    serve();
    render(<CalmSettings theme="light" onTheme={() => {}} />);
    const tabs = screen.getByRole('tablist', { name: 'Settings sections' });
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual(SETTINGS_GROUPS.flatMap((g) => g.sections));
    expect(within(tabs).getByText('Pi')).toBeInTheDocument();
  });

  it('moves between sections with the arrow keys', async () => {
    serve();
    const user = open('Models');
    screen.getByRole('tab', { name: 'Models' }).focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Permissions' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Permissions' })).toHaveFocus();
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

  it('says the model for each kind of work has no route yet, rather than offering selects that save nothing', async () => {
    serve();
    open('Models');
    await within(body()).findByText('gpt-5-codex');
    expect(body()).toHaveTextContent(/each kind of work/i);
    expect(within(body()).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows the error when Pi cannot list its models', async () => {
    serve({ '/api/settings/pi/models': new Error('Pi is not installed') });
    open('Models');
    expect(await within(body()).findByRole('alert')).toHaveTextContent('Pi is not installed');
  });
});

describe('Accounts', () => {
  it('shows which subscriptions are signed in, with the reported problem', async () => {
    serve();
    open('Accounts');
    const gpt = await within(body()).findByRole('group', { name: 'GPT' });
    expect(gpt).toHaveTextContent('Signed in');
    const claude = within(body()).getByRole('group', { name: 'Claude' });
    expect(claude).toHaveTextContent('Not signed in');
    expect(claude).toHaveTextContent('Sign-in expired');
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

describe('sections whose controls stay on the current page for now', () => {
  it('names where Permissions, MCP servers and GitHub watches live, with no dead controls', () => {
    serve();
    for (const s of ['Permissions', 'MCP servers', 'GitHub watches']) {
      const { unmount } = render(<CalmSettings theme="light" onTheme={() => {}} initial={s as never} />);
      expect(within(screen.getByRole('tabpanel')).queryAllByRole('button')).toHaveLength(0);
      expect(screen.getByRole('tabpanel').textContent?.length).toBeGreaterThan(20);
      unmount();
    }
  });
});

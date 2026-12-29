// The Calm frame (DESIGN.md "Layout"): title bar, sidebar, main pane, right panel with its icon strip, status bar; Light and
// Dark; and the global keys the prototype has (Ctrl K, Ctrl N, Ctrl ,, Ctrl \, Esc).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { SETTINGS_GROUPS } from './settings';
import { sampleWorkspace } from './sample';

afterEach(() => vi.unstubAllGlobals());

const setup = () => {
  const user = userEvent.setup();
  const view = render(<CalmFrame workspace={sampleWorkspace} />);
  return { user, root: view.container.querySelector('[data-calm-root]') as HTMLElement };
};

describe('the Calm frame', () => {
  it('has the five regions of the layout', () => {
    setup();
    expect(screen.getByRole('banner')).toHaveTextContent('Tiller');
    expect(screen.getByRole('navigation', { name: 'Tasks' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Side panel' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  });

  it('labels sample data while the frame runs on mocks', () => {
    setup();
    expect(screen.getByRole('contentinfo')).toHaveTextContent('Sample data');
  });

  it('shows a failed stop in an alert outside the narrow status bar', () => {
    const notice = 'Last action failed: No work was stopped. A Pi writer cannot be identified safely. Wait for it to finish.';
    render(<CalmFrame workspace={sampleWorkspace} notice={notice} />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(notice);
    expect(screen.getByRole('contentinfo')).not.toContainElement(alert);
  });

  it('offers search with its key and New chat with its key', () => {
    setup();
    const search = screen.getByRole('button', { name: /Search files, tasks and commands/ });
    expect(search).toHaveTextContent('Ctrl K');
    expect(screen.getByRole('button', { name: /New chat/ })).toHaveTextContent('Ctrl N');
  });

  it('groups the sidebar by Status, Project or Lane with a segmented control', async () => {
    const { user } = setup();
    const group = screen.getByRole('radiogroup', { name: 'Group tasks by' });
    const status = within(group).getByRole('radio', { name: 'Status' });
    expect(status).toBeChecked();
    await user.click(within(group).getByRole('radio', { name: 'Lane' }));
    expect(within(group).getByRole('radio', { name: 'Lane' })).toBeChecked();
    expect(status).not.toBeChecked();
  });

  it('lists tasks under group labels that carry a count, waiting work first', () => {
    setup();
    const nav = screen.getByRole('navigation', { name: 'Tasks' });
    const labels = within(nav).getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(labels[0]).toMatch(/^Needs you\s*\d+$/);
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/^Running\s*\d+$/)]));
  });

  it('pairs every task state with a word, never colour alone', () => {
    setup();
    const nav = screen.getByRole('navigation', { name: 'Tasks' });
    for (const row of within(nav).getAllByRole('button', { name: /./ }).filter((b) => b.hasAttribute('data-task'))) {
      expect(row.querySelector('[data-state-word]')?.textContent?.trim()).toBeTruthy();
    }
  });

  // Plan 2a: Mantine's colour scheme replaces the frame's own theme state, under the key the app always used.
  it('starts in Light and switches to Dark from the title bar through Mantine\'s colour scheme, and remembers it', async () => {
    const { user } = setup();
    expect(document.documentElement).toHaveAttribute('data-mantine-color-scheme', 'light');
    await user.click(screen.getByRole('button', { name: 'Switch to Dark' }));
    expect(document.documentElement).toHaveAttribute('data-mantine-color-scheme', 'dark');
    expect(localStorage.getItem('tiller.theme')).toBe('dark');
    expect(screen.getByRole('button', { name: 'Switch to Light' })).toBeInTheDocument();
  });

  it('opens in Dark when Dark was saved before Mantine, from the same stored value', () => {
    localStorage.setItem('tiller.theme', 'dark');
    setup();
    expect(document.documentElement).toHaveAttribute('data-mantine-color-scheme', 'dark');
    expect(screen.getByRole('button', { name: 'Switch to Light' })).toBeInTheDocument();
  });

  it('gives no element its own theme attribute: the scheme lives on the document only', () => {
    const { root } = setup();
    expect(root).not.toHaveAttribute('data-theme');
  });

  it('opens the command menu with Ctrl K and closes it with Esc', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('dialog', { name: 'Command menu' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Command menu' })).not.toBeInTheDocument();
  });

  it('puts the caret in the search field when the command menu opens, and runs a result with Enter', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}k{/Control}');
    expect(screen.getByRole('textbox', { name: 'Search files, tasks and commands' })).toHaveFocus();
    await user.keyboard('Write restore{Enter}');
    expect(screen.queryByRole('dialog', { name: 'Command menu' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Write restore tests');
  });

  it('opens the chats home with its composer focused on Ctrl N, and Settings with Ctrl ,', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}n{/Control}');
    expect(screen.getByRole('textbox', { name: 'Start a chat' })).toHaveFocus();
    await user.keyboard('{Control>},{/Control}');
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
  });

  it('dismisses a settings dropdown with Escape before closing Settings', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/state') return new Response(JSON.stringify({ projects: [{ id: 'p', name: 'Project' }], chats: [{ id: 'c', title: 'Chat', project_id: 'p' }] }));
      if (url === '/api/settings/pi/models') return new Response(JSON.stringify({ gpt: [], claude: [], default_gpt: '', default_claude: '' }));
      return new Response('{}', { status: 404 });
    }));
    const { user } = setup();
    await user.keyboard('{Control>},{/Control}');
    await user.click(screen.getByRole('tab', { name: 'Background tasks' }));
    await user.click(await screen.findByRole('combobox', { name: 'Chat' }));
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  });

  it('toggles Conversation and Code with Ctrl \\', async () => {
    // Code reads the open project's files (audit #11), so this needs a project; with none the tab is not offered.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ paths: [] }), { status: 200 })));
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={{ list: [{ id: 'p1', name: 'docs-site' }], current: 'p1', pick: () => {}, added: () => {} }} />);
    const tabs = screen.getByRole('tablist', { name: 'Task views' });
    expect(within(tabs).getByRole('tab', { name: /Conversation/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Control>}\\{/Control}');
    expect(within(tabs).getByRole('tab', { name: /Code/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Control>}\\{/Control}');
    expect(within(tabs).getByRole('tab', { name: /Conversation/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('switches the side panel from its icon strip', async () => {
    const { user } = setup();
    const strip = screen.getByRole('toolbar', { name: 'Panels' });
    await user.click(within(strip).getByRole('button', { name: 'Terminal' }));
    // The rail moves beside the panel once it opens, so it is found again.
    expect(within(screen.getByRole('toolbar', { name: 'Panels' })).getByRole('button', { name: 'Terminal' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('complementary', { name: 'Side panel' })).toHaveTextContent('Terminal');
  });

  it('has exactly the panels that read the engine, each opening in the side, and Settings sections that stay in the app', async () => {
    const { user } = setup();
    const strip = screen.getByRole('toolbar', { name: 'Panels' });
    expect(within(strip).getAllByRole('button').filter((b) => b.hasAttribute('data-panel')).map((b) => b.getAttribute('aria-label')))
      .toEqual(['Files', 'Search', 'Changes', 'Comments', 'History', 'Terminal', 'Context', 'Usage', 'Preview', 'Records']);
    for (const name of ['Files', 'Search', 'Terminal']) {
      await user.click(within(screen.getByRole('toolbar', { name: 'Panels' })).getByRole('button', { name }));
      const side = screen.getByRole('complementary', { name: 'Side panel' });
      expect(within(side).getByRole('heading', { name })).toBeInTheDocument();
      expect(side).toHaveTextContent('Add a project first.');
    }
    await user.keyboard('{Control>},{/Control}');
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(settings).getAllByRole('tab').map((t) => t.textContent)).toEqual(SETTINGS_GROUPS.flatMap((g) => g.sections));
    expect(SETTINGS_GROUPS.flatMap((g) => g.sections)).toHaveLength(19);
  });

  it('jumps to the nth task with Ctrl and a digit', async () => {
    const { user } = setup();
    await user.keyboard('{Control>}2{/Control}');
    const second = sampleWorkspace.tasks[1];
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(second.title);
  });
});

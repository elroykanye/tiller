// Step 4 chunk B (Manager, 7 Dec): the rail has the prototype's nine panels in its order, with a separator before
// Context. Every panel shows real content (Preview was the last slot); names can be shown
// beside the icons and the choice is remembered; the status bar opens History, Context and Usage. Integrations moved
// from the rail to Settings (the prototype keeps it under Settings).
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import { act } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import type { Conversation } from './conversation';
import type { CalmWorkspace } from './sample';

const ws: CalmWorkspace = { sample: false, project: 'p', spendToday: '$1.20', tasks: [
  { id: 'a', title: 'Fix restore', state: 'running', note: 'turn 2', project: 'p', lane: 'Platform', branch: 'task/a' },
] };
const chat: Conversation = { running: true, contextPercent: 42, entries: [] };
// The prototype's nine, then Records (spec section 5, row 5), which the prototype predates.
const NINE = ['Files', 'Search', 'Changes', 'Comments', 'History', 'Terminal', 'Context', 'Usage', 'Preview', 'Records'];
const rail = () => screen.getByRole('toolbar', { name: 'Panels' });
const railPanels = () => within(rail()).getAllByRole('button').filter((b) => b.hasAttribute('data-panel'));
const side = () => screen.getByRole('complementary', { name: 'Side panel' });
const status = () => screen.getByRole('contentinfo');

beforeEach(() => localStorage.clear());

describe('the rail', () => {
  it('has the nine prototype panels in order, with a separator before Context', () => {
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(railPanels().map((b) => b.getAttribute('aria-label'))).toEqual(NINE);
    const sep = within(rail()).getByRole('separator');
    expect(sep.nextElementSibling?.querySelector('[data-panel]') ?? sep.nextElementSibling).toHaveAttribute('aria-label', 'Context');
    expect(within(rail()).queryByRole('button', { name: 'Integrations' })).toBeNull();
  });

  // Comments is a real panel now (frame-review-comments.test.tsx); Preview is the one slot left.
  it('opens Preview as a real panel: the address to show, not a coming-soon slot', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name: 'Preview' }));
    expect(within(rail()).getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(side()).getByRole('heading', { name: 'Preview' })).toBeInTheDocument();
    expect(within(side()).getByRole('textbox', { name: 'Preview address' })).toBeInTheDocument();
    expect(within(side()).queryByText('Coming in this build.')).toBeNull();
  });
});

// Manager, 7 Dec: a slot that real content fills loses "Coming in this build." for good, and a panel never repeats its
// own title under the panel heading.
describe('filled panels', () => {
  it.each(['Files', 'Search', 'Changes', 'History', 'Terminal', 'Context', 'Usage'])('%s shows its content, never the slot text, with its title once', async (name) => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} projects={{ list: [{ id: 'p', name: 'p' }], current: 'p', pick: () => {}, added: () => {} }} />);
    // Changes is open from the start; clicking its button again would close it (prototype panel toggle).
    const button = within(rail()).getByRole('button', { name });
    if (button.getAttribute('aria-pressed') !== 'true') await user.click(button);
    expect(within(side()).queryByText('Coming in this build.')).toBeNull();
    expect(within(side()).getAllByRole('heading', { name })).toHaveLength(1);
  });
});

describe('panel names beside the rail icons', () => {
  it('shows the names on request and hides them again', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    const toggle = within(rail()).getByRole('button', { name: 'Show panel names' });
    expect(within(rail()).queryByText('History')).toBeNull();
    await user.click(toggle);
    for (const name of NINE) expect(within(rail()).getByText(name)).toBeVisible();
    await user.click(within(rail()).getByRole('button', { name: 'Hide panel names' }));
    expect(within(rail()).queryByText('History')).toBeNull();
  });

  it('remembers the choice across a restart', async () => {
    const user = userEvent.setup();
    const first = render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name: 'Show panel names' }));
    first.unmount();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(within(rail()).getByRole('button', { name: 'Hide panel names' })).toBeInTheDocument();
    expect(within(rail()).getByText('Usage')).toBeVisible();
  });
});

describe('the status bar opens its panels', () => {
  it.each([
    ['Branch task/a', 'History'],
    ['Context 42%', 'Context'],
    ['Spend today $1.20', 'Usage'],
  ])('%s opens %s', async (item, panel) => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ a: chat }} />);
    await user.click(within(status()).getByRole('button', { name: item }));
    expect(within(rail()).getByRole('button', { name: panel })).toHaveAttribute('aria-pressed', 'true');
    expect(within(side()).getByRole('heading', { name: panel })).toBeInTheDocument();
  });
});

describe('Connectors (once Integrations) live in Settings', () => {
  it('has a Connectors section in Settings', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.keyboard('{Control>},{/Control}');
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    await user.click(within(settings).getByRole('tab', { name: 'Tools & connections' }));
    expect(within(settings).getByRole('tabpanel', { name: 'Tools & connections' })).toBeInTheDocument();
  });
});

// Run 4 item 2 (Manager): at a 900px window the side panel kept ~290px and squeezed the Changes diff to ~100px. As in the
// prototype (panel(p) toggles), a second click on the open panel's rail button closes it; and when the window narrows
// below 1000px the side panel folds to the rail so the task keeps the room. A panel opened again there stays open.
describe('closing the side panel', () => {
  const setWidth = (w: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); window.dispatchEvent(new Event('resize')); };
  const sideHeading = () => side().querySelector('h2');
  it('closes on a second click of its rail button and opens again on a third', async () => {
    setWidth(1360);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    const files = () => within(rail()).getByRole('button', { name: 'Files' });
    await user.click(files());
    expect(files()).toHaveAttribute('aria-pressed', 'true');
    expect(sideHeading()).toHaveTextContent('Files');
    await user.click(files());
    expect(files()).toHaveAttribute('aria-pressed', 'false');
    expect(sideHeading()).toBeNull();
    await user.click(files());
    expect(sideHeading()).toHaveTextContent('Files');
  });
  it('folds to the rail when the window narrows below 1000px, and stays open when reopened there', async () => {
    setWidth(1360);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(sideHeading()).not.toBeNull();
    act(() => setWidth(900));
    expect(sideHeading()).toBeNull();
    expect(railPanels().every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);
    await user.click(within(rail()).getByRole('button', { name: 'Usage' }));
    act(() => setWidth(880));
    expect(sideHeading()).toHaveTextContent('Usage');
  });
  it('starts folded in a window that opens narrow', () => {
    setWidth(900);
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(sideHeading()).toBeNull();
    setWidth(1360);
  });
});

// Manager decision (a), run 5: below 1000px an opened side panel is a drawer over the task pane, not a column, so the task
// keeps its full width. Esc, a click outside or the same rail button closes it; Esc and the button give focus back to the
// rail button.
describe('the side panel drawer in a narrow window', () => {
  const setWidth = (w: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); window.dispatchEvent(new Event('resize')); };
  const drawer = () => document.querySelector('[data-drawer="true"]');
  it('opens over the task pane below 1000px and as a column above it', async () => {
    setWidth(900);
    const user = userEvent.setup();
    const { unmount } = render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name: 'Files' }));
    expect(drawer()).not.toBeNull();
    expect(drawer()).toHaveTextContent('Files');
    expect(side()).toContainElement(drawer() as HTMLElement);
    unmount();
    setWidth(1360);
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(drawer()).toBeNull();
    expect(side().querySelector('h2')).not.toBeNull();
  });
  it('closes on Esc and gives focus back to its rail button', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name: 'Search' }));
    expect(drawer()).not.toBeNull();
    await user.click(drawer()!.querySelector('h2')!);
    await user.keyboard('{Escape}');
    expect(drawer()).toBeNull();
    expect(within(rail()).getByRole('button', { name: 'Search' })).toHaveFocus();
    expect(within(rail()).getByRole('button', { name: 'Search' })).toHaveAttribute('aria-pressed', 'false');
    setWidth(1360);
  });
  // Run 6 (202/206 at 900): a file opened from the drawer was covered by the drawer that opened it.
  it('closes once it opens something in the task pane, and stays open as a column when wide', async () => {
    const changes = { a: { files: [{ path: 'src/x.ts', status: 'modified' as const, added: 1, removed: 0, edits: [], uncaptured: 0 }] } };
    setWidth(900);
    const user = userEvent.setup();
    const { unmount } = render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    await user.click(within(rail()).getByRole('button', { name: 'Changes' }));
    expect(drawer()).not.toBeNull();
    await user.click(within(drawer() as HTMLElement).getByRole('button', { name: /src\/x\.ts/ }));
    expect(drawer()).toBeNull();
    expect(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Changes/ })).toHaveAttribute('aria-selected', 'true');
    unmount();
    setWidth(1360);
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    if (!side().querySelector('h2')) await user.click(within(rail()).getByRole('button', { name: 'Changes' }));
    await user.click(within(side()).getByRole('button', { name: /src\/x\.ts/ }));
    expect(within(side()).getByRole('heading', { name: 'Changes' })).toBeInTheDocument();
  });
  // Run 6 frame 201: the drawer edge cut straight through the Changes tab with no separation. A light scrim covers the pane
  // under it and closes the drawer on a press; it is there only while the drawer is.
  it('lays a scrim over the pane it covers, which closes it on a press', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    const scrim = () => document.querySelector('[data-scrim="true"]');
    expect(scrim()).toBeNull();
    await user.click(within(rail()).getByRole('button', { name: 'Files' }));
    expect(scrim()).not.toBeNull();
    expect(scrim()).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('main')).toContainElement(scrim() as HTMLElement); // the task pane only, never the sidebar
    await user.pointer({ keys: '[MouseLeft]', target: scrim() as Element });
    expect(drawer()).toBeNull();
    expect(scrim()).toBeNull();
    setWidth(1360);
  });
  // Run 7 step 211 at 900: with a drawer open, a click on New task landed on a window-wide scrim and the sheet never opened.
  // New chat (spec row 1) replaced it: the same click closes the drawer and focuses the home's composer.
  it('lets one click on the sidebar close the drawer and do what it was aimed at', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} projects={{ list: [{ id: 'p1', name: 'p' }], current: 'p1', pick: () => {}, added: () => {} }} />);
    await user.click(within(rail()).getByRole('button', { name: 'Usage' }));
    expect(drawer()).not.toBeNull();
    // Below 1000px the task list is behind the title bar's Task list button (sweep N1): that one click closes the drawer
    // and opens the list.
    await user.click(screen.getByRole('button', { name: 'Task list' }));
    expect(drawer()).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Tasks' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^New chat/ }));
    expect(await screen.findByRole('textbox', { name: 'Start a chat' })).toHaveFocus();
    setWidth(1360);
  });
  it('closes on a click outside it and on a second click of its rail button', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    const usage = () => within(rail()).getByRole('button', { name: 'Usage' });
    await user.click(usage());
    expect(drawer()).not.toBeNull();
    await user.click(screen.getByRole('heading', { level: 1 }));
    expect(drawer()).toBeNull();
    await user.click(usage());
    expect(drawer()).not.toBeNull();
    await user.click(usage());
    expect(drawer()).toBeNull();
    expect(usage()).toHaveFocus();
    setWidth(1360);
  });
});

describe('Records in the rail (row 5)', () => {
  it('opens the project’s records in the side panel', async () => {
    render(<CalmFrame opensOn="task" workspace={ws} projects={{ list: [{ id: 'p1', name: 'tiller' }], current: 'p1', pick: () => {}, added: () => {} }} />);
    await userEvent.click(within(rail()).getByRole('button', { name: 'Records' }));
    expect(within(side()).getByRole('region', { name: 'Records' })).toBeInTheDocument();
  });
});

// Sweep N1: the task list kept about 370px of a 900px window. Below 1000px it folds away; the title bar's Task list button
// lays it over the window, and picking a task or pressing it again closes it.
describe('the task list in a narrow window', () => {
  const setWidth = (w: number) => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: w }); window.dispatchEvent(new Event('resize')); };
  it('folds away below 1000px and opens as a drawer from the title bar', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} />);
    expect(screen.queryByRole('navigation', { name: 'Tasks' })).toBeNull();
    expect(screen.queryByRole('separator', { name: 'Resize the task list' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Task list' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const nav = screen.getByRole('navigation', { name: 'Tasks' });
    await user.click(within(nav).getAllByRole('button').find((b) => b.hasAttribute('data-task'))!);
    expect(screen.queryByRole('navigation', { name: 'Tasks' })).toBeNull();
    act(() => setWidth(1360));
    expect(screen.getByRole('navigation', { name: 'Tasks' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Task list' })).toBeNull();
  });

  it('closes the drawer when New chat is pressed in it', async () => {
    setWidth(900);
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} />);
    await user.click(screen.getByRole('button', { name: 'Task list' }));
    const newChat = within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /New chat/ });
    expect(newChat).toBeEnabled();
    await user.click(newChat);
    expect(screen.queryByRole('navigation', { name: 'Tasks' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Task list' })).toHaveAttribute('aria-expanded', 'false');
    act(() => setWidth(1360));
  });
});

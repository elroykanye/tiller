// Plan 2a and 3.2 ("resizable panes"): the sidebar, the main pane and the side panel have drag dividers, and their sizes
// are remembered across restarts.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';

const teams = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [] };

const LAYOUT_KEY = 'tiller.panes';
const stored = () => Object.keys(localStorage).filter((k) => k.includes(LAYOUT_KEY));

describe('resizable panes', () => {
  it('puts a labelled divider between the sidebar and the main pane', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    expect(screen.getByRole('separator', { name: 'Resize the task list' })).toBeInTheDocument();
  });

  it('has a side panel divider on a task, and on the board only once a panel or lane is picked', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} team={teams} />);
    // The chats home opens without a side panel (sweep H5); a task has one.
    expect(screen.queryByRole('separator', { name: 'Resize the side panel' })).toBeNull();
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Install guide/ }));
    expect(screen.getByRole('separator', { name: 'Resize the side panel' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Board/ }));
    expect(screen.queryByRole('separator', { name: 'Resize the side panel' })).toBeNull();
    await user.click(within(screen.getByRole('complementary', { name: 'Side panel' })).getByRole('button', { name: 'Changes' }));
    expect(screen.getByRole('separator', { name: 'Resize the side panel' })).toBeInTheDocument();
  });

  it('keeps the three panes as the task list, the main pane and the side panel, in that order', () => {
    render(<CalmFrame workspace={sampleWorkspace} />);
    const nav = screen.getByRole('navigation', { name: 'Tasks' });
    const main = screen.getByRole('main');
    expect(nav.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(main.compareDocumentPosition(screen.getByRole('complementary', { name: 'Side panel' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // A drag itself needs real geometry, which jsdom does not have; the native smoke drags a divider with the real pointer
  // and restarts the app. Here: a saved layout is what the panes open with.
  it('opens the panes at the sizes saved by the last session', async () => {
    localStorage.setItem(`react-resizable-panels:${LAYOUT_KEY}:side:main:right`, JSON.stringify({ side: 31, main: 44, right: 25 }));
    const { container } = render(<CalmFrame workspace={sampleWorkspace} />);
    await userEvent.setup().click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Install guide/ }));
    const share = (id: string) => Math.round(Number((container.querySelector(`[data-panel][id="${id}"]`) as HTMLElement | null)?.style.flexGrow) * 100);
    expect([share('side'), share('main'), share('right')]).toEqual([31, 44, 25]);
  });

});

describe('rail hints (no native tooltips)', () => {
  it('names a rail panel in an in-page tooltip on hover, with no title attribute', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const files = within(screen.getByRole('toolbar', { name: 'Panels' })).getByRole('button', { name: 'Files' });
    expect(files).not.toHaveAttribute('title');
    await user.hover(files);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Files');
  });
});

describe('the task list scrollbar (frame review of run 3: a thick grey bar)', () => {
  it('is a thin vertical scrollbar, as in the prototype', () => {
    const { container } = render(<CalmFrame workspace={sampleWorkspace} />);
    const root = container.querySelector('nav[aria-label="Tasks"] .mantine-ScrollArea-root') as HTMLElement;
    expect(root.getAttribute('style')).toMatch(/--scrollarea-scrollbar-size:\s*(6px|calc\(0\.375rem)/);
    expect(root.querySelector('.mantine-ScrollArea-viewport')).toHaveAttribute('data-scrollbars', 'y');
  });
});

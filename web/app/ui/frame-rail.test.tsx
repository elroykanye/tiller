// Step 4 chunk B (Manager, 7 Dec): the rail has the prototype's nine panels in its order, with a separator before
// Context. The five panels whose content GPT builds show a plain "Coming in this build." slot; names can be shown
// beside the icons and the choice is remembered; the status bar opens History, Context and Usage. Integrations moved
// from the rail to Settings (the prototype keeps it under Settings).
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import type { Conversation } from './conversation';
import type { CalmWorkspace } from './sample';

const ws: CalmWorkspace = { sample: false, project: 'p', spendToday: '$1.20', tasks: [
  { id: 'a', title: 'Fix restore', state: 'running', note: 'turn 2', project: 'p', lane: 'Platform', branch: 'task/a' },
] };
const chat: Conversation = { running: true, contextPercent: 42, entries: [] };
const NINE = ['Files', 'Search', 'Changes', 'Comments', 'History', 'Terminal', 'Context', 'Usage', 'Preview'];
const rail = () => screen.getByRole('toolbar', { name: 'Panels' });
const railPanels = () => within(rail()).getAllByRole('button').filter((b) => b.hasAttribute('data-panel'));
const side = () => screen.getByRole('complementary', { name: 'Side panel' });
const status = () => screen.getByRole('contentinfo');

beforeEach(() => localStorage.clear());

describe('the rail', () => {
  it('has the nine prototype panels in order, with a separator before Context', () => {
    render(<CalmFrame workspace={ws} />);
    expect(railPanels().map((b) => b.getAttribute('aria-label'))).toEqual(NINE);
    const sep = within(rail()).getByRole('separator');
    expect(sep.nextElementSibling?.querySelector('[data-panel]') ?? sep.nextElementSibling).toHaveAttribute('aria-label', 'Context');
    expect(within(rail()).queryByRole('button', { name: 'Integrations' })).toBeNull();
  });

  // Comments is a real panel now (frame-review-comments.test.tsx); Preview is the one slot left.
  it.each(['Preview'])('opens %s as a slot that says it is coming in this build', async (name) => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name }));
    expect(within(rail()).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    expect(within(side()).getByRole('heading', { name })).toBeInTheDocument();
    expect(within(side()).getByText('Coming in this build.')).toBeInTheDocument();
  });
});

// Manager, 7 Dec: a slot that real content fills loses "Coming in this build." for good, and a panel never repeats its
// own title under the panel heading.
describe('filled panels', () => {
  it.each(['Files', 'Search', 'Changes', 'History', 'Terminal', 'Context', 'Usage'])('%s shows its content, never the slot text, with its title once', async (name) => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} projects={{ list: [{ id: 'p', name: 'p' }], current: 'p', pick: () => {}, added: () => {} }} />);
    await user.click(within(rail()).getByRole('button', { name }));
    expect(within(side()).queryByText('Coming in this build.')).toBeNull();
    expect(within(side()).getAllByRole('heading', { name })).toHaveLength(1);
  });
});

describe('panel names beside the rail icons', () => {
  it('shows the names on request and hides them again', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} />);
    const toggle = within(rail()).getByRole('button', { name: 'Show panel names' });
    expect(within(rail()).queryByText('History')).toBeNull();
    await user.click(toggle);
    for (const name of NINE) expect(within(rail()).getByText(name)).toBeVisible();
    await user.click(within(rail()).getByRole('button', { name: 'Hide panel names' }));
    expect(within(rail()).queryByText('History')).toBeNull();
  });

  it('remembers the choice across a restart', async () => {
    const user = userEvent.setup();
    const first = render(<CalmFrame workspace={ws} />);
    await user.click(within(rail()).getByRole('button', { name: 'Show panel names' }));
    first.unmount();
    render(<CalmFrame workspace={ws} />);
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
    render(<CalmFrame workspace={ws} conversations={{ a: chat }} />);
    await user.click(within(status()).getByRole('button', { name: item }));
    expect(within(rail()).getByRole('button', { name: panel })).toHaveAttribute('aria-pressed', 'true');
    expect(within(side()).getByRole('heading', { name: panel })).toBeInTheDocument();
  });
});

describe('Integrations lives in Settings', () => {
  it('has an Integrations section in Settings', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={ws} />);
    await user.keyboard('{Control>},{/Control}');
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    await user.click(within(settings).getByRole('tab', { name: 'Integrations' }));
    expect(within(settings).getByRole('tabpanel', { name: 'Integrations' })).toBeInTheDocument();
  });
});

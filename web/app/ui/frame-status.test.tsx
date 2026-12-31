// Step 4 fold-ins (Manager on f2193c1): the task header shows the real chips (lane·model, branch, permission, +/−) and
// omits any that are unknown; the Changes tab counts files once the session is read; the side panel says why it is
// empty; the sidebar footer counts all tasks with the Pi version; the status bar carries only real values.
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { ChatView } from './chat';
import type { Conversation } from './conversation';
import type { CalmWorkspace } from './sample';

const ws: CalmWorkspace = { sample: false, project: 'p', spendToday: '', tasks: [
  { id: 'a', title: 'Fix restore', state: 'running', note: 'turn 2', project: 'p', lane: 'Platform', branch: 'task/a', added: 12, removed: 3 },
  { id: 'b', title: 'Write docs', state: 'backlog', note: 'later', project: 'p', lane: null, branch: null },
  { id: 'c', title: 'Calendar', state: 'needs', note: 'waiting', project: 'p', lane: null },
] };
const chat: Conversation = { running: true, contextPercent: 42, entries: [], model: 'gpt-5.5',
  policy: { mode: 'ask_edits', lane: 'Platform', laneId: 'l1', teamId: 't1' } };
const bare: Conversation = { running: false, contextPercent: null, entries: [] };
const head = () => screen.getByRole('group', { name: 'Task details' });
const status = () => screen.getByRole('contentinfo');
const nav = () => screen.getByRole('navigation', { name: 'Tasks' });
const tab = (name: RegExp) => within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name });

describe('the task header chips', () => {
  it('shows lane and model, branch and the line counts the engine reported; the permission mode only on the composer chip', () => {
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ a: chat }} />);
    const h = head();
    expect(within(h).getByText('Platform · gpt-5.5')).toBeInTheDocument();
    expect(within(h).getByText('task/a')).toBeInTheDocument();
    expect(within(h).queryByText('Ask before edits')).toBeNull();
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Ask before edits');
    expect(within(h).getByText('+12 −3')).toBeInTheDocument();
  });

  it('omits every chip whose value is unknown, never a placeholder', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ b: bare }} />);
    await user.click(within(nav()).getByRole('button', { name: /Write docs/ }));
    const h = head();
    expect(h.children).toHaveLength(1); // the status badge alone: no empty chip
    expect(within(h).queryByText(/·/)).toBeNull();
    expect(within(h).queryByText(/not reported/i)).toBeNull();
    expect(within(h).queryByText(/^\+/)).toBeNull();
    expect(within(h).queryByText(/Ask before|Allow|Full auto|Edit auto|Plan\b/)).toBeNull();
  });
});

describe('the Changes tab count and the side panel reason', () => {
  it('counts zero files once the session has been read', () => {
    render(<CalmFrame opensOn="task" workspace={ws} changes={{ a: { files: [] } }} />);
    expect(tab(/Changes/)).toHaveTextContent(/Changes\s*0$/);
  });

  it('draws the counts as the prototype .views .n chips on the tab line, never as Mantine badges that wrap (run 5 frame 181)', () => {
    render(<CalmFrame opensOn="task" workspace={ws} changes={{ a: { files: [{ path: 'a.ts', status: 'modified' }, { path: 'b.ts', status: 'added' }] as never } }} />);
    const t = tab(/Changes/);
    expect(t.querySelector('.mantine-Badge-root')).toBeNull();
    const counts = t.querySelector('[data-counts="true"]');
    expect(counts).not.toBeNull();
    expect([...counts!.children].map((c) => c.textContent)).toEqual(['2']);
    for (const c of counts!.children) expect(c.textContent?.trim()).not.toBe('');
  });

  it('counts a pending edit as proposed beside the verified count, so the tab and the edit card agree', () => {
    const asking: Conversation = { ...bare, entries: [{ kind: 'ask-edit', id: 'e1', answer: null,
      file: { path: 'CHANGELOG.md', status: 'added', added: 3, removed: 0, lines: [] } }] };
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ a: asking }} changes={{ a: { files: [] } }} />);
    const counts = tab(/Changes/).querySelector('[data-counts="true"]')!;
    expect([...counts.children].map((c) => c.textContent)).toEqual(['0', '1 proposed']);
  });

  it('shows no count before the session has been read', () => {
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(tab(/Changes/)).toHaveTextContent(/Changes$/);
  });

  it('says the task has not changed any files, not "Nothing here yet"', () => {
    render(<CalmFrame opensOn="task" workspace={{ ...ws, tasks: [ws.tasks[1]] }} changes={{ b: { files: [] } }} />);
    const panel = screen.getByRole('complementary', { name: 'Side panel' });
    expect(within(panel).getByText('This task has not changed any files.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet.')).toBeNull();
  });

  it('does not claim later solo replies changed no files when only the original run was measured', () => {
    const solo = { ...ws.tasks[1], chatId: 'solo-chat' };
    render(<CalmFrame opensOn="task" workspace={{ ...ws, tasks: [solo] }} changes={{ [solo.id]: { files: [] } }} />);
    const panel = screen.getByRole('complementary', { name: 'Side panel' });
    expect(within(panel).getByText('No file changes were recorded for the original run. Later replies may change files.')).toBeInTheDocument();
    expect(within(panel).queryByText('This task has not changed any files.')).toBeNull();
  });

  it('says when file changes have not been read', () => {
    render(<CalmFrame opensOn="task" workspace={{ ...ws, tasks: [ws.tasks[1]] }} />);
    expect(within(screen.getByRole('complementary', { name: 'Side panel' })).getByText('File changes have not been read yet.')).toBeInTheDocument();
  });

  it('says no task is open when there is none', () => {
    render(<CalmFrame opensOn="task" workspace={{ ...ws, tasks: [] }} />);
    const panel = screen.queryByRole('complementary', { name: 'Side panel' });
    if (panel && within(panel).queryByRole('heading', { name: 'Changes' })) expect(within(panel).getByText('No task is open.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet.')).toBeNull();
  });
});

describe('the sidebar footer', () => {
  it('counts all tasks, with the Pi version on the right; the running count is the status bar\'s alone (sweep H7)', () => {
    render(<CalmFrame opensOn="task" workspace={ws} piVersion="0.74.0" />);
    const foot = within(nav()).getByRole('note', { name: 'Task totals' });
    expect(foot).toHaveTextContent('3 tasks');
    expect(foot).not.toHaveTextContent('running');
    expect(foot).toHaveTextContent('Pi 0.74.0');
  });

  it('omits the Pi version when it is not known', () => {
    render(<CalmFrame opensOn="task" workspace={ws} />);
    const foot = within(nav()).getByRole('note', { name: 'Task totals' });
    expect(foot.children).toHaveLength(1);
    expect(foot).not.toHaveTextContent(/Pi/);
  });
});

describe('the status bar', () => {
  it('carries branch, lines changed, needs, running, context and spend from real values, and not the permission mode', () => {
    render(<CalmFrame opensOn="task" workspace={{ ...ws, spendToday: '$1.20' }} conversations={{ a: chat }} />);
    const s = status();
    expect(within(s).getByLabelText('Branch task/a')).toHaveTextContent('task/a');
    expect(within(s).getByRole('button', { name: '15 lines changed' })).toBeInTheDocument();
    expect(s).toHaveTextContent('1 needs you');
    expect(s).toHaveTextContent('1 running');
    expect(within(s).getByText('Context 42%')).toBeInTheDocument();
    expect(within(s).getByText('Today $1.20')).toBeInTheDocument();
    expect(within(s).queryByText('Ask before edits')).toBeNull();
  });

  it('opens the Changes tab from the lines changed item', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ a: chat }} />);
    await user.click(within(status()).getByRole('button', { name: '15 lines changed' }));
    expect(tab(/Changes/)).toHaveAttribute('aria-selected', 'true');
  });

  it('omits context, spend and permission when they are unknown', () => {
    render(<CalmFrame opensOn="task" workspace={ws} conversations={{ a: bare }} />);
    const s = status();
    expect(s).not.toHaveTextContent(/Context/);
    expect(s).not.toHaveTextContent(/Today/);
    expect(s).not.toHaveTextContent(/Ask before|Allow|Full auto|Edit auto|Plan\b/);
  });
});

// Manager on tour run 2 frame 005: a task that has not started says why its conversation is empty.
describe('an empty conversation says why', () => {
  it('a backlog task says it has not started and sits in the backlog', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(nav()).getByRole('button', { name: /Write docs/ }));
    const panel = screen.getByRole('tabpanel', { name: 'Conversation' });
    expect(within(panel).getByRole('heading', { name: 'Not started yet' })).toBeInTheDocument();
    expect(panel).toHaveTextContent('This task is in the backlog.');
  });
});

// The day's team budget has one global place, the status bar (Manager, frame 120: it showed in three places at once).
describe('the team budget', () => {
  it('is in the status bar and not in the title bar', () => {
    render(<CalmFrame opensOn="task" workspace={{ ...ws, spendToday: '439k of 2M team budget', budget: { used: 439_000, limit: 2_000_000, estimated: false } }} />);
    expect(within(screen.getByRole('banner')).queryByText(/team budget/)).toBeNull();
    expect(within(screen.getByRole('banner')).queryByRole('progressbar')).toBeNull();
    expect(within(status()).getByRole('button', { name: 'Spend today 439k of 2M team budget' })).toBeInTheDocument();
  });
});

// The tour labels its fixture content (Manager, 7 Dec): when the desktop harness marks the page as demo data, the status
// bar says so on every screen; a normal launch never shows the badge.
describe('the demo data badge', () => {
  afterEach(() => { delete (window as { tillerDemo?: boolean }).tillerDemo; });

  it('labels the status bar when the page is marked as demo data', async () => {
    (window as { tillerDemo?: boolean }).tillerDemo = true;
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(await within(status()).findByText('Demo data')).toBeInTheDocument();
  });

  it('shows no badge on a normal launch', () => {
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(within(status()).queryByText('Demo data')).toBeNull();
  });
});

describe('the composer context ring', () => {
  it('draws a ring labelled with the share of context used when the session reports it', () => {
    render(<ChatView conversation={chat} onAnswer={() => {}} />);
    expect(screen.getByRole('img', { name: '42% of context used' })).toBeInTheDocument();
  });

  it('draws no ring when the session reports no context', () => {
    render(<ChatView conversation={bare} onAnswer={() => {}} />);
    expect(screen.queryByRole('img', { name: /of context used/ })).toBeNull();
  });
});

// Sweep T8 (14 Dec): a lane task with no edits said "Applied edits +0 −0 in 0 files. Their diffs have not been read yet."
// and carried a "+0 −0" chip. Nothing applied reads as nothing applied.
describe('a task with no applied edits', () => {
  it('says so in plain words, with no zero counts in the header', async () => {
    const user = userEvent.setup();
    const none: CalmWorkspace = { ...ws, tasks: [{ ...ws.tasks[0], added: 0, removed: 0, files: 0 }] };
    render(<CalmFrame opensOn="task" workspace={none} />);
    expect(within(head()).queryByText(/^\+0/)).toBeNull();
    await user.click(tab(/Changes/));
    expect(screen.getByRole('tabpanel', { name: /Changes/ })).toHaveTextContent('No verified edits in this task yet.');
    expect(screen.queryByText(/Their diffs have not been read/)).toBeNull();
  });
});

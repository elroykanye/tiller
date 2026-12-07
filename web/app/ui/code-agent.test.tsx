// Code phase 2 (TILLER-FULL-BUILD-PLAN 3.6): the agent's pending edits shown in Code with Accept, Reject and Ask about
// this, and the bottom pane: Terminal, Problems, Tasks and Agent log. The edits and the log are the task's own
// conversation as the engine reports it; Problems and Tasks need engine checks that do not exist yet, so they say why.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { ChatEntry } from './conversation';
import { CodeAgentEdits, CodeBottomPane } from './code-agent';

// jsdom draws no canvas: the bottom pane's real terminal runs on a stand-in xterm here (native smoke drives the real one).
vi.mock('@xterm/xterm', () => ({ Terminal: class { cols = 80; rows = 24; options = {}; loadAddon() {} open() {} dispose() {} focus() {} write() {} onData() { return { dispose() {} }; } } }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

afterEach(() => vi.unstubAllGlobals());
const file = { path: 'src/session.rs', status: 'modified' as const, added: 2, removed: 1, lines: [
  { kind: 'context' as const, old: 1, new: 1, text: 'fn restore() {' },
  { kind: 'removed' as const, old: 2, new: null, text: '  first()' },
  { kind: 'added' as const, old: null, new: 2, text: '  wanted()' },
  { kind: 'added' as const, old: null, new: 3, text: '  .or(first())' },
] };
const entries: ChatEntry[] = [
  { kind: 'tool', id: 't1', tool: 'read', target: 'src/tabs.rs', running: false, meta: '88 lines' },
  { kind: 'tool', id: 't2', tool: 'bash', target: 'cargo test', running: false, failed: true, note: 'error[E0425]' },
  { kind: 'ask-edit', id: 'e1', file, answer: null },
  { kind: 'ask-edit', id: 'e0', file: { ...file, path: 'src/old.rs' }, answer: 'Allowed' },
];

describe('the agent’s pending edits in Code', () => {
  it('shows each edit still waiting, with its file and size, and answers it as the chat card does', async () => {
    const onAnswer = vi.fn();
    const user = userEvent.setup();
    render(<CodeAgentEdits entries={entries} onAnswer={onAnswer} onAsk={() => {}} />);
    const bars = screen.getAllByRole('group', { name: /^Agent edit / });
    expect(bars).toHaveLength(1);
    expect(bars[0]).toHaveTextContent('src/session.rs');
    expect(bars[0]).toHaveTextContent('Edit 1 of 1');
    expect(bars[0]).toHaveTextContent('+2 −1');
    await user.click(within(bars[0]).getByRole('button', { name: 'Accept' }));
    expect(onAnswer).toHaveBeenCalledWith('e1', 'Allowed');
    await user.click(within(bars[0]).getByRole('button', { name: 'Reject' }));
    expect(onAnswer).toHaveBeenCalledWith('e1', 'Rejected');
  });

  it('asks about an edit with its changed lines as context', async () => {
    const onAsk = vi.fn();
    const user = userEvent.setup();
    render(<CodeAgentEdits entries={entries} onAnswer={() => {}} onAsk={onAsk} />);
    await user.click(screen.getByRole('button', { name: 'Ask about this' }));
    expect(onAsk).toHaveBeenCalledWith('src/session.rs', '-  first()\n+  wanted()\n+  .or(first())', 2, 3);
  });

  it('shows nothing when no edit waits', () => {
    render(<CodeAgentEdits entries={entries.filter((e) => e.kind !== 'ask-edit')} onAnswer={() => {}} onAsk={() => {}} />);
    expect(screen.queryAllByRole('group', { name: /^Agent edit / })).toHaveLength(0);
  });
});

describe('the bottom pane', () => {
  it('lists the task’s tool calls in the Agent log, failures marked', async () => {
    const user = userEvent.setup();
    render(<CodeBottomPane project="p1" entries={entries} />);
    await user.click(screen.getByRole('tab', { name: 'Agent log' }));
    const log = screen.getByRole('list', { name: 'Agent log' });
    const rows = within(log).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('read src/tabs.rs');
    expect(rows[0]).toHaveTextContent('88 lines');
    expect(rows[1]).toHaveTextContent('bash cargo test');
    expect(rows[1]).toHaveTextContent('failed');
  });

  it('shows Problems and Fix all disabled with the reason, never a made-up count', async () => {
    const user = userEvent.setup();
    render(<CodeBottomPane project="p1" entries={entries} />);
    expect(screen.getByRole('tab', { name: 'Problems' })).not.toHaveTextContent(/\d/);
    await user.click(screen.getByRole('tab', { name: 'Problems' }));
    const fix = screen.getByRole('button', { name: 'Fix all with agent' });
    expect(fix).toBeDisabled();
    expect(fix).toHaveAccessibleDescription(/engine does not run the project's checks on save yet/);
  });

  it('shows Tasks with the reason it waits', async () => {
    const user = userEvent.setup();
    render(<CodeBottomPane project="p1" entries={entries} />);
    await user.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(screen.getByRole('tabpanel', { name: 'Tasks' })).toHaveTextContent(/engine does not list the project's scripts yet/);
  });

  it('opens on the Terminal, run in the project folder', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    render(<CodeBottomPane project="p1" entries={entries} />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    // A real shell (Elroy, 7 Dec), not the old one-command runner with its 25-second limit.
    expect(screen.queryByRole('textbox', { name: 'Command' })).toBeNull();
    expect(screen.queryByText(/25 seconds/)).toBeNull();
    expect(await screen.findByRole('region', { name: 'Interactive terminal' })).toBeInTheDocument();
  });
});

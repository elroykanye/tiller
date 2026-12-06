// The Calm conversation: the feed, the prompt cards that wait on you (edit, command, plan), and the composer with the
// prototype's keys (Enter send, Alt Enter queue, Shift Tab mode, Esc stop).
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatView } from './chat';
import { parseUnifiedDiff, type Conversation, type PermissionMode } from './conversation';

const file = parseUnifiedDiff(`diff --git a/crates/desktop/src/session.rs b/crates/desktop/src/session.rs
--- a/crates/desktop/src/session.rs
+++ b/crates/desktop/src/session.rs
@@ -45,2 +45,3 @@
-    state.active = saved.first().map(|t| t.id);
+    let wanted = saved_active(&state.project);
+    state.active = saved.iter().find(|t| Some(t.id) == wanted).map(|t| t.id);
     state.mark_restored();
`)[0];

const base = (over: Partial<Conversation> = {}): Conversation => ({
  running: false,
  contextPercent: 24,
  entries: [
    { kind: 'you', id: 'm0', text: 'Restore should reopen the tab I had open.' },
    { kind: 'tool', id: 't0', tool: 'Read', target: 'crates/desktop/src/session.rs', running: false },
    { kind: 'say', id: 'm1', by: 'GPT', text: 'saved_active() is a stub; I will read the saved id.' },
    { kind: 'ask-edit', id: 'e1', file, answer: null },
  ],
  ...over,
});

function Harness({ start, onSend, onQueue, onStop }: {
  start: Conversation; onSend?: (t: string) => void; onQueue?: (t: string) => void; onStop?: () => void;
}) {
  const [c, setC] = useState(start);
  const [mode, setMode] = useState<PermissionMode>('ask_edits');
  return (
    <ChatView conversation={c} model="GPT-5 Codex" mode={mode} onModeChange={setMode} onSend={onSend} onQueue={onQueue} onStop={onStop}
      onAnswer={(id, answer) => setC((x) => ({ ...x, entries: x.entries.map((e) => (e.id === id && 'answer' in e ? { ...e, answer } : e)) }))} />
  );
}

describe('the conversation feed', () => {
  it('shows your message, the tool call with its target, and the reply', () => {
    render(<Harness start={base()} />);
    const feed = screen.getByRole('log', { name: 'Conversation' });
    expect(within(feed).getByText('Restore should reopen the tab I had open.')).toBeInTheDocument();
    expect(within(feed).getByText('crates/desktop/src/session.rs', { selector: 'code' })).toBeInTheDocument();
    expect(within(feed).getByText(/saved_active\(\) is a stub/)).toBeInTheDocument();
  });

  it('shows a pending edit as a card waiting on you, with its diff and counts', () => {
    render(<Harness start={base()} />);
    const card = screen.getByRole('group', { name: /Edit crates\/desktop\/src\/session.rs/ });
    expect(card).toHaveAttribute('data-asking', 'true');
    expect(card).toHaveTextContent('+2');
    expect(card).toHaveTextContent('−1');
    expect(within(card).getAllByRole('row').filter((r) => r.getAttribute('data-kind') === 'added')).toHaveLength(2);
    expect(within(card).getByText('Apply this edit?')).toBeInTheDocument();
  });

  it('answers an edit with Allow, and the card then states the answer with no buttons', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    const card = screen.getByRole('group', { name: /Edit crates/ });
    expect(within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Reject', 'Allow all edits', 'Allow ↵']);
    await user.click(within(card).getByRole('button', { name: 'Allow ↵' }));
    expect(card).toHaveAttribute('data-asking', 'false');
    expect(card).toHaveTextContent('Allowed');
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });

  it('allows the waiting edit with Enter when you are not typing', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('group', { name: /Edit crates/ })).toHaveTextContent('Allowed');
  });

  it('asks before running a command, with Deny, Always allow and Allow once', async () => {
    const user = userEvent.setup();
    render(<Harness start={base({ entries: [{ kind: 'ask-command', id: 'c1', command: 'npm install ics', why: 'Calendar export needs it.', answer: null }] })} />);
    const card = screen.getByRole('group', { name: /Run a command/ });
    expect(card).toHaveTextContent('$ npm install ics');
    await user.click(within(card).getByRole('button', { name: 'Deny' }));
    expect(card).toHaveTextContent('Denied');
  });

  it('asks to approve a plan, listing its steps', async () => {
    const user = userEvent.setup();
    render(<Harness start={base({ entries: [{ kind: 'ask-plan', id: 'p1', by: 'GPT', steps: ['Read the saved id', 'Fall back to the first tab'], answer: null }] })} />);
    const card = screen.getByRole('group', { name: /Plan/ });
    expect(within(card).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Read the saved id', 'Fall back to the first tab']);
    await user.click(within(card).getByRole('button', { name: /Approve plan/ }));
    expect(card).toHaveTextContent('Approved');
  });
});

describe('the composer', () => {
  it('sends with Enter, keeps Shift Enter as a new line, and clears after sending', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<Harness start={base()} onSend={onSend} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'first{Shift>}{Enter}{/Shift}second{Enter}');
    expect(onSend).toHaveBeenCalledWith('first\nsecond');
    expect(box).toHaveValue('');
  });

  it('queues with Alt Enter while the agent runs, and says how to steer', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onQueue = vi.fn();
    render(<Harness start={base({ running: true })} onSend={onSend} onQueue={onQueue} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(box).toHaveAttribute('placeholder', expect.stringContaining('Steer the agent, or queue a follow-up with Alt ↵'));
    await user.type(box, 'then the tests{Alt>}{Enter}{/Alt}');
    expect(onQueue).toHaveBeenCalledWith('then the tests');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('cycles the permission mode with Shift Tab and with the mode chip', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    const chip = screen.getByRole('button', { name: /Permission mode/ });
    expect(chip).toHaveTextContent('Ask before edits');
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(chip).toHaveTextContent('Allow edits');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    await user.click(chip);
    expect(chip).toHaveTextContent('Plan first');
    await user.click(chip);
    await user.click(chip);
    expect(chip).toHaveTextContent('Ask before edits');
  });

  it('stops the agent with Esc while it runs, and not when idle', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    const { unmount } = render(<Harness start={base({ running: true })} onStop={onStop} />);
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Escape}');
    expect(onStop).toHaveBeenCalledTimes(1);
    unmount();
    const idleStop = vi.fn();
    render(<Harness start={base({ running: false })} onStop={idleStop} />);
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Escape}');
    expect(idleStop).not.toHaveBeenCalled();
  });

  it('shows the context in use when measured, and nothing when it is not', () => {
    const { unmount } = render(<Harness start={base({ contextPercent: 24 })} />);
    expect(screen.getByText('24% of context used')).toBeInTheDocument();
    unmount();
    render(<Harness start={base({ contextPercent: null })} />);
    expect(screen.queryByText(/of context used/)).not.toBeInTheDocument();
  });

  it('lists its keys under the box', () => {
    render(<Harness start={base()} />);
    const hints = screen.getByRole('note', { name: 'Composer keys' });
    for (const k of ['send', 'queue', 'mode', 'stop']) expect(hints).toHaveTextContent(k);
  });
});

describe('controls the engine has no route for yet (engine request 9)', () => {
  it('disables sending and says why when there is no send route', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription(/not connected yet/i);
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(box).toHaveAttribute('placeholder', expect.stringMatching(/^Sending is not connected yet/));
    await user.type(box, 'hello{Enter}');
    expect(box).toHaveValue('hello');
  });

  it('marks queue and stop as not connected when their routes are missing, and Esc and Alt Enter do nothing', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    render(<Harness start={base({ running: true })} onSend={onSend} />);
    const hints = screen.getByRole('note', { name: 'Composer keys' });
    expect(within(hints).getByText(/queue/).closest('[data-unavailable]')).toHaveAttribute('data-unavailable', 'true');
    expect(within(hints).getByText(/stop/).closest('[data-unavailable]')).toHaveAttribute('data-unavailable', 'true');
    expect(within(hints).getByText(/send/).closest('[data-unavailable]')).toHaveAttribute('data-unavailable', 'false');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'later{Alt>}{Enter}{/Alt}');
    expect(onSend).not.toHaveBeenCalled();
    expect(box).toHaveValue('later');
  });
});

describe('a command card with the inbox item own choices', () => {
  it('offers exactly those choices, the first as the primary on the right', async () => {
    const user = userEvent.setup();
    render(<Harness start={base({ entries: [{ kind: 'ask-command', id: 'c1', command: 'npm install ics', why: 'Small package.', answer: null,
      choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] }] })} />);
    const card = screen.getByRole('group', { name: /Run a command/ });
    expect(within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Deny', 'Allow once ↵']);
    await user.click(within(card).getByRole('button', { name: 'Deny' }));
    expect(card).toHaveTextContent('Deny');
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });
});

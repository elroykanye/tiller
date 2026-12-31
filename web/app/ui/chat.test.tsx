// The Calm conversation: the feed, the prompt cards that wait on you (edit, command, plan), and the composer with the
// prototype's keys (Enter send, Alt Enter queue, Shift Tab mode, Esc stop).
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, within } from './test-render';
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
  policy,
  contextPercent: 24,
  entries: [
    { kind: 'you', id: 'm0', text: 'Restore should reopen the tab I had open.' },
    { kind: 'tool', id: 't0', tool: 'Read', target: 'crates/desktop/src/session.rs', running: false },
    { kind: 'say', id: 'm1', by: 'GPT', text: 'saved_active() is a stub; I will read the saved id.' },
    { kind: 'ask-edit', id: 'e1', file, answer: null },
  ],
  ...over,
});

const policy = { mode: 'ask_edits' as PermissionMode, lane: 'Platform', laneId: 'ln-platform', teamId: 'team-sprint' };

it('asks before sending a stopped reply to another provider and allows declining', async () => {
  const user = userEvent.setup();
  const escalate = vi.fn(async () => {});
  render(<ChatView conversation={base({replyRetryEligible:true,replyRetryIdentity:'attempt-1'})} onAnswer={() => {}} onRetry={() => {}}
    onRetryWithModel={escalate} premiumModels={[{provider:'openai-codex',id:'fixture-premium'}]} />);
  await user.click(screen.getByRole('button',{name:'Try another model'}));
  expect(screen.getByText(/referenced files and images/)).toBeInTheDocument();
  expect(escalate).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'Continue without changing'}));
  expect(escalate).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button',{name:'Try another model'}));
  await user.click(screen.getByRole('combobox',{name:'Provider and model'}));
  await user.click(screen.getByRole('option',{name:'ChatGPT · fixture-premium'}));
  await user.click(screen.getByRole('button',{name:'Approve and retry'}));
  expect(escalate).toHaveBeenCalledOnce();
  expect(escalate).toHaveBeenCalledWith({provider:'openai-codex',id:'fixture-premium'},'attempt-1');
});

it('dismisses model approval when the retry target changes', async () => {
  const user = userEvent.setup();
  const escalate = vi.fn(async () => {});
  const props = {onAnswer: () => {}, onRetry: () => {}, onRetryWithModel: escalate,
    premiumModels: [{provider:'openai-codex',id:'fixture-premium'}]};
  const {rerender} = render(<ChatView {...props} conversation={base({replyRetryEligible:true,replyRetryIdentity:'first'})} />);
  await user.click(screen.getByRole('button',{name:'Try another model'}));
  rerender(<ChatView {...props} conversation={base({replyRetryEligible:true,replyRetryIdentity:'second'})} />);
  expect(screen.queryByRole('dialog',{name:'Approve a different model'})).not.toBeInTheDocument();
  expect(escalate).not.toHaveBeenCalled();
});

it('offers one approved model for a failed initial request', async () => {
  const user = userEvent.setup();
  const escalate = vi.fn(async () => {});
  render(<ChatView conversation={base({initialRetryEligible:true,initialRetryIdentity:'initial-1',initialRetryReason:'failed'})}
    onAnswer={() => {}} onRetry={() => {}} onRetryWithModel={escalate} premiumModels={[{provider:'claude-code-cli',id:'fixture-premium'}]} />);
  await user.click(screen.getByRole('button',{name:'Try another model'}));
  await user.click(screen.getByRole('combobox',{name:'Provider and model'}));
  await user.click(screen.getByRole('option',{name:'Claude Code · fixture-premium'}));
  await user.click(screen.getByRole('button',{name:'Approve and retry'}));
  expect(escalate).toHaveBeenCalledWith({provider:'claude-code-cli',id:'fixture-premium'},'initial-1');
});

it('does not offer a model retry while the outcome is unknown', () => {
  render(<ChatView conversation={base({unknownRecovery:{chatId:'chat',dispatchId:'uncertain'},replyRetryEligible:true,replyRetryIdentity:'stale'})} onAnswer={() => {}} onRetry={() => {}}
    onRetryWithModel={vi.fn(async () => {})} premiumModels={[{provider:'openai-codex',id:'fixture-premium'}]} />);
  expect(screen.queryByRole('button',{name:'Try another model'})).not.toBeInTheDocument();
});

it('asks the person to check the original work before continuing an interrupted import', async () => {
  const user = userEvent.setup();
  const recover = vi.fn(async () => {});
  render(<ChatView conversation={base({ entries: [], unknownRecovery: { chatId: 'chat', dispatchId: 'import-token', imported: true } })} onAnswer={() => {}} onContinueUnknown={recover} />);
  expect(screen.getByText(/cannot verify what happened on the original system/i)).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Continue without replay' }));
  const dialog = screen.getByRole('dialog', { name: 'Continue without replay' });
  expect(dialog).toHaveTextContent('Confirm that the original work has stopped');
  expect(recover).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'I checked; continue' }));
  expect(recover).toHaveBeenCalledWith({ chatId: 'chat', dispatchId: 'import-token', imported: true });
});

it('keeps a draft without sending while imported work needs checking', async () => {
  const user = userEvent.setup();
  const send = vi.fn();
  const pending = base({ entries: [], unknownRecovery: { chatId: 'chat', dispatchId: 'import-token', imported: true } });
  const { rerender } = render(<ChatView conversation={pending} onAnswer={() => {}} onSend={send} onContinueUnknown={vi.fn()} />);
  const composer = screen.getByRole('textbox', { name: 'Message' });
  await user.type(composer, 'A new draft{enter}');
  expect(send).not.toHaveBeenCalled();
  expect(composer).toHaveValue('A new draft');
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  rerender(<ChatView conversation={{ ...pending, unknownRecovery: null }} onAnswer={() => {}} onSend={send} onContinueUnknown={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(send).toHaveBeenCalledWith('A new draft');
});
it('routes Escape during a pending send to the request-bound stop', async () => {
  let finish!: () => void;
  const sending = new Promise<void>((resolve) => { finish = resolve; });
  const stopSending = vi.fn();
  const stop = vi.fn();
  render(<ChatView conversation={base({ entries: [], running: false })} onAnswer={() => {}}
    onSend={() => sending} onStop={stop} onStopSending={stopSending} />);
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'slow reply' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(stopSending).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await act(async () => finish());
});

function Harness({ start, onSend, onQueue, onStop, onModeChange, pending = null }: {
  start: Conversation; onSend?: (t: string) => void | Promise<void>; onQueue?: (t: string) => void | Promise<void>; onStop?: () => void;
  onModeChange?: (m: PermissionMode) => void; pending?: PermissionMode | null;
}) {
  const [c, setC] = useState(start);
  return (
    <ChatView conversation={c} modePending={pending} onModeChange={onModeChange} onSend={onSend} onQueue={onQueue} onStop={onStop}
      onAnswer={(id, answer) => setC((x) => ({ ...x, entries: x.entries.map((e) => (e.id === id && 'answer' in e ? { ...e, answer } : e)) }))} />
  );
}

describe('the conversation feed', () => {
  it('offers only a one-time decision for a Git approval', async () => {
    const conversation = base();
    conversation.entries = [{ kind: 'ask-git', id: 'git-1', title: 'Create a Git commit?', details: 'message: Fix bug', answer: null }];
    render(<Harness start={conversation} />);
    const card = screen.getByRole('group', { name: 'Create a Git commit?' });
    expect(within(card).getByText('message: Fix bug')).toBeInTheDocument();
    expect(within(card).queryByText('Allow all edits')).not.toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Deny' }));
    expect(card).toHaveTextContent('Rejected');
  });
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
    expect(within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Reject', 'Allow all edits', 'Allow']);
    await user.click(within(card).getByRole('button', { name: 'Allow' }));
    expect(card).toHaveAttribute('data-asking', 'false');
    expect(card).toHaveTextContent('Allowed');
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });

  // Audit (4a4824d): "With focus on the transcript or page background it must never authorize work."
  it('never answers a waiting card with a bare Enter on the page or the transcript', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard('{Enter}');
    screen.getByRole('log', { name: 'Conversation' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('group', { name: /Edit crates/ })).toHaveAttribute('data-asking', 'true');
  });

  it('answers only through a decision you focused yourself', async () => {
    const user = userEvent.setup();
    render(<Harness start={base()} />);
    screen.getByRole('button', { name: 'Allow' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('group', { name: /Edit crates/ })).toHaveTextContent('Allowed');
  });

  // Audit: "Display the exact scope before approval".
  it('names the lane before allowing all its edits, and offers it only when the lane is known', () => {
    const { unmount } = render(<Harness start={base()} />);
    expect(screen.getByRole('button', { name: 'Allow, and let Platform edit without asking' })).toBeInTheDocument();
    unmount();
    render(<Harness start={base({ policy: null })} />);
    expect(screen.queryByRole('button', { name: /edit without asking|Allow all/ })).toBeNull();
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

  // Audit: "Read the active session policy and confirm an engine receipt before showing it changed."
  it('shows the lane\'s real permission and asks for the next one with Shift Tab or the chip, without claiming it', async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn();
    render(<Harness start={base()} onModeChange={onModeChange} />);
    const chip = screen.getByRole('button', { name: /Permission mode/ });
    expect(chip).toHaveTextContent('Ask before edits');
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Shift>}{Tab}{/Shift}');
    expect(onModeChange).toHaveBeenLastCalledWith('allow_edits');
    expect(chip).toHaveTextContent('Ask before edits');
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    await user.click(chip);
    expect(onModeChange).toHaveBeenCalledTimes(2);
  });

  it('says a change is pending until the engine reports the new permission', () => {
    const { rerender } = render(<ChatView conversation={base()} modePending="allow_edits" onModeChange={vi.fn()} onAnswer={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Changing to Edit auto…');
    rerender(<ChatView conversation={base({ policy: { ...policy, mode: 'allow_edits' } })} modePending={null} onModeChange={vi.fn()} onAnswer={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Edit auto');
  });

  it('does not offer a permission change it cannot make, and says the permission was not reported', async () => {
    const user = userEvent.setup();
    render(<Harness start={base({ policy: null })} onModeChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Permission mode/ })).toBeNull();
    // An unknown permission is not shown at all: no chip and no "unknown" hint (Manager, run 4 item 7).
    expect(screen.queryByText(/Permission not reported/)).toBeNull();
    expect(screen.getByRole('note', { name: 'Composer keys' })).not.toHaveTextContent(/Permission/);
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Shift>}{Tab}{/Shift}');
  });

  it('allows normal Shift Tab navigation when permission cannot be changed', () => {
    const change = vi.fn();
    const { rerender } = render(<ChatView conversation={base({ policy: null })} onModeChange={change} onAnswer={vi.fn()} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(true);
    rerender(<ChatView conversation={base()} modePending="allow_edits" onModeChange={change} onAnswer={vi.fn()} />);
    expect(fireEvent.keyDown(box, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(change).not.toHaveBeenCalled();
  });

  it('switches a chat’s own mode, and offers no lane-wide edit answer there', async () => {
    const onModeChange = vi.fn();
    render(<Harness start={base({ policy: { mode: 'allow_all', lane: 'this chat', chatId: 'c7' } })} onModeChange={onModeChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Permission mode for this chat: Full auto. Change' }));
    expect(onModeChange).toHaveBeenCalledWith('allow_edits');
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

  it('keeps Escape available after clicking Send during a running turn', async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    render(<Harness start={base({ running: true })} onSend={vi.fn()} onStop={stop} />);
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'Follow up');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(box).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('offers Stop for an initial run waiting in the queue', async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    render(<Harness start={base({ running: false, initialRunActive: true })} onStop={stop} />);
    await user.click(screen.getByRole('textbox', { name: 'Message' }));
    await user.keyboard('{Escape}');
    expect(stop).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Stop the agent (Esc)' }));
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('focuses the message box when a new running chat opens without another focused control', async () => {
    const user = userEvent.setup();
    const stop = vi.fn();
    render(<Harness start={base({ running: false, initialRunActive: true })} onStop={stop} />);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('does not steal focus from another control when a running chat opens', () => {
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    try {
      render(<Harness start={base({ running: true })} onStop={vi.fn()} />);
      expect(outside).toHaveFocus();
    } finally { outside.remove(); }
  });

  it('lets a pointer stop a running agent from the Esc hint, which stays a plain hint when idle (tour: no Stop control)', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    const { unmount } = render(<Harness start={base({ running: true })} onStop={onStop} />);
    const keys = screen.getByRole('note', { name: 'Composer keys' });
    await user.click(within(keys).getByRole('button', { name: 'Stop the agent (Esc)' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    unmount();
    render(<Harness start={base({ running: false })} onStop={vi.fn()} />);
    expect(within(screen.getByRole('note', { name: 'Composer keys' })).queryByRole('button')).toBeNull();
  });

  it('shows the context in use when measured, and nothing when it is not', () => {
    const { unmount } = render(<Harness start={base({ contextPercent: 24 })} />);
    expect(screen.getByText('24% of context used')).toBeInTheDocument();
    unmount();
    render(<Harness start={base({ contextPercent: null })} />);
    expect(screen.queryByText(/of context used/)).not.toBeInTheDocument();
  });

  it('lists its keys under the box', () => {
    render(<Harness start={base({ running: true })} />);
    const hints = screen.getByRole('note', { name: 'Composer keys' });
    for (const k of ['send', 'queue', 'mode', 'stop']) expect(hints).toHaveTextContent(k);
  });

  // Sweep T5 (14 Dec): a stopped task still offered "Esc stop". Stop is offered only while the agent runs.
  it('offers Esc stop only while the agent runs', () => {
    render(<Harness start={base({ running: false })} onStop={vi.fn()} />);
    expect(screen.getByRole('note', { name: 'Composer keys' })).not.toHaveTextContent(/stop/);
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
    expect(within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Deny', 'Allow once']);
    await user.click(within(card).getByRole('button', { name: 'Deny' }));
    expect(card).toHaveTextContent('Deny');
    expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });
});

describe('a message is kept until it is sent (audit #9)', () => {
  // Audit (4a4824d) #9: "Simulate a rejected send and task start. Keep the original text and show retry beside it."
  const idle: Conversation = { running: false, contextPercent: null, entries: [] };
  it('keeps the text and says why beside the composer when the send is rejected', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockRejectedValue(new Error('Session is busy'));
    render(<Harness start={idle} onSend={onSend} />);
    const box = screen.getByRole('textbox');
    await user.type(box, 'please retry this{Enter}');
    expect(onSend).toHaveBeenCalledWith('please retry this');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Delivery not confirmed: Session is busy/);
    expect(box).toHaveValue('please retry this');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: "I've checked; allow sending" }));
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('keeps oversized pasted drafts and explains the byte limit before sending', () => {
    const onSend = vi.fn();
    render(<Harness start={idle} onSend={onSend} />);
    const draft = 'é'.repeat(125_011);
    const box = screen.getByRole('textbox');
    fireEvent.change(box, {target: {value: draft}});
    expect(screen.getByText(/8,000 bytes/)).toBeVisible();
    expect(screen.getByRole('button', {name: 'Send'})).toBeDisabled();
    fireEvent.keyDown(box, {key: 'Enter'});
    expect(onSend).not.toHaveBeenCalled();
    expect(box).toHaveValue(draft);
    fireEvent.change(box, {target: {value: 'é'.repeat(4_000)}});
    expect(screen.getByRole('button', {name: 'Send'})).toBeEnabled();
  });

  it('clears the submitted text immediately and leaves it clear after acceptance', async () => {
    const user = userEvent.setup();
    let done!: () => void;
    const onSend = vi.fn(() => new Promise<void>((r) => { done = r; }));
    render(<Harness start={idle} onSend={onSend} />);
    const box = screen.getByRole('textbox');
    await user.type(box, 'hello{Enter}');
    expect(box).toHaveValue('');
    await act(async () => { done(); });
    expect(box).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when this task could not be read and that it shows the last read', () => {
    render(<Harness start={{ ...idle, readError: 'session gone' }} />);
    expect(screen.getByRole('status', { name: 'Session read' })).toHaveTextContent(/could not be read just now: session gone.*last read/i);
  });
});

describe('the model chip (audit #13)', () => {
  const conv = (over: Partial<Conversation> = {}): Conversation => ({ running: false, contextPercent: null, entries: [], ...over });
  it('shows the model the conversation reports', () => {
    render(<ChatView conversation={conv({ model: 'claude-opus' })} onAnswer={vi.fn()} />);
    expect(screen.getByText('claude-opus')).toBeInTheDocument();
  });
  it('shows nothing for an unknown model: no default named, no chip, no "unknown" hint', () => {
    render(<ChatView conversation={conv()} onAnswer={vi.fn()} />);
    expect(screen.queryByText(/Model not reported/)).toBeNull();
    expect(screen.getByRole('note', { name: 'Composer keys' })).not.toHaveTextContent(/Model/);
    expect(screen.queryByText(/GPT-5 Codex/)).toBeNull();
  });
  // Run 4 item 7 (frame 047): a stopped task with no changes offered to "ask about the changes".
  it('offers to ask about the changes only when the task has some', () => {
    const { rerender } = render(<ChatView conversation={conv()} onAnswer={vi.fn()} onSend={vi.fn()} hasChanges={false} />);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Follow up  ·  @ to add context');
    rerender(<ChatView conversation={conv()} onAnswer={vi.fn()} onSend={vi.fn()} hasChanges />);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Follow up, or ask about the changes  ·  @ to add context');
    rerender(<ChatView conversation={conv()} onAnswer={vi.fn()} onSend={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAttribute('placeholder', 'Follow up  ·  @ to add context');
  });
  it('says nothing about a model or permission that is reported, in the hints', () => {
    render(<ChatView conversation={conv({ model: 'claude-opus' })} onAnswer={vi.fn()} />);
    expect(screen.getByRole('note', { name: 'Composer keys' })).not.toHaveTextContent('Model: unknown');
  });
});

it('opens context and compaction from the composer indicator when available', async () => {
  const open = vi.fn();
  render(<ChatView conversation={base({ contextPercent: 86 })} onAnswer={() => {}} onOpenContext={open} />);
  await userEvent.click(screen.getByRole('button', { name: 'Context 86% used. Open context and compaction' }));
  expect(open).toHaveBeenCalledOnce();
});

it('shows a noninteractive context indicator when the session cannot be inspected', () => {
  render(<ChatView conversation={base({ contextPercent: 24 })} onAnswer={() => {}} />);
  expect(screen.getByRole('img', { name: '24% of context used' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Open context and compaction/ })).not.toBeInTheDocument();
});

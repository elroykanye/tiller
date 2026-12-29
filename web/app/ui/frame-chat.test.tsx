// The Conversation tab of the Calm frame shows the selected task's chat; a task without one keeps its note, and answers
// stay with their task when you switch away and back.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { sampleConversations } from './sample-chat';

const task = (title: RegExp) => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: title });

describe('the Conversation tab', () => {
  it('shows the task conversation with its waiting edit, and the note for a task without one', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
    await user.click(task(/Fix session restore/));
    const feed = screen.getByRole('log', { name: 'Conversation' });
    expect(within(feed).getByRole('group', { name: /Edit crates\/desktop\/src\/session.rs/ })).toHaveAttribute('data-asking', 'true');
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    await user.click(task(/Bundle PNG icon/));
    expect(screen.queryByRole('log', { name: 'Conversation' })).not.toBeInTheDocument();
  });

  it('keeps an answer with the task across a switch, and leaves Send disabled while the engine has no send route', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
    await user.click(task(/Fix session restore/));
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.click(task(/Bundle PNG icon/));
    await user.click(task(/Fix session restore/));
    const feed = screen.getByRole('log', { name: 'Conversation' });
    expect(within(feed).getByRole('group', { name: /Edit crates/ })).toHaveTextContent('Allowed');
  });
});

it('shows the command waiting in the team inbox on its task, with the item choices', async () => {
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} />);
  await user.click(task(/Calendar export/));
  const card = within(screen.getByRole('log', { name: 'Conversation' })).getByRole('group', { name: /Run a command/ });
  expect(card).toHaveTextContent('npm install ics@3.8');
  expect(within(card).getAllByRole('button').map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['Deny', 'Allow once']);
});

describe('changing the permission from the conversation', () => {
  // Audit (4a4824d): "Read the active session policy and confirm an engine receipt before showing it changed. Switch
  // between differently configured tasks and verify each label."
  const first = sampleWorkspace.tasks.find((t) => sampleConversations[t.id])!;
  const withPolicy = (mode: 'ask_edits' | 'allow_edits') => ({
    ...sampleConversations,
    [first.id]: { ...sampleConversations[first.id], policy: { mode, lane: 'Platform', laneId: 'ln-platform', teamId: 'team-sprint' } },
  });

  it('sends the lane change to the engine and shows it only once the engine reports it', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn();
    const { rerender } = render(<CalmFrame workspace={sampleWorkspace} conversations={withPolicy('ask_edits')} routes={{ onTeamCommand }} />);
    await user.click(task(new RegExp(first.title)));
    await user.click(screen.getByRole('button', { name: /Permission mode/ }));
    expect(onTeamCommand).toHaveBeenCalledWith('team-sprint', { kind: 'edit_lane', laneId: 'ln-platform', changes: { mode: 'allow_edits' } });
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Changing to Edit auto…');
    rerender(<CalmFrame workspace={sampleWorkspace} conversations={withPolicy('allow_edits')} routes={{ onTeamCommand }} />);
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Edit auto');
  });

  it('does not revive an old pending permission after a later external change', async () => {
    const user = userEvent.setup();
    const onTeamCommand = vi.fn();
    const view = render(<CalmFrame workspace={sampleWorkspace} conversations={withPolicy('ask_edits')} routes={{ onTeamCommand }} />);
    await user.click(task(new RegExp(first.title)));
    await user.click(screen.getByRole('button', { name: /Permission mode/ }));
    view.rerender(<CalmFrame workspace={sampleWorkspace} conversations={withPolicy('allow_edits')} routes={{ onTeamCommand }} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Edit auto'));
    view.rerender(<CalmFrame workspace={sampleWorkspace} conversations={withPolicy('ask_edits')} routes={{ onTeamCommand }} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Ask before edits'));
    expect(screen.getByRole('button', { name: /Permission mode/ })).toBeEnabled();
  });

  it('shows each task its own lane permission, not one shared value', async () => {
    const user = userEvent.setup();
    const [a, b] = sampleWorkspace.tasks.filter((t) => sampleConversations[t.id]);
    const conversations = {
      ...sampleConversations,
      [a.id]: { ...sampleConversations[a.id], policy: { mode: 'allow_edits' as const, lane: 'Platform', laneId: 'l1', teamId: 't' } },
      [b.id]: { ...sampleConversations[b.id], policy: { mode: 'plan_first' as const, lane: 'Docs', laneId: 'l2', teamId: 't' } },
    };
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} routes={{ onTeamCommand: vi.fn() }} />);
    await user.click(task(new RegExp(a.title)));
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Edit auto');
    await user.click(task(new RegExp(b.title)));
    expect(screen.getByRole('button', { name: /Permission mode/ })).toHaveTextContent('Plan');
  });
});

describe('a rejected send through the frame (audit #9)', () => {
  it('reaches the chat, which keeps the text and says why', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockRejectedValue(new Error('Session is busy'));
    render(<CalmFrame workspace={sampleWorkspace} conversations={sampleConversations} routes={{ onSend }} />);
    await user.click(task(/Fix session restore/));
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'keep me{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Delivery not confirmed: Session is busy');
    expect(box).toHaveValue('keep me');
  });
});

describe('each task shows its own session model (audit #13)', () => {
  it('a Claude task and a GPT task each show their own model, and no frame-wide default', async () => {
    const user = userEvent.setup();
    const [a, b] = sampleWorkspace.tasks;
    const conv = (model: string) => ({ running: false, contextPercent: null, entries: [], model });
    render(<CalmFrame workspace={sampleWorkspace} conversations={{ [a.id]: conv('claude-opus'), [b.id]: conv('gpt-5-codex') }} />);
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button', { name: new RegExp(a.title) })[0]);
    expect(screen.getByText('claude-opus')).toBeInTheDocument();
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getAllByRole('button', { name: new RegExp(b.title) })[0]);
    expect(screen.getByText('gpt-5-codex')).toBeInTheDocument();
    expect(screen.queryByText('claude-opus')).toBeNull();
  });
});

describe('a chat’s own mode (spec row 1: the mode switch on every chat)', () => {
  const withMode = { ...sampleConversations, explain: { running: false, contextPercent: null, entries: [], policy: { mode: 'allow_all' as const, lane: 'this chat', chatId: 'c-explain' } } };
  it('goes to the chat route, not a lane setting, and shows the change pending until the engine reports it', async () => {
    const user = userEvent.setup();
    const onChatMode = vi.fn(() => new Promise<void>(() => {}));
    const onTeamCommand = vi.fn();
    render(<CalmFrame workspace={sampleWorkspace} conversations={withMode} routes={{ onChatMode, onTeamCommand }} />);
    await user.click(task(/Explain the restore flow/));
    await user.click(screen.getByRole('button', { name: 'Permission mode for this chat: Full auto. Change' }));
    expect(onChatMode).toHaveBeenCalledWith('explain', 'allow_edits');
    expect(onTeamCommand).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Permission mode for this chat/ })).toBeDisabled();
  });
});

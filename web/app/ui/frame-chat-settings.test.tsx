// Elroy, 18 Dec, on the known gaps: the chosen model is forgotten at a restart, an open chat's model cannot be changed, and
// a chat cannot be renamed. Every value here is made up.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { mockSnapshot } from './teams-mock';
import { modelButton, pickModel } from './test-pick';

const piModels = [{ provider: 'openai-codex', id: 'gpt-5-codex' }, { provider: 'claude-code-cli', id: 'sonnet' }];
const team = { teams: [], templates: mockSnapshot.templates, models: piModels };
const conversations = { explain: { running: false, contextPercent: null, entries: [], model: 'gpt-5-codex' } };
const openExplain = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Explain the restore flow/ }));

beforeEach(() => localStorage.clear());

describe('the model chosen for new chats', () => {
  it('is kept for the next start, also after the window opens again', async () => {
    const user = userEvent.setup();
    const onStartTask = vi.fn();
    const first = render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask }} />);
    pickModel('sonnet', 'Claude');
    first.unmount();
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask }} />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName(/sonnet/));
    await user.type(screen.getByRole('textbox', { name: 'Start a chat' }), 'Plan the release{Enter}');
    expect(onStartTask).toHaveBeenCalledWith('Plan the release', 'Claude', undefined, 'sonnet');
  });

  it('falls back to what Pi lists when the saved model is gone', async () => {
    localStorage.setItem('tiller.model-pick.v1', JSON.stringify({ provider: 'zai', id: 'glm-5' }));
    render(<CalmFrame workspace={sampleWorkspace} team={team} routes={{ onStartTask: vi.fn() }} />);
    await waitFor(() => expect(modelButton()).toHaveAccessibleName(/ChatGPT/));
  });
});

describe('an open chat of its own', () => {
  it('offers its model in the composer and moves the chat to the one chosen', async () => {
    const user = userEvent.setup();
    const onChatModel = vi.fn(async () => {});
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: 'gpt-5-codex' }), onChatModel }} />);
    await openExplain(user);
    expect(modelButton()).toHaveAccessibleName(/gpt-5-codex/);
    pickModel('sonnet', 'Claude');
    await waitFor(() => expect(onChatModel).toHaveBeenCalledWith('explain', { provider: 'claude-code-cli', id: 'sonnet' }));
    expect(await screen.findByText('The new model answers from the next message.')).toBeInTheDocument();
  });

  it('keeps model progress and completion with the chat that requested the change', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const onChatModel = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: 'gpt-5-codex' }), onChatModel }} />);
    await openExplain(user);
    pickModel('sonnet', 'Claude');
    expect(await screen.findByText('Changing model…')).toBeInTheDocument();
    expect(modelButton()).toBeDisabled();
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Fix session restore/ }));
    finish();
    await waitFor(() => expect(onChatModel).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('The new model answers from the next message.')).not.toBeInTheDocument();
    await openExplain(user);
    expect(await screen.findByText('The new model answers from the next message.')).toBeInTheDocument();
  });

  it('shows a model change failure on the affected chat', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: 'gpt-5-codex' }), onChatModel: vi.fn().mockRejectedValue(new Error('Provider unavailable')) }} />);
    await openExplain(user);
    pickModel('sonnet', 'Claude');
    expect(await screen.findByText('Could not change model: Provider unavailable')).toBeInTheDocument();
  });

  it('drops the model notice once that next message is sent', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {});
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: 'gpt-5-codex' }), onChatModel: vi.fn(async () => {}), onSend }} />);
    await openExplain(user);
    pickModel('sonnet', 'Claude');
    expect(await screen.findByText('The new model answers from the next message.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Go on{Enter}');
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(screen.queryByText('The new model answers from the next message.')).toBeNull();
  });

  it('keeps the model note when the next message is refused', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn(async () => { throw new Error('The engine is busy.'); });
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: 'gpt-5-codex' }), onChatModel: vi.fn(async () => {}), onSend }} />);
    await openExplain(user);
    pickModel('sonnet', 'Claude');
    expect(await screen.findByText('The new model answers from the next message.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Go on{Enter}');
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(screen.getByText('The new model answers from the next message.')).toBeInTheDocument();
  });

  // Reviewer, 18 Dec: the chip describes the chat, so a model Pi does not list now is shown as it is, never replaced.
  it('names the chat’s own model when Pi does not list it now, and lists it again once Pi does', async () => {
    const user = userEvent.setup();
    const routes = { chatPick: () => ({ provider: 'claude-code-cli', id: 'claude-retired' }), onChatModel: vi.fn(async () => {}) };
    const view = render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team} routes={routes} />);
    await openExplain(user);
    expect(modelButton()).toHaveAccessibleName(/claude-retired · not available now/);
    expect(modelButton()).not.toHaveAccessibleName(/ChatGPT|gpt-5-codex/);
    const later = { ...team, models: [...team.models, { provider: 'claude-code-cli', id: 'claude-retired' }] };
    view.rerender(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={later} routes={routes} />);
    expect(modelButton()).toHaveAccessibleName(/claude-retired/);
    expect(modelButton()).not.toHaveAccessibleName(/not available now/);
  });

  it('names the chat’s own model, never the old run’s, when Pi lists no models at all', async () => {
    const user = userEvent.setup();
    const routes = { chatPick: () => ({ provider: 'claude-code-cli', id: 'claude-own' }), onChatModel: vi.fn(async () => {}) };
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={{ ...team, models: [], modelsProblem: 'Pi is not signed in.' }} routes={routes} />);
    await openExplain(user);
    const chip = screen.getByRole('note', { name: /claude-own · not available now/ });
    expect(chip).toHaveAccessibleDescription(/Pi is not signed in/);
    expect(document.querySelector('.c-crow')).not.toHaveTextContent('gpt-5-codex');
  });

  it('shows the model as a plain chip where the task is no chat of its own', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team} routes={{ chatPick: () => null, onChatModel: vi.fn() }} />);
    await openExplain(user);
    expect(screen.queryByRole('button', { name: /^Model:/ })).toBeNull();
    expect(document.querySelector('.c-crow .c-chip:not(.c-chip-mode)')).toHaveTextContent('gpt-5-codex');
  });

  it('can be renamed in place: Enter saves, Escape keeps the name', async () => {
    const user = userEvent.setup();
    const onRenameChat = vi.fn(async () => {});
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team}
      routes={{ chatPick: () => ({ provider: 'openai-codex', id: null }), onRenameChat }} />);
    await openExplain(user);
    await user.click(screen.getByRole('button', { name: 'Rename chat' }));
    await user.keyboard('{Escape}');
    expect(onRenameChat).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Explain the restore flow');
    await user.click(screen.getByRole('button', { name: 'Rename chat' }));
    const name = screen.getByRole('textbox', { name: 'Chat name' });
    await user.clear(name);
    await user.type(name, 'Restore flow notes{Enter}');
    expect(onRenameChat).toHaveBeenCalledWith('explain', 'Restore flow notes');
  });

  it('offers no rename where the task is no chat of its own', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} conversations={conversations} team={team} routes={{ chatPick: () => null, onRenameChat: vi.fn() }} />);
    await openExplain(user);
    expect(screen.queryByRole('button', { name: 'Rename chat' })).toBeNull();
  });
});

// The agent's work shown live (Elroy via Manager, 8 Dec: "Tiller's chat [shows] the agent's work live, like Pi in the
// terminal and the Claude Code extension"). While a turn runs, its steps sit above the reply in order: thinking as muted
// text that grows, each tool as a row with its name, summary, a spinner, tick or cross and the seconds taken, opening to
// its output. When the turn ends they fold into one line that opens them again; past turns read the same from the saved
// message. Fixture: steps-fixture.ts, shaped as the engine contract.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from './test-render';
import { ChatView } from './chat';
import { conversationFromNative, conversationFromRun, type ChatEntry, type Conversation } from './conversation';
import type { NativeConversation, Snapshot, SoloConversation } from '../../lib/teams-api';
import { soloConversations } from './teams-adapter';
import { foldSummary, readSteps } from './steps';
import { STEPS_DONE, STEPS_RUNNING } from './steps-fixture';
import type { Chat } from '../../lib/runner';

const you: ChatEntry = { kind: 'you', id: 'm0', text: 'Check the readme links.' };
const conv = (entries: ChatEntry[], running: boolean): Conversation => ({ running, model: 'GPT-5.5', contextPercent: null, entries });
const steps = () => screen.queryByRole('list', { name: 'Agent steps' });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-08T09:00:05.000Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('the steps of a running turn', () => {
  it('shows a stream limit problem even while other steps are visible', () => {
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING, streamProblem: 'Live work exceeded the buffer limit.' }} onAnswer={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Live work exceeded the buffer limit.');
  });

  it('shows thinking as muted text and each tool with its name, summary, state and seconds, in order', () => {
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    const list = steps()!;
    expect(list).not.toBeNull();
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].querySelector('.c-step-think')).toHaveTextContent('The readme has three links');
    expect(items[1]).toHaveTextContent('Read');
    expect(items[1].querySelector('b')).toHaveTextContent(/^Read$/);
    expect(items[1]).toHaveTextContent('README.md');
    expect(within(items[1]).getByLabelText('done')).toBeInTheDocument();
    expect(items[1]).toHaveTextContent('1 s');
    expect(items[2].querySelector('b')).toHaveTextContent(/^Run$/);
    expect(items[2]).toHaveTextContent('npm run check-links');
    expect(within(items[2]).getByLabelText('running')).toBeInTheDocument();
    expect(items[2]).toHaveTextContent('2 s');
  });

  it('counts a running tool’s seconds up from its start', async () => {
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    await act(async () => { vi.advanceTimersByTime(3_000); });
    expect(within(steps()!).getAllByRole('listitem')[2]).toHaveTextContent('5 s');
  });

  it('opens a tool row to its output in monospace, and marks output cut to its last lines', () => {
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: [STEPS_RUNNING[0], STEPS_RUNNING[1], STEPS_DONE[2]] }} onAnswer={() => {}} />);
    const row = within(steps()!).getByRole('button', { name: /Run npm run check-links/ });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/link 2 is broken/)).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    const out = screen.getByText(/link 2 is broken/);
    expect(out.closest('pre')).not.toBeNull();
    expect(screen.getByText('Earlier output not shown')).toBeInTheDocument();
    expect(within(row).getByLabelText('failed')).toBeInTheDocument();
  });

  it('explains the read-only project when a command cannot write', () => {
    const denied = { ...STEPS_DONE[2], output: 'bash: output.txt: Read-only file system\nCommand exited with code 1' };
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: [denied] }} onAnswer={() => {}} />);
    expect(screen.getByText(/Project commands run with a read-only view/)).toHaveTextContent('Pi can use its file-editing tools');
    fireEvent.click(within(steps()!).getByRole('button', { name: /Run npm run check-links/ }));
    expect(screen.getAllByText(/Project commands run with a read-only view/)).toHaveLength(1);
    expect(screen.getByText(/bash: output.txt: Read-only file system/)).toBeInTheDocument();
  });

  it('keeps the working row while the turn has no steps yet, and puts the streaming reply under the steps', () => {
    const view = render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: [] }} onAnswer={() => {}} />);
    expect(screen.getByRole('status', { name: 'Agent working' })).toHaveTextContent('Thinking');
    expect(steps()).toBeNull();
    view.rerender(<ChatView conversation={conv([you], true)} live={{ text: 'Two links are bro', activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    const list = steps()!;
    const reply = screen.getByRole('status', { name: 'Agent working' });
    expect(reply).toHaveTextContent('Two links are bro');
    expect(list.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('the steps of a finished turn', () => {
  it('explains a file conflict without requiring the user to open the tool output', () => {
    const conflict = { ...STEPS_DONE[2], tool: 'write', output: 'The file changed during review. Request approval again.' };
    const reply: ChatEntry = { kind: 'say', id: 'conflict', by: 'GPT', text: 'Could not apply the edit.', steps: [conflict] };
    render(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
    expect(screen.getByText(/Your newer changes were kept/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1 failed/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the explanation for a read-only command failure after the turn finishes', () => {
    const denied = { ...STEPS_DONE[2], output: 'bash: output.txt: Read-only file system' };
    const reply: ChatEntry = { kind: 'say', id: 'readonly', by: 'GPT', text: 'The command failed.', steps: [denied] };
    render(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
    expect(screen.getByText(/Project commands run with a read-only view/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1 failed/ })).toHaveAttribute('aria-expanded', 'true');
  });

  it('renders reply Markdown in the same format before and after settlement', () => {
    const text = [
      '## Review result',
      '',
      '- **Passed**',
      '',
      '```html',
      '<h1>Portfolio proof</h1>',
      '```',
      '',
      '<invoke_tool name="team_status">',
    ].join('\n');
    const view = render(<ChatView conversation={conv([you], true)}
      live={{ text, activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    const running = screen.getByRole('status', { name: 'Agent working' });
    expect(within(running).getByRole('heading', { level: 2, name: 'Review result' })).toBeInTheDocument();
    expect(within(running).getByText('<h1>Portfolio proof</h1>').closest('pre')).not.toBeNull();
    expect(running).not.toHaveTextContent('<invoke_tool');

    const reply: ChatEntry = { kind: 'say', id: 'm1', by: 'GPT', text, steps: STEPS_DONE };
    view.rerender(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Review result' })).toBeInTheDocument();
    expect(screen.getByText('Passed').closest('li')).not.toBeNull();
    expect(screen.getByText('<h1>Portfolio proof</h1>').closest('pre')).not.toBeNull();
    expect(screen.getByText('Wrote a team_status call as text. It did not run.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Thought for 12 s · 2 tools/ })).toBeInTheDocument();
  });

  it('fold into one line above the reply that opens them', () => {
    const reply: ChatEntry = { kind: 'say', id: 'm1', by: 'GPT', text: 'Link 2 is broken.', steps: STEPS_DONE };
    render(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
    const fold = screen.getByRole('button', { name: /Thought for 12 s · 2 tools/ });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(steps()).toBeNull();
    expect(fold.compareDocumentPosition(screen.getByText('Link 2 is broken.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(within(steps()!).getAllByRole('listitem')).toHaveLength(3);
  });

  it('reads past turns from the saved message’s steps', () => {
    const chat = { id: 'c1', title: 'Links', model: 'GPT', busy: false, messages: [
      { speaker: 'You', text: 'Check the readme links.' }, { speaker: 'GPT', text: 'Link 2 is broken.', steps: STEPS_DONE },
    ] } as unknown as Chat;
    const c = conversationFromRun(chat, []);
    expect(c.entries[1]).toMatchObject({ kind: 'say', text: 'Link 2 is broken.', steps: STEPS_DONE });
  });

  it('says what it measured and nothing it did not', () => {
    expect(foldSummary(STEPS_DONE)).toBe('Thought for 12 s · 2 tools · 1 failed');
    expect(foldSummary([STEPS_DONE[1]])).toBe('Worked for 1 s · 1 tool');
    expect(foldSummary([{ ...STEPS_DONE[0], startedAt: null, endedAt: null }])).toBe('Thought');
  });

  it('shows a tool failure while the completed work remains folded', () => {
    const reply: ChatEntry = { kind: 'say', id: 'm1', by: 'Claude', text: 'Finished.', steps: STEPS_DONE };
    render(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
    expect(screen.getByRole('button', { name: /2 tools · 1 failed/ })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('the feed while a turn streams', () => {
  const feedOf = () => screen.getByRole('log', { name: 'Conversation' });
  const place = (feed: HTMLElement, top: number) => {
    Object.defineProperty(feed, 'scrollHeight', { configurable: true, value: 2_000 });
    Object.defineProperty(feed, 'clientHeight', { configurable: true, value: 500 });
    feed.scrollTop = top;
  };

  it('stays pinned to the bottom as steps arrive', () => {
    const view = render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING.slice(0, 1) }} onAnswer={() => {}} />);
    const feed = feedOf();
    const scrollTo = vi.fn();
    feed.scrollTo = scrollTo as unknown as typeof feed.scrollTo;
    place(feed, 1_500);
    fireEvent.scroll(feed);
    view.rerender(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING.slice(0, 2) }} onAnswer={() => {}} />);
    expect(scrollTo).toHaveBeenCalledWith({ top: 2_000 });
  });

  it('follows the saved reply when its text grows in place', () => {
    const reply: ChatEntry = { kind: 'say', id: 'saved', by: 'GPT', text: 'Short reply.' };
    const onAnswer = vi.fn();
    const view = render(<ChatView conversation={conv([you, reply], false)} onAnswer={onAnswer} />);
    const feed = feedOf();
    const scrollTo = vi.fn();
    feed.scrollTo = scrollTo as unknown as typeof feed.scrollTo;
    place(feed, 1_500);
    fireEvent.scroll(feed);
    view.rerender(<ChatView conversation={conv([you, {...reply, text: 'The full saved reply is now available.'}], false)} onAnswer={onAnswer} />);
    expect(scrollTo).toHaveBeenCalledWith({top: 2_000});
  });

  it('keeps the newest reply in view when the conversation viewport resizes', () => {
    let resize: (() => void) | undefined;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect() {}
    });
    try {
      const reply: ChatEntry = {kind: 'say', id: 'saved', by: 'GPT', text: 'Finished.'};
      render(<ChatView conversation={conv([you, reply], false)} onAnswer={() => {}} />);
      const feed = feedOf();
      const scrollTo = vi.fn();
      feed.scrollTo = scrollTo as unknown as typeof feed.scrollTo;
      place(feed, 1_500);
      fireEvent.scroll(feed);
      Object.defineProperty(feed, 'scrollHeight', {configurable: true, value: 2_300});
      resize?.();
      expect(scrollTo).toHaveBeenCalledWith({top: 2_300});
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the scroll alone once you have scrolled up', () => {
    const view = render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING.slice(0, 1) }} onAnswer={() => {}} />);
    const feed = feedOf();
    const scrollTo = vi.fn();
    feed.scrollTo = scrollTo as unknown as typeof feed.scrollTo;
    place(feed, 200);
    fireEvent.scroll(feed);
    view.rerender(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING.slice(0, 2) }} onAnswer={() => {}} />);
    view.rerender(<ChatView conversation={conv([you], true)} live={{ text: 'Two', activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('a project task’s turn, read from Pi’s session', () => {
  const entry = (e: Record<string, unknown>) => ({ type: 'message', model: null, tool: null, error: null, calls: [], text: '', role: null, ...e });
  const session = (withSteps: boolean): NativeConversation => ({ version: 1, session: 's1', revision: 'r1', entries: [
    entry({ entry: 'u', role: 'user', text: 'Check the readme links.' }),
    entry({ entry: 'a', role: 'assistant', calls: [{ call: 'c', name: 'bash', path: null }] }),
    entry({ entry: 'r', role: 'toolResult', toolCallId: 'c', tool: 'bash', text: 'all 3 links answer' }),
    entry({ entry: 'f', role: 'assistant', model: 'GPT', text: 'Link 2 is broken.', ...(withSteps ? { steps: STEPS_DONE } : {}) }),
  ] } as unknown as NativeConversation);

  it('folds the turn’s tool rows into its steps when the saved reply carries them', () => {
    const c = conversationFromNative(session(true), []);
    expect(c.entries.map((e) => e.kind)).toEqual(['you', 'say']);
    expect(c.entries[1]).toMatchObject({ text: 'Link 2 is broken.', steps: STEPS_DONE });
  });

  it('keeps the tool rows of a turn the engine saved no steps for', () => {
    expect(conversationFromNative(session(false), []).entries.map((e) => e.kind)).toEqual(['you', 'tool', 'say']);
  });

  it('shows a running turn’s work once: the live steps stand for its tool rows', () => {
    const tool: ChatEntry = { kind: 'tool', id: 'a:c0', tool: 'Run', target: '', running: true };
    const earlier: ChatEntry = { kind: 'tool', id: 'old', tool: 'Read', target: 'old.md', running: false };
    const entries: ChatEntry[] = [{ kind: 'you', id: 'u0', text: 'Before.' }, earlier, { kind: 'say', id: 's0', by: 'GPT', text: 'Done before.' }, you, tool];
    render(<ChatView conversation={conv(entries, true)} live={{ text: null, activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    const rows = [...document.querySelectorAll('.c-tool-wrap')];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('old.md');
    expect(steps()).not.toBeNull();
  });
});

describe('a project task’s turn, read from its run conversation', () => {
  it('folds the steps a saved message carries above its reply', () => {
    const snapshot = { soloTasks: [{ id: 'r1', chatId: 'c1' }] } as unknown as Snapshot;
    const read = { runId: 'r1', chatId: 'c1', status: 'Done', messages: [
      { speaker: 'You', text: 'Check the readme links.' }, { speaker: 'GPT', text: 'Link 2 is broken.', steps: STEPS_DONE }, { speaker: 'GPT', text: 'No steps here.' },
    ] } as unknown as SoloConversation;
    const c = soloConversations(snapshot, { r1: read }).r1;
    expect(c.entries[1]).toMatchObject({ kind: 'say', text: 'Link 2 is broken.', steps: STEPS_DONE });
    expect(c.entries[2]).not.toHaveProperty('steps');
  });
});

describe('a chat without a folder, which has no tools', () => {
  // Measured on the engine at baebe03 (steps-walk-try-20261208T070251Z): a call to a tool the chat never had is saved as
  // an error step whose output is Pi's "Tool bash not found". It is not work the agent did, so it shows no row.
  const missing = { id: 'c', kind: 'tool' as const, tool: 'bash', summary: 'ls', status: 'error' as const, output: 'Tool bash not found', truncated: false, startedAt: null, endedAt: null };

  it('shows no row for a tool the chat never had, and no steps line when nothing else is left', () => {
    expect(readSteps([missing])).toEqual([]);
    expect(readSteps([STEPS_DONE[0], missing])).toEqual([STEPS_DONE[0]]);
    const chat = { id: 'c1', title: 'Links', model: 'GPT', busy: false, messages: [
      { speaker: 'You', text: 'List the files.' }, { speaker: 'GPT', text: 'I have no folder to look in.', steps: [missing] },
    ] } as unknown as Chat;
    render(<ChatView conversation={conversationFromRun(chat, [])} onAnswer={() => {}} />);
    expect(document.querySelector('.c-steps-sum')).toBeNull();
  });

  it('keeps a real failure of a tool the chat has', () => {
    expect(readSteps([STEPS_DONE[2]])).toEqual([STEPS_DONE[2]]);
  });
});


// The agent's work shown live (Elroy via Manager, 8 Dec: "Tiller's chat [shows] the agent's work live, like Pi in the
// terminal and the Claude Code extension"). While a turn runs, its steps sit above the reply in order: thinking as muted
// text that grows, each tool as a row with its name, summary, a spinner, tick or cross and the seconds taken, opening to
// its output. When the turn ends they fold into one line that opens them again; past turns read the same from the saved
// message. Fixture: steps-fixture.ts, shaped as the engine contract.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from './test-render';
import { ChatView } from './chat';
import { conversationFromRun, type ChatEntry, type Conversation } from './conversation';
import { foldSummary } from './steps';
import { STEPS_DONE, STEPS_RUNNING } from './steps-fixture';
import type { Chat } from '../../lib/runner';

const you: ChatEntry = { kind: 'you', id: 'm0', text: 'Check the readme links.' };
const conv = (entries: ChatEntry[], running: boolean): Conversation => ({ running, model: 'GPT-5.5', contextPercent: null, entries });
const steps = () => screen.queryByRole('list', { name: 'Agent steps' });

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-08T09:00:05.000Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('the steps of a running turn', () => {
  it('shows thinking as muted text and each tool with its name, summary, state and seconds, in order', () => {
    render(<ChatView conversation={conv([you], true)} live={{ text: null, activity: null, steps: STEPS_RUNNING }} onAnswer={() => {}} />);
    const list = steps()!;
    expect(list).not.toBeNull();
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].querySelector('.c-step-think')).toHaveTextContent('The readme has three links');
    expect(items[1]).toHaveTextContent('Read');
    expect(items[1]).toHaveTextContent('README.md');
    expect(within(items[1]).getByLabelText('done')).toBeInTheDocument();
    expect(items[1]).toHaveTextContent('1 s');
    expect(items[2]).toHaveTextContent('Bash');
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
    const row = within(steps()!).getByRole('button', { name: /Bash/ });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/link 2 is broken/)).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    const out = screen.getByText(/link 2 is broken/);
    expect(out.closest('pre')).not.toBeNull();
    expect(screen.getByText('Earlier output not shown')).toBeInTheDocument();
    expect(within(row).getByLabelText('failed')).toBeInTheDocument();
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
    expect(foldSummary(STEPS_DONE)).toBe('Thought for 12 s · 2 tools');
    expect(foldSummary([STEPS_DONE[1]])).toBe('Worked for 1 s · 1 tool');
    expect(foldSummary([{ ...STEPS_DONE[0], startedAt: null, endedAt: null }])).toBe('Thought');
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

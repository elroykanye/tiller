// Elroy, 8 Dec, in the preview: "it doesnt scroll auto to the most recent. i send a message and it takes a few business days
// to reflect on the UI that something is happening." A message you send shows at once, marked as sending, until the
// engine's own letter replaces it; and the newest row stays in view whenever anything new appears, unless you scrolled up.
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from './test-render';
import type { Letter, Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamChannel } from './channel';

vi.mock('../../lib/runner', () => ({ request: vi.fn(() => new Promise(() => {})) }));

const base = (): Team => { const t = structuredClone(mockSnapshot.teams[0]); t.channel = []; return t; };
const mine = (text: string, at = '2026-12-08T10:00:00Z'): Letter => ({ id: `h-${text}-${at}`, from: 'human', to: 'team', at, text, taskId: null, entryId: null });
const box = () => screen.getByRole('textbox', { name: 'Message the team' });
const list = () => document.querySelector('ol.c-msgs') as HTMLOListElement;
const type = async (text: string) => { fireEvent.change(box(), { target: { value: text } }); await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); }); };
const place = (el: HTMLElement, top: number, height = 2_000) => {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: height });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 });
  el.scrollTop = top;
};

describe('a message you send to the team', () => {
  it('shows at once, marked as sending, before the engine answers', async () => {
    render(<TeamChannel team={base()} dispatch={() => new Promise(() => {})} />);
    await type('Hello');
    // The words stay in the box until the engine takes them, so the row is looked for in the message list.
    const row = within(list()).getByText('Hello').closest('li')!;
    expect(row).toHaveAttribute('data-pending', 'true');
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('is replaced by the engine’s letter, never shown twice', async () => {
    const team = base();
    const view = render(<TeamChannel team={team} dispatch={async () => {}} />);
    await type('Hello');
    expect(screen.getAllByText('Hello')).toHaveLength(1);
    view.rerender(<TeamChannel team={{ ...team, channel: [mine('Hello')] }} dispatch={async () => {}} />);
    expect(screen.getAllByText('Hello')).toHaveLength(1);
    expect(screen.getByText('Hello').closest('li')).not.toHaveAttribute('data-pending');
    expect(screen.queryByText('Sending…')).toBeNull();
  });

  it('waits for a new letter when you send the same words again', async () => {
    const team = { ...base(), channel: [mine('Hello', '2026-12-08T09:00:00Z')] };
    const view = render(<TeamChannel team={team} dispatch={async () => {}} />);
    await type('Hello');
    expect(screen.getAllByText('Hello')).toHaveLength(2);
    view.rerender(<TeamChannel team={{ ...team }} dispatch={async () => {}} />);
    expect(screen.getByText('Sending…')).toBeInTheDocument();
  });

  it('goes away with the reason when the engine refuses it, and the words stay in the box', async () => {
    render(<TeamChannel team={base()} dispatch={async () => { throw new Error('Team changed'); }} />);
    await type('Hello');
    expect(screen.queryByText('Sending…')).toBeNull();
    expect(document.querySelector('li[data-pending]')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Team changed');
    expect(box()).toHaveValue('Hello');
  });
});

describe('the channel keeps the newest row in view', () => {
  it('jumps to the newest row when you send, even after you scrolled up', async () => {
    render(<TeamChannel team={{ ...base(), channel: [mine('Earlier', '2026-12-08T09:00:00Z')] }} dispatch={() => new Promise(() => {})} />);
    const ol = list();
    place(ol, 100);
    fireEvent.scroll(ol);
    await type('Hello');
    expect(ol.scrollTop).toBe(2_000);
  });

  it('follows a new row that is not a letter (the team stopping) while you are at the bottom', async () => {
    const team = { ...base(), channel: [mine('Hello')] };
    const view = render(<TeamChannel team={team} dispatch={vi.fn()} />);
    const ol = list();
    place(ol, 1_700);
    fireEvent.scroll(ol);
    place(ol, 1_700, 2_400);
    view.rerender(<TeamChannel team={{ ...team, state: 'stopped' }} dispatch={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    expect(ol.scrollTop).toBe(2_400);
  });

  it('leaves you where you are when you scrolled up to read', async () => {
    const team = { ...base(), channel: [mine('Hello')] };
    const view = render(<TeamChannel team={team} dispatch={vi.fn()} />);
    const ol = list();
    place(ol, 200);
    fireEvent.scroll(ol);
    view.rerender(<TeamChannel team={{ ...team, channel: [...team.channel, { ...mine('Reply', '2026-12-08T10:01:00Z'), from: team.manager?.id ?? 'm' }] }} dispatch={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    expect(ol.scrollTop).toBe(200);
  });
});

// Elroy, 18 Dec: "Shift+Enter when i am texting the manager just sends the message bruh."
describe('writing a message of several lines', () => {
  it('starts a new line on Shift+Enter and sends on Enter', async () => {
    const dispatch = vi.fn(async () => {});
    render(<TeamChannel team={base()} dispatch={dispatch} />);
    fireEvent.change(box(), { target: { value: 'first line' } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true }); });
    expect(dispatch).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: 'first line\nsecond line' } });
    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter' }); });
    expect(dispatch).toHaveBeenCalledWith({ kind: 'message', to: 'team', text: 'first line\nsecond line' });
  });
});


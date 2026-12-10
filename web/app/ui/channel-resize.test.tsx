// The team channel when the window or the channel changes size (Board at 900 px, 10 Dec: after narrowing the window, the
// channel showed older entries instead of the newest). Narrowing reflows the letters, so the list grows taller while its
// scroll position stays where it was; WebKitGTK, the desktop app's engine, has no scroll anchoring to make up for it.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from './test-render';
import type { Team } from '../../lib/teams-api';
import { mockSnapshot } from './teams-mock';
import { TeamChannel } from './channel';

vi.mock('../../lib/runner', () => ({ request: vi.fn(() => Promise.reject(new Error('no engine in this test'))) }));

const team = (): Team => {
  const t = structuredClone(mockSnapshot.teams[0]);
  t.channel = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, from: 'manager', to: 'team', at: '2026-12-10T14:00:00+01:00',
    text: `Status ${i}: a letter long enough to wrap onto more lines when the channel narrows.`, taskId: null, entryId: null }));
  return t;
};

// Each observer with the elements it watches, so the test resizes the channel's list and nothing else.
function watchResizes() {
  const observers: { callback: () => void; targets: Element[] }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    entry: { callback: () => void; targets: Element[] };
    constructor(callback: () => void) { this.entry = { callback, targets: [] }; observers.push(this.entry); }
    observe(el: Element) { this.entry.targets.push(el); }
    unobserve() {}
    disconnect() { this.entry.targets = []; }
  });
  return (el: Element) => observers.filter((o) => o.targets.includes(el)).forEach((o) => o.callback());
}

const place = (list: HTMLElement, height: number, top: number) => {
  Object.defineProperty(list, 'scrollHeight', { configurable: true, value: height });
  Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
  list.scrollTop = top;
};

describe('the team channel on a resize', () => {
  it('keeps the newest letter in view when a resize makes the letters taller', () => {
    const resized = watchResizes();
    try {
      const { container } = render(<TeamChannel team={team()} dispatch={vi.fn()} />);
      const list = container.querySelector('.c-msgs') as HTMLElement;
      place(list, 1_000, 800);
      fireEvent.scroll(list);
      // The window narrows: the same letters now need 1,400 px.
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1_400 });
      resized(list);
      expect(list.scrollTop).toBe(1_400);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the position alone when you had scrolled up to read', () => {
    const resized = watchResizes();
    try {
      const { container } = render(<TeamChannel team={team()} dispatch={vi.fn()} />);
      const list = container.querySelector('.c-msgs') as HTMLElement;
      place(list, 1_000, 300);
      fireEvent.scroll(list);
      Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1_400 });
      resized(list);
      expect(list.scrollTop).toBe(300);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

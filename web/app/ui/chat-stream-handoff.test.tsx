// Elroy, 15 Dec: "Tiller UI does stream typing and when the message is ready, it disappears and then prints the whole
// thing again." The live text went away the moment the turn stopped running, before the finished reply had arrived.
import { expect, it } from 'vitest';
import { render, screen } from './test-render';
import { ChatView } from './chat';
import type { ChatEntry, Conversation } from './conversation';

const conv = (entries: ChatEntry[], running: boolean): Conversation => ({ running, model: 'GPT-5.5', contextPercent: null, entries });
const you: ChatEntry = { kind: 'you', id: 'm0', text: 'what is this project about?' };
const TEXT = 'Barme is an object store with FastCDC chunking.';

it('keeps the streamed reply on screen until the finished reply replaces it', () => {
  const view = render(<ChatView conversation={conv([you], true)} live={{ text: TEXT, activity: null }} onAnswer={() => {}} />);
  expect(screen.getByText(TEXT)).toBeTruthy();
  // The turn stops; the finished entry is not in yet.
  view.rerender(<ChatView conversation={conv([you], false)} live={null} onAnswer={() => {}} />);
  expect(screen.getByText(TEXT)).toBeTruthy();
  // The finished reply lands: shown once, and no typing dots left behind.
  view.rerender(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'GPT', text: TEXT }], false)} live={null} onAnswer={() => {}} />);
  expect(screen.getAllByText(TEXT)).toHaveLength(1);
  expect(document.querySelector('.c-typing')).toBeNull();
});

it('does not carry an old streamed reply into the next turn', () => {
  const view = render(<ChatView conversation={conv([you], true)} live={{ text: TEXT, activity: null }} onAnswer={() => {}} />);
  view.rerender(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'GPT', text: TEXT }], false)} live={null} onAnswer={() => {}} />);
  const next: ChatEntry = { kind: 'you', id: 'm2', text: 'and the tests?' };
  view.rerender(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'GPT', text: TEXT }, next], true)} live={{ text: null, activity: null }} onAnswer={() => {}} />);
  expect(screen.getAllByText(TEXT)).toHaveLength(1);
});

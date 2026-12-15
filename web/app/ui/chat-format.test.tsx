// Elroy, 15 Dec: a run's reply came back as one line with its markdown raw ("This project is **Barme** ... - FastCDC
// chunking - Immutable ..."), and the thinking headings read "**Planning project inspection steps**".
import { expect, it } from 'vitest';
import { fireEvent, render, screen } from './test-render';
import { ChatView } from './chat';
import type { ChatEntry, Conversation } from './conversation';

const conv = (entries: ChatEntry[]): Conversation => ({ running: false, model: 'GPT-5.5', contextPercent: null, entries });
const you: ChatEntry = { kind: 'you', id: 'm0', text: 'what is this project about?' };

it('formats a message from Tiller as markdown, keeping its paragraphs and list', () => {
  const text = 'Pi replied without changing any file, so there is nothing to apply.\n\nThis project is **Barme**, an object store. It provides:\n\n- FastCDC chunking\n- Immutable object versions';
  render(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'Tiller', text }])} onAnswer={() => {}} />);
  expect(screen.getByText('Barme').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['FastCDC chunking', 'Immutable object versions']);
  expect(screen.getByText(/nothing to apply/).tagName).toBe('P');
  expect(document.body.textContent).not.toContain('**');
});

it('formats a thinking heading instead of showing its asterisks', () => {
  const steps = [{ id: 's1', kind: 'thinking' as const, text: '**Planning project inspection steps**', startedAt: 1, endedAt: 2 }];
  render(<ChatView conversation={conv([you, { kind: 'say', id: 'm1', by: 'GPT', text: 'Done.', steps }])} onAnswer={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /Thought/ }));
  expect(screen.getByText('Planning project inspection steps').tagName).toBe('STRONG');
  expect(document.body.textContent).not.toContain('**');
});

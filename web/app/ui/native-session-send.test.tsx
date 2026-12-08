// Elroy, 8 Dec, in the preview: "i send a message and it takes a few business days to reflect on the UI that something is
// happening" and "it doesnt scroll auto to the most recent". In a Pi session's own chat (the Manager's conversation) your
// message shows at once, the session's work shows while it runs, and the newest row stays in view unless you scrolled up.
import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NativeSessionView } from './native-session-view';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

const reply = { entry: 'e1', type: 'message', role: 'assistant', text: 'Earlier reply', model: 'gpt-6.1-sol', tool: null, error: false, calls: [] };
const said = (text: string, entry: string) => ({ entry, type: 'message', role: 'user', text, model: null, tool: null, error: false, calls: [] });
const session = (entries: unknown[], state = 'idle') => ({ version: 1, session: 's', revision: 'r', state, owner: null, context: null, approvals: [], held: [], entries });
const log = () => screen.getByRole('log', { name: 'Session' });

let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
const scrolled = vi.fn();
beforeEach(() => {
  seen = null; scrolled.mockReset();
  vi.stubGlobal('IntersectionObserver', class { constructor(cb: (e: { isIntersecting: boolean }[]) => void) { seen = cb; } observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = scrolled as unknown as Element['scrollIntoView'];
});
afterEach(() => { vi.unstubAllGlobals(); });

async function open(read: () => unknown, input: () => Promise<unknown>) {
  vi.mocked(request).mockReset().mockImplementation(async (path) => (String(path).endsWith('/input') ? input() : read()) as never);
  render(<NativeSessionView project="p" session="s" title="Manager" onBack={() => {}} />);
  const box = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(box).toBeEnabled());
  return box;
}
const send = async (box: HTMLElement, text: string) => { fireEvent.change(box, { target: { value: text } }); await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); }); };

it('shows your message in the conversation the moment you send it, marked as sending', async () => {
  const box = await open(() => session([reply]), () => new Promise(() => {}));
  await send(box, 'Hello');
  const mine = within(log()).getByRole('article', { name: 'Your message' });
  expect(mine).toHaveTextContent('Hello');
  expect(within(log()).getByText('Sending…')).toBeInTheDocument();
});

it('gives way to the session’s own entry, never showing it twice', async () => {
  let entries: unknown[] = [reply];
  const box = await open(() => session(entries), async () => { entries = [reply, said('Hello', 'u1')]; return { accepted: true, status: 'accepted' }; });
  await send(box, 'Hello');
  await waitFor(() => expect(within(log()).queryByText('Sending…')).toBeNull());
  expect(within(log()).getAllByRole('article', { name: 'Your message' })).toHaveLength(1);
});

it('drops the echo with the reason when the session refuses it', async () => {
  const box = await open(() => session([reply]), async () => { throw new Error('Pi is not running'); });
  await send(box, 'Hello');
  expect(await screen.findByRole('alert')).toHaveTextContent('Pi is not running');
  expect(within(log()).queryByRole('article', { name: 'Your message' })).toBeNull();
  expect(box).toHaveValue('Hello');
});

it('shows that the session is working while it runs', async () => {
  await open(() => session([reply, said('Hello', 'u1')], 'working'), async () => ({ accepted: true }));
  expect(await within(log()).findByRole('status', { name: 'Pi working' })).toBeInTheDocument();
});

it('keeps the newest row in view as rows arrive, unless you scrolled up, and jumps back when you send', async () => {
  let entries: unknown[] = [reply];
  const box = await open(() => session(entries), () => new Promise(() => {}));
  scrolled.mockClear();
  entries = [reply, { ...reply, entry: 'e2', text: 'Second reply' }];
  await waitFor(() => expect(within(log()).getByText('Second reply')).toBeInTheDocument(), { timeout: 3_000 });
  expect(scrolled).toHaveBeenCalled();
  act(() => { seen?.([{ isIntersecting: false }]); });
  scrolled.mockClear();
  entries = [...entries, { ...reply, entry: 'e3', text: 'Third reply' }];
  await waitFor(() => expect(within(log()).getByText('Third reply')).toBeInTheDocument(), { timeout: 3_000 });
  expect(scrolled).not.toHaveBeenCalled();
  await send(box, 'Hello');
  expect(scrolled).toHaveBeenCalled();
});

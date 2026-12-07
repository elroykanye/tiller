import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NativeSessionView } from './native-session-view';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
const snapshot = { version: 1, session: 's', state: 'idle', owner: null, context: null, approvals: [], held: [], entries: [] };
afterEach(() => localStorage.removeItem('tiller.native-draft.v1:p:s'));
it('restores a failed send with its original request ID after the view restarts', async () => {
  localStorage.removeItem('tiller.native-draft.v1:p:s');
  const ids: string[] = [];
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path.endsWith('/input')) { ids.push((body as { request_id: string }).request_id); if (ids.length === 1) throw new Error('Connection lost'); return { accepted: true } as never; }
    return snapshot as never;
  });
  const first = render(<NativeSessionView project="p" session="s" title="Session" onBack={() => {}} />);
  const input = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: 'Important draft' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
  first.unmount();
  render(<NativeSessionView project="p" session="s" title="Session" onBack={() => {}} />);
  const restored = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(restored).toBeEnabled());
  expect(restored).toHaveValue('Important draft');
  fireEvent.keyDown(restored, { key: 'Enter' });
  await waitFor(() => expect(ids).toHaveLength(2));
  expect(ids[1]).toBe(ids[0]);
});

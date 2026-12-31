import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { PiContextPanel } from './pi-context-panel';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows Pi context usage without inventing a breakdown', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ context: { source: 'last_settled', tokens: 120, window: 16000, percent: 0.75, model: 'gpt-5' }, state: 'idle' });
  render(<PiContextPanel project="p" session="s" />);
  expect(await screen.findByText(/120 of 16,000 tokens/)).toBeInTheDocument();
  expect(screen.getByText(/does not report a category breakdown/)).toBeInTheDocument();
});

it('compacts through the reported chat and reloads the Pi sample', async () => {
  const sample = { context: { source: 'last_settled', tokens: 120, window: 16000, percent: 0.75, model: 'gpt-5' }, state: 'idle' };
  vi.mocked(request).mockReset().mockResolvedValueOnce(sample).mockResolvedValueOnce({ accepted: true }).mockResolvedValueOnce({ ...sample, context: { ...sample.context, tokens: 60 } });
  render(<PiContextPanel project="p" session="s" chat="chat-id" />);
  await screen.findByText(/120 of 16,000 tokens/);
  fireEvent.change(screen.getByLabelText('Compaction instructions (optional)'), { target: { value: 'Keep the decisions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/chat-id/context/compact', { instructions: 'Keep the decisions' }));
  expect(await screen.findByText(/60 of 16,000 tokens/)).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Compaction requested');
});

it('explains compaction and prevents instructions that exceed the byte limit', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ context: { source: 'live', tokens: 8000, window: 16000, percent: 50, model: 'gpt-5' }, state: 'idle' });
  render(<PiContextPanel project="p" session="s" chat="chat-id" />);
  expect(await screen.findByText(/50% used/)).toBeInTheDocument();
  expect(screen.getByText(/uses a model request/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Compaction instructions (optional)'), { target: { value: 'é'.repeat(2001) } });
  expect(screen.getByRole('alert')).toHaveTextContent('4,000 bytes');
  expect(screen.getByRole('button', { name: 'Compact now' })).toBeDisabled();
});

it.each(['starting', 'working'])('waits for Pi to finish when its state is %s', async (state) => {
  vi.mocked(request).mockReset().mockResolvedValue({ context: null, state });
  render(<PiContextPanel project="p" session="s" chat="chat-id" />);
  expect(await screen.findByText(/Wait for Pi to finish its current work/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compact now' })).toBeDisabled();
  expect(vi.mocked(request).mock.calls.every(([path]) => !path.endsWith('/context/compact'))).toBe(true);
});

it('shows a reported percentage even if the token count is unavailable', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ context: { source: 'live', tokens: null, window: null, percent: 87, model: 'fixture' }, state: 'idle' });
  render(<PiContextPanel project="p" session="s" chat="chat-id" />);
  expect(await screen.findByText('87% of context used')).toBeInTheDocument();
  expect(screen.getByText(/did not report token counts/)).toBeInTheDocument();
  expect(screen.getByText(/Context is getting full/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compact now' })).toBeEnabled();
});

it('does not invent a context percentage for an invalid sample', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ context: { source: 'live', tokens: null, window: null, percent: -1, model: 'fixture' }, state: 'idle' });
  render(<PiContextPanel project="p" session="s" />);
  expect(await screen.findByText(/Token usage or context window is not reported/)).toBeInTheDocument();
  expect(screen.queryByText(/Context is getting full/)).not.toBeInTheDocument();
});

it('explains why compaction must wait for an unresolved reply', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ context: null, state: 'idle' });
  render(<PiContextPanel project="p" session="s" chat="chat-id" blockedReason="Resolve the previous reply before compacting." />);
  expect(await screen.findByText('Resolve the previous reply before compacting.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Compact now' })).toBeDisabled();
  expect(vi.mocked(request).mock.calls.every(([path]) => !path.endsWith('/context/compact'))).toBe(true);
});

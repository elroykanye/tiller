import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  fireEvent.change(screen.getByLabelText('Compaction instructions'), { target: { value: 'Keep the decisions' } });
  fireEvent.click(screen.getByRole('button', { name: 'Compact now' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/chat-id/context/compact', { instructions: 'Keep the decisions' }));
  expect(await screen.findByText(/60 of 16,000 tokens/)).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Compaction requested');
});

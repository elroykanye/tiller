import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StudentDesk } from './student-desk';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('creates a quiz from a chosen project passage', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ deck: null, attempt: '', grades: [] })
    .mockResolvedValueOnce({ deck: { title: 'notes.pdf', cards: [{ id: 'card', question: 'The sky is ____', explanation: 'The sky is blue.', source: { file: 'notes.pdf' } }] }, attempt: 'attempt', grades: [] });
  render(<StudentDesk project="p" />);
  fireEvent.change(await screen.findByLabelText('Source file'), { target: { value: 'notes.pdf' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Quiz mode' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create practice' }));
  expect(await screen.findByText('The sky is ____')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'practice', path: 'notes.pdf', first: 1, last: 10, quiz: true }));
});

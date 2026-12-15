import { fireEvent, render, screen, waitFor } from './test-render';
import { expect, it, vi } from 'vitest';
import { StudentDesk } from './student-desk';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('creates a quiz from a chosen project passage', async () => {
  const deck = { deck: { title: 'notes.pdf', cards: [{ id: 'card', question: 'The sky is ____', explanation: 'The sky is blue.', source: { file: 'notes.pdf' } }] }, attempt: 'attempt', grades: [] };
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => path.includes('/tree?')
    ? { entries: [{ path: 'notes.pdf', kind: 'file' }] } as never
    : ((body as { action?: string })?.action === 'practice' ? deck : { deck: null, attempt: '', grades: [] }) as never);
  render(<StudentDesk project="p" />);
  fireEvent.click(await screen.findByLabelText('Source file'));
  fireEvent.click(await screen.findByRole('button', { name: 'notes.pdf' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Quiz mode' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create practice' }));
  expect(await screen.findByText('The sky is ____')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'practice', path: 'notes.pdf', first: 1, last: 10, quiz: true }));
});

it('records an answer against the current attempt and displays the source explanation', async () => {
  const card = { id: 'card', question: 'The sky is ____', explanation: 'The sky is blue.', source: { file: 'notes.pdf', locator: { span: 'Lines 1–2', page: 3 } } };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ deck: { title: 'Notes', cards: [card] }, attempt: 'attempt', grades: [] })
    .mockResolvedValueOnce({ deck: { title: 'Notes', cards: [card] }, attempt: 'attempt', grades: [{ cardId: 'card', assessment: 'got-it', answer: 'blue', reviewDate: '2027-01-01' }] });
  render(<StudentDesk project="p" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Answer The sky is ____' }), { target: { value: 'blue' } });
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  expect(await screen.findByText('The sky is blue.')).toBeInTheDocument();
  expect(screen.getByText(/notes.pdf · Page 3 · Lines 1–2/)).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'grade', attempt: 'attempt', card: 'card', assessment: 'got-it', answer: 'blue' }));
});

it('shows saved answers and explanations in study history', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ deck: null, attempt: '', grades: [], practice_history: [{ question: 'The sky is ____', answer: 'blue', explanation: 'The sky is blue.', source: { file: 'notes.pdf', locator: { page: 3, span: 'Lines 1–2' } }, assessment: 'got-it', reviewDate: '2027-01-01' }] });
  render(<StudentDesk project="p" />);
  expect(await screen.findByText('Your answer: blue')).toBeInTheDocument();
  expect(screen.getByText('Source explanation: The sky is blue.')).toBeInTheDocument();
  expect(screen.getByText('notes.pdf · Page 3 · Lines 1–2')).toBeInTheDocument();
});

it('checks a quiz answer instead of asking for a self-assessment', async () => {
  const card = { id: 'card', question: 'The sky is ____', expected: 'blue', explanation: 'The sky is blue.' };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ deck: { title: 'Quiz', cards: [card] }, attempt: 'attempt', grades: [] })
    .mockResolvedValueOnce({ deck: { title: 'Quiz', cards: [card] }, attempt: 'attempt', grades: [{ cardId: 'card', assessment: 'review', answer: 'green', reviewDate: '2027-01-01' }] });
  render(<StudentDesk project="p" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Answer The sky is ____' }), { target: { value: 'green' } });
  expect(screen.queryByRole('button', { name: 'Got it' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check answer' }));
  expect(await screen.findByText('The sky is blue.')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'grade', attempt: 'attempt', card: 'card', assessment: 'review', answer: 'green' }));
});

it('reports the number of cards due from the saved review schedule', async () => {
  const card = { id: 'card', question: 'Question?', explanation: 'Explanation' };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ deck: { title: 'Notes', cards: [card] }, attempt: 'a', grades: [], review_cards: { card: { due: '2000-01-01', card }, future: { due: '2999-01-01', card } } });
  render(<StudentDesk project="p" />);
  expect(await screen.findByText('1 card is due for review today.')).toBeInTheDocument();
});

it('chooses a source from the project without exposing file edits', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.includes('/tree?')
    ? { entries: [{ path: 'notes.pdf', kind: 'file' }] } as never
    : { deck: null, attempt: '', grades: [] } as never);
  render(<StudentDesk project="p" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Choose from project' }));
  expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'notes.pdf' }));
  expect(screen.getByLabelText('Source file')).toHaveValue('notes.pdf');
});

it('shows the picked source in a field that cannot be typed into, so a file is chosen one way (sweep D4)', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ deck: null, attempt: '', grades: [] } as never);
  render(<StudentDesk project="p" />);
  const field = await screen.findByLabelText('Source file');
  expect(field).toHaveAttribute('readonly');
  expect(field).toHaveAttribute('placeholder', 'No file chosen');
});

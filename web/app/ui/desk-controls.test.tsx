// The desks use the app's own controls (sweep D4, D5): line numbers are plain fields without the native spinner, Quiz
// mode is a switch, the export format is a themed menu, the main action of each row is filled, and an empty notebook
// says what to do.
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { StudentDesk } from './student-desk';
import { ResearchDesk } from './research-desk';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

it('gives the Student desk plain line fields, a Quiz switch and a filled Create practice', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ deck: null, attempt: '', grades: [] });
  render(<StudentDesk project="p" />);
  const practice = await screen.findByRole('region', { name: 'Create practice' });
  expect(within(practice).queryAllByRole('spinbutton')).toHaveLength(0);
  expect(within(practice).getByRole('textbox', { name: 'First line' })).toHaveAttribute('inputmode', 'numeric');
  expect(within(practice).getByRole('switch', { name: 'Quiz mode' })).toBeInTheDocument();
  expect(within(practice).getByRole('button', { name: 'Create practice' })).toHaveAttribute('data-variant', 'filled');
});

it('gives the Researcher desk a themed export menu, filled actions and guidance when empty', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ claims: [], searches: [] });
  const user = userEvent.setup();
  render(<ResearchDesk project="p" />);
  await screen.findByText(/Write a claim above/);
  expect(screen.queryByRole('combobox')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Export format: Markdown' }));
  await user.click(screen.getByRole('menuitem', { name: /LaTeX/ }));
  expect(screen.getByRole('button', { name: 'Export format: LaTeX' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add claim' })).toHaveAttribute('data-variant', 'filled');
  expect(screen.getByRole('button', { name: 'Export notebook' })).toHaveAttribute('data-variant', 'filled');
  expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
});

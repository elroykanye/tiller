// Add project (sweep D2): each optional command's note is its field's description, not run into the capitalised label.
import { render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { AddProjectForm } from './add-project';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));

it('names each field plainly and describes the optional commands', () => {
  render(<AddProjectForm onAdded={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('textbox', { name: 'Check command' })).toHaveAccessibleDescription('Optional. Runs after every change.');
  expect(screen.getByRole('textbox', { name: 'Setup command' })).toHaveAccessibleDescription('Optional. Runs once before the check.');
  expect(screen.getByRole('textbox', { name: 'Project folder' }).closest('form')).toHaveClass('c-add-project');
});

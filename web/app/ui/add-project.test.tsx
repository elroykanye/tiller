// Add project (sweep D2): each optional command's note is its field's description, not run into the capitalised label.
import { fireEvent, render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { AddProjectForm } from './add-project';
import { request } from '../../lib/runner';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
vi.mock('../../lib/desktop-origin', () => ({ isNativeDesktop: () => true }));

it('names each field plainly and describes the optional commands', () => {
  render(<AddProjectForm onAdded={() => {}} onCancel={() => {}} />);
  expect(screen.getByRole('textbox', { name: 'Check command' })).toHaveAccessibleDescription('Optional. Used when Tiller runs the project check.');
  expect(screen.getByRole('textbox', { name: 'Setup command' })).toHaveAccessibleDescription('Optional. Runs before the project check in its verification environment.');
  expect(screen.getByRole('textbox', { name: 'Project folder' }).closest('form')).toHaveClass('c-add-project');
});

it('shows a folder-picker failure without losing the entered folder', async () => {
  vi.mocked(request).mockRejectedValueOnce(new Error('Tiller could not use the selected folder.'));
  render(<AddProjectForm onAdded={() => {}} onCancel={() => {}} />);
  const folder = screen.getByRole('textbox', { name: 'Project folder' });
  fireEvent.change(folder, { target: { value: 'my-project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Tiller could not use the selected folder.');
  expect(folder).toHaveValue('my-project');
  expect(screen.getByRole('button', { name: 'Browse' })).toBeEnabled();
});


it('shows a records warning without adding the project twice', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ id: 'p1', recordsWarning: 'Permission denied' });
  const onAdded = vi.fn();
  render(<AddProjectForm onAdded={onAdded} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Project folder' }), { target: { value: '/work/project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Project added, but Tiller could not prepare its project records: Permission denied');
  expect(onAdded).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Add project' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Open project' }));
  expect(onAdded).toHaveBeenCalledOnce();
  expect(onAdded).toHaveBeenCalledWith('p1');
  expect(request).toHaveBeenCalledTimes(1);
});

it('opens the new project immediately when registration has no warning', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ id: 'p2', recordsWarning: null });
  const onAdded = vi.fn();
  render(<AddProjectForm onAdded={onAdded} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Project folder' }), { target: { value: '/work/project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add project' }));
  await vi.waitFor(() => expect(onAdded).toHaveBeenCalledWith('p2'));
});

it('does not submit the same project twice while registration is pending', async () => {
  let complete!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
  const onAdded = vi.fn();
  render(<AddProjectForm onAdded={onAdded} onCancel={() => {}} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Project folder' }), { target: { value: '/work/project' } });
  const form = screen.getByRole('textbox', { name: 'Project folder' }).closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(request).toHaveBeenCalledTimes(1);
  complete({ id: 'p3' });
  await vi.waitFor(() => expect(onAdded).toHaveBeenCalledWith('p3'));
});

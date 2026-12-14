import { fireEvent, render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { FileTree, ProjectFileTree } from './file-tree';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('opens a folder lazily and selects a file', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: [{ path: 'src', kind: 'directory' }] })
    .mockResolvedValueOnce({ entries: [{ path: 'src/main.ts', kind: 'file' }] });
  const open = vi.fn();
  render(<FileTree project="p" onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'src' }));
  fireEvent.click(await screen.findByRole('button', { name: 'main.ts' }));
  expect(open).toHaveBeenCalledWith('src/main.ts');
  expect(request).toHaveBeenCalledWith('projects/p/tree?path=src');
});

it('makes every entry accessible in a large folder', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: Array.from({ length: 150 }, (_, i) => ({ path: `file-${i}.txt`, kind: 'file' })) });
  render(<FileTree project="p" onOpen={() => {}} />);
  expect(await screen.findByRole('button', { name: 'Show more (50 remaining)' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'file-149.txt' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show more (50 remaining)' }));
  expect(screen.getByRole('button', { name: 'file-149.txt' })).toBeInTheDocument();
});

it('creates a file and refreshes the tree', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: [] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ entries: [{ path: 'hello.txt', kind: 'file' }] });
  const open = vi.fn();
  render(<FileTree project="p" onOpen={open} />);
  fireEvent.click(await screen.findByRole('button', { name: 'New file' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'File path' }), { target: { value: 'hello.txt' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create file' }));
  expect(await screen.findByRole('button', { name: 'hello.txt' })).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('projects/p/tree', { action: 'create_file', path: 'hello.txt' });
  expect(open).toHaveBeenCalledWith('hello.txt');
});

it('blocks renaming an item when an open editor needs to be closed', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: [{ path: 'note.txt', kind: 'file' }] });
  render(<FileTree project="p" onOpen={() => {}} beforeRename={() => 'Close the editor first.'} />);
  fireEvent.click(await screen.findByRole('button', { name: 'note.txt' }));
  fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'New path' }), { target: { value: 'other.txt' } });
  fireEvent.click(screen.getByRole('button', { name: 'Rename item' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Close the editor first.');
  expect(request).toHaveBeenCalledTimes(1);
});

it('requires confirmation before deleting a selected folder', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: [{ path: 'docs', kind: 'directory' }] })
    .mockResolvedValueOnce({ entries: [] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ entries: [] });
  render(<FileTree project="p" onOpen={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'docs' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(screen.getByText('Permanently delete docs and everything inside it?')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus(); // the safe choice is the default (Manager, 7 Dec)
  expect(request).not.toHaveBeenCalledWith('projects/p/tree', { action: 'delete', path: 'docs' });
  fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/tree', { action: 'delete', path: 'docs' }));
});

it('labels working-tree changes from Git', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ entries: [{ path: 'note.txt', kind: 'file' }] });
  render(<FileTree project="p" onOpen={() => {}} statuses={{ 'note.txt': 'modified' }} />);
  await screen.findByRole('button', { name: /note.txt/ });
  expect(screen.getByLabelText('Git status: modified')).toHaveTextContent('M');
});

it('loads and explains project working-tree indicators', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/tree-status')
    ? { entries: { 'note.txt': 'modified' } } as never
    : { entries: [{ path: 'note.txt', kind: 'file' }] } as never);
  render(<ProjectFileTree project="p" onOpen={() => {}} />);
  // Sweep T11 (14 Dec): a standing line "Git indicators show working-tree changes." sat over every tree. Each letter
  // explains itself on hover instead, and a line appears only when Git status cannot be read.
  const letter = await screen.findByLabelText('Git status: modified');
  expect(letter).toHaveAttribute('data-tip', 'Changed since the last commit');
  expect(screen.queryByText(/Git indicators show/)).toBeNull();
});

it('says when Git status cannot be read, and why Rename and Delete wait', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/tree-status')) throw new Error('not a repository');
    return { entries: [{ path: 'note.txt', kind: 'file' }] } as never;
  });
  render(<ProjectFileTree project="p" onOpen={() => {}} />);
  expect(await screen.findByText('Git status is unavailable for this project.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Rename' })).toHaveAttribute('data-tip', 'Rename: pick a file or folder first');
  expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('data-tip', 'Delete: pick a file or folder first');
});

// Run 5 frame 181 (900px): five worded buttons wrapped onto two rows. They are one row of 28px icon buttons that keep their
// names for assistive tech and show them as a tooltip, in a toolbar labelled File actions, and the row never wraps.
it('puts the file actions on one row of named icon buttons', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ entries: [] });
  render(<FileTree project="p" onOpen={() => {}} />);
  const bar = await screen.findByRole('toolbar', { name: 'File actions' });
  const buttons = [...bar.querySelectorAll('button')];
  expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Refresh files', 'New file', 'New folder', 'Rename', 'Delete']);
  for (const b of buttons) {
    expect(b).toHaveClass('c-ib');
    expect(b.textContent).toBe(''); // an icon, no worded label to wrap
    expect(b.querySelector('svg')).not.toBeNull();
    expect(b.getAttribute('data-tip')).toMatch(new RegExp(`^${b.getAttribute('aria-label')}`)); // its name, and why when it waits (sweep T11)
  }
  expect(bar.getAttribute('style') ?? '').not.toMatch(/wrap/);
});

import { fireEvent, render, screen } from '@testing-library/react';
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
  expect(await screen.findByLabelText('Git status: modified')).toBeInTheDocument();
  expect(screen.getByText(/Git indicators show working-tree changes/)).toBeInTheDocument();
});

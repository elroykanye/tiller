import { fireEvent, render, screen, waitFor, within } from './test-render';
import { beforeEach, expect, it, vi } from 'vitest';
import { ProjectFolders } from './project-folders';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

const project = (extra: object[] = []) => ({ projects: [{ id: 'p1', name: 'barme', root: '/home/u/barme/workspace', check: '', extra_roots: extra }] });
const granted = { id: 'g1', path: '/home/u/barme/repo', device: '1', inode: '2', read: true, edit: false, command: false };

beforeEach(() => vi.mocked(request).mockReset());

it('lists the folders a project may use, with what Pi may do in each', async () => {
  vi.mocked(request).mockImplementation(async (path) => (path === 'state' ? project([granted]) : {}) as never);
  render(<ProjectFolders project="p1" />);
  const row = await screen.findByRole('group', { name: '/home/u/barme/repo' });
  expect(within(row).getByRole('switch', { name: 'Read /home/u/barme/repo' })).toBeChecked();
  expect(within(row).getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).not.toBeChecked();
  expect(within(row).getByRole('switch', { name: 'Run commands in /home/u/barme/repo' })).not.toBeChecked();
});

it('adds a chosen folder with every switch off, and gives Pi nothing until Read is turned on', async () => {
  let state = project();
  vi.mocked(request).mockImplementation(async (path, body) => {
    if (path === 'state') return state as never;
    if (path === 'desktop/pick-folder') return { path: '/home/u/barme/repo' } as never;
    if (path === 'projects/p1') { state = project([{ ...granted, ...(body as object) }]); return {} as never; }
    return {} as never;
  });
  render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
  const row = await screen.findByRole('group', { name: '/home/u/barme/repo' });
  for (const name of ['Read /home/u/barme/repo', 'Edit files in /home/u/barme/repo', 'Run commands in /home/u/barme/repo']) {
    expect(within(row).getByRole('switch', { name })).not.toBeChecked();
  }
  // Edits and commands need Read first, as the engine requires.
  expect(within(row).getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeDisabled();
  expect(request).not.toHaveBeenCalledWith('projects/p1', expect.anything());
  fireEvent.click(within(row).getByRole('switch', { name: 'Read /home/u/barme/repo' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p1', { action: 'root_access', path: '/home/u/barme/repo', read: true, edit: false, command: false }));
});

it('takes a typed path when there is no folder picker', async () => {
  vi.mocked(request).mockImplementation(async (path) => (path === 'state' ? project() : {}) as never);
  render(<ProjectFolders project="p1" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Folder path' }), { target: { value: '/home/u/barme/repo' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
  expect(await screen.findByRole('group', { name: '/home/u/barme/repo' })).toBeInTheDocument();
});

it('suggests the folders beside an empty project root', async () => {
  // The barme case (Elroy, 15 Dec): the project root was an empty "workspace" and the code sat in "repo" beside it.
  vi.mocked(request).mockImplementation(async (path) => (path === 'state' ? project() : {}) as never);
  render(<ProjectFolders project="p1" />);
  expect(await screen.findByText(/\/home\/u\/barme/)).toBeInTheDocument();
});

it('shows the engine refusal in words', async () => {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') return project() as never;
    if (path === 'desktop/pick-folder') return { path: '/etc' } as never;
    if (path === 'projects/p1') throw new Error('Choose a separate project folder outside private storage.');
    return {} as never;
  });
  render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
  fireEvent.click(await screen.findByRole('switch', { name: 'Read /etc' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose a separate project folder outside private storage.');
});

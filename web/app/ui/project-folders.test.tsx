import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProjectFolders, resetFolderOperationsForTests } from './project-folders';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

const project = (extra: object[] = []) => ({ projects: [{ id: 'p1', name: 'barme', root: '/home/u/barme/workspace', check: '', extra_roots: extra }] });
const granted = { id: 'g1', path: '/home/u/barme/repo', device: '1', inode: '2', read: true, edit: false, command: false };

beforeEach(() => vi.mocked(request).mockReset());
afterEach(() => resetFolderOperationsForTests());

it('checks the actual folder grant after an interrupted save response', async () => {
  let updated = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') return project([{ ...granted, edit: updated }]) as never;
    if (path === 'projects/p1') { updated = true; throw new Error('Connection interrupted'); }
    return {} as never;
  });
  render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm the folder access change');
  expect(screen.getByRole('alert')).toHaveTextContent('Current access is shown below');
  expect(screen.getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeChecked();
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'projects/p1')).toHaveLength(1);
});

it('locks folder changes if an interrupted save cannot be checked', async () => {
  let updated = false, unavailable = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') { if (unavailable) throw new Error('Status unavailable'); return project([{ ...granted, edit: updated }]) as never; }
    if (path === 'projects/p1') { updated = true; unavailable = true; throw new Error('Connection interrupted'); }
    return {} as never;
  });
  render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Current access could not be checked');
  expect(screen.getByRole('switch', { name: 'Read /home/u/barme/repo' })).toBeDisabled();
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh folder access' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeChecked());
  expect(screen.getByRole('status')).toHaveTextContent('Folder access checked.');
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'projects/p1')).toHaveLength(1);
});

it('keeps a folder access change pending across reopening and does not send it twice', async () => {
  let finish!: () => void;
  let updated = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') return project([{ ...granted, edit: updated }]) as never;
    if (path === 'projects/p1') return new Promise((resolve) => { finish = () => { updated = true; resolve({}); }; }) as never;
    return {} as never;
  });
  const first = render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  first.unmount();
  render(<ProjectFolders project="p1" />);
  expect(await screen.findByRole('status')).toHaveTextContent('Updating folder access');
  expect(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeDisabled();
  finish();
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeChecked());
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'projects/p1')).toHaveLength(1);
});

it('keeps a failed folder access change with its project after reopening', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') return { projects: [...project([granted]).projects, { id: 'p2', root: '/second', extra_roots: [] }] } as never;
    if (path === 'projects/p1') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return {} as never;
  });
  const first = render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  first.unmount();
  const second = render(<ProjectFolders project="p2" />);
  await screen.findByText(/Pi works in \/second/);
  fail(new Error('Access refused'));
  expect(screen.queryByText('Access refused')).toBeNull();
  second.rerender(<ProjectFolders project="p1" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Access refused');
  expect(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).not.toBeChecked();
});

it('ignores an older folder list after a pending grant completes', async () => {
  let finishGrant!: () => void, finishOldRead!: (value: unknown) => void;
  let updated = false, delayNextRead = false;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state') {
      if (delayNextRead) { delayNextRead = false; return new Promise((resolve) => { finishOldRead = resolve; }) as never; }
      return project([{ ...granted, edit: updated }]) as never;
    }
    if (path === 'projects/p1') return new Promise((resolve) => { finishGrant = () => { updated = true; resolve({}); }; }) as never;
    return {} as never;
  });
  const first = render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  first.unmount(); delayNextRead = true;
  render(<ProjectFolders project="p1" />);
  await waitFor(() => expect(finishOldRead).toBeDefined());
  finishGrant();
  expect(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeChecked();
  await act(async () => finishOldRead(project([granted])));
  expect(screen.getByRole('switch', { name: 'Edit files in /home/u/barme/repo' })).toBeChecked();
});

it('lists the folders a project may use, with what Pi may do in each', async () => {
  vi.mocked(request).mockImplementation(async (path) => (path === 'state' ? project([granted]) : {}) as never);
  render(<ProjectFolders project="p1" />);
  const row = await screen.findByRole('group', { name: '/home/u/barme/repo' });
  expect(screen.getByText(/Pi may already be able to read individual files/)).toBeInTheDocument();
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
  expect(within(row).getByText(/No folder access has been granted here/)).toBeInTheDocument();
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
  fireEvent.click(screen.getByRole('button', { name: 'Remove folder draft' }));
  expect(screen.queryByRole('group', { name: '/home/u/barme/repo' })).toBeNull();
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

it('never shows the old project switches while a new project loads', async () => {
  let finish: (value: unknown) => void = () => {};
  let reads = 0;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state' && ++reads === 1) return project([granted]) as never;
    if (path === 'state') return new Promise((resolve) => { finish = resolve; }) as never;
    return {} as never;
  });
  const { rerender } = render(<ProjectFolders project="p1" />);
  await screen.findByRole('switch', { name: 'Read /home/u/barme/repo' });
  rerender(<ProjectFolders project="p2" />);
  expect(screen.queryByRole('switch', { name: 'Read /home/u/barme/repo' })).toBeNull();
  finish({ projects: [{ id: 'p2', root: '/second', extra_roots: [] }] });
  expect(await screen.findByText(/Pi works in \/second/)).toBeInTheDocument();
  expect(request).not.toHaveBeenCalledWith('projects/p2', expect.objectContaining({ action: 'root_access' }));
});

it('says when access was saved but refresh failed, and prevents changes until reloaded', async () => {
  let reads = 0;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state' && ++reads === 2) throw new Error('Service unavailable');
    if (path === 'state') return project([granted]) as never;
    return {} as never;
  });
  render(<ProjectFolders project="p1" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Edit files in /home/u/barme/repo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Folder access was updated, but the list could not refresh');
  expect(screen.getByRole('switch', { name: 'Read /home/u/barme/repo' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh folder access' }));
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Read /home/u/barme/repo' })).toBeEnabled());
});

it('keeps a newly granted folder visible while its saved state is refreshing', async () => {
  let finishRefresh: (value: unknown) => void = () => {};
  let reads = 0;
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === 'state' && ++reads === 1) return { projects: [{ id: 'flicker', root: '/root', extra_roots: [] }] } as never;
    if (path === 'state') return new Promise((resolve) => { finishRefresh = resolve; }) as never;
    return {} as never;
  });
  render(<ProjectFolders project="flicker" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Folder path' }), { target: { value: '/other' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Read /other' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(screen.getByRole('group', { name: '/other' })).toBeInTheDocument();
  finishRefresh({ projects: [{ id: 'flicker', root: '/root', extra_roots: [{ path: '/other', read: true, edit: false, command: false }] }] });
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Read /other' })).toBeChecked());
});

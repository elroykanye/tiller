import { fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { BackupSettings, resetBackupSettingsForTests } from './backup-settings';
afterEach(() => { vi.unstubAllGlobals(); resetBackupSettingsForTests(); });
it('previews a backup before allowing import', async () => {
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('preview') ? { token: 'review-token', projects: 1, chats: 2, runs: 3 } : { imported: true, unlocated: 1 }), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'tiller.json', { type: 'application/json' })] } });
  expect(await screen.findByText(/2 chats/)).toBeInTheDocument();
  expect(screen.getByText('tiller.json')).toBeInTheDocument();
  expect(screen.getByText(/importing the same backup again creates more copies/i)).toBeInTheDocument();
  expect(screen.getByText(/does not include project files/i)).toHaveTextContent('teams');
  expect(screen.getByText(/does not include project files/i)).toHaveTextContent('image attachments');
  expect(screen.getByText(/does not include project files/i)).toHaveTextContent('extra folder access');
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Import backup' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/workspace/backup/confirm', expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'review-token' }) })));
  expect(await screen.findByRole('status')).toHaveTextContent('1 project folder needs to be located');
});

it('keeps the reviewed preview for a safe retry and warns before choosing the file again after an interrupted response', async () => {
  let confirms = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('preview')) return new Response(JSON.stringify({ token: 'retry-token', projects: 0, chats: 1, runs: 0 }));
    if (++confirms === 1) throw new Error('Connection lost');
    return new Response(JSON.stringify({ imported: true, unlocated: 0 }));
  }));
  render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'backup.json')] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Import backup' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('check your chats and runs to avoid duplicates');
  fireEvent.click(screen.getByRole('button', { name: 'Import backup' }));
  expect(await screen.findByText(/Import finished/)).toBeInTheDocument();
  expect(confirms).toBe(2);
});

it('does not report a malformed import result as success and retains the reviewed preview', async () => {
  let confirms = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('preview')) return new Response(JSON.stringify({ token: 'valid-token', projects: 1, chats: 1, runs: 0 }));
    return new Response(JSON.stringify(++confirms === 1 ? {} : { imported: true, unlocated: 0 }));
  }));
  render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'backup.json')] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Import backup' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('did not return a confirmed import result');
  expect(screen.queryByText(/Import finished/)).toBeNull();
  expect(screen.getByText('backup.json')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Import backup' }));
  expect(await screen.findByText(/Import finished/)).toBeInTheDocument();
});

it('rejects an invalid backup preview without offering import', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ projects: 1, chats: 1, runs: 0 }))));
  render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'backup.json')] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('did not return a valid backup preview');
  expect(screen.queryByRole('button', { name: 'Import backup' })).toBeNull();
});

it('allows selecting the same backup again after cancelling the preview', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ token: 'review-token', projects: 1, chats: 2, runs: 3 }), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  render(<BackupSettings />);
  const input = screen.getByLabelText('Choose a Tiller backup');
  const file = new File(['{}'], 'tiller.json', { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  fireEvent.change(input, { target: { files: [file] } });
  expect(await screen.findByRole('button', { name: 'Import backup' })).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('keeps Export and Import apart in one button row, with the title left to the page (sweep S3, S6)', () => {
  render(<BackupSettings />);
  const exp = screen.getByRole('button', { name: 'Export backup' });
  expect(exp.parentElement).toHaveClass('c-sactions');
  expect(screen.queryByRole('heading', { name: 'Workspace backup' })).toBeNull();
});

it('finds imported projects after reopening settings and connects a chosen folder', async () => {
  const imported = { id: 'old', name: 'Restored project', root: '', backup_folder: '/old/folder', archived: true };
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/state')
    ? { projects: [imported] }
    : { projects: [{ ...imported, root: '/new/folder', backup_folder: null, archived: false }] })));
  vi.stubGlobal('fetch', fetcher);
  render(<BackupSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Find imported projects' }));
  expect(await screen.findByText('Original folder: /old/folder')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Project folder'), { target: { value: '/new/folder' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect folder' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/projects/old', expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'relocate', path: '/new/folder' }) })));
  expect(await screen.findByText('No imported projects need a folder.')).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Project connected');
});

it('can connect imported history to an already registered project', async () => {
  const imported = { id: 'old', name: 'Restored', root: '', backup_folder: '/old', archived: true };
  const active = { id: 'current', name: 'Current', root: '/current', archived: false };
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/state') ? { projects: [imported, active] } : { projects: [active] })));
  vi.stubGlobal('fetch', fetcher);
  render(<BackupSettings />);
  fireEvent.click(screen.getByRole('button', { name: 'Find imported projects' }));
  fireEvent.change(await screen.findByLabelText('Or connect to an existing project'), { target: { value: 'current' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect history' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/projects/old', expect.objectContaining({ body: JSON.stringify({ action: 'link_backup', project_id: 'current' }) })));
});


it('keeps an import in progress and its result visible after leaving and returning', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const fetcher = vi.fn(async (url: string) => url.endsWith('preview')
    ? new Response(JSON.stringify({ token: 'pending-token', projects: 1, chats: 1, runs: 0 }))
    : pending);
  vi.stubGlobal('fetch', fetcher);
  const page = render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'backup.json')] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Import backup' }));
  expect(screen.getByRole('status')).toHaveTextContent('Importing backup');
  page.unmount();
  const reopened = render(<BackupSettings />);
  expect(screen.getByRole('status')).toHaveTextContent('Importing backup');
  expect(screen.getByRole('button', { name: 'Import backup' })).toBeDisabled();
  expect(screen.getByLabelText('Choose a Tiller backup')).toBeDisabled();
  reopened.unmount();
  finish(new Response(JSON.stringify({ imported: true, unlocated: 0 })));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  render(<BackupSettings />);
  expect(await screen.findByText(/Import finished/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Import backup' })).toBeNull();
});

import { act, fireEvent, render, screen, waitFor } from './test-render';
import { chooseListed } from './settings-pick';
import { expect, it, vi } from 'vitest';
import { PiPackages } from './pi-packages';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('recovers a stalled package list without enabling installation against an unknown list', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : { packages: [] } as never);
  vi.useFakeTimers();
  try {
    render(<PiPackages project="stalled-package-list" />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Package source' }), { target: { value: 'npm:example' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh packages' }));
    await act(async () => {});
    expect(screen.getByText('No packages reported.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install' })).toBeEnabled();
  } finally { vi.useRealTimers(); }
});

it('offers retry when the standalone package project picker fails', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] });
  render(<PiPackages />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load projects: Unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading projects' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByLabelText('Project', { selector: 'input' })).toBeEnabled();
});
it('lists Pi packages for the selected project and disables a package', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ packages: [{ source: 'npm:example', scope: 'project', status: 'available', version: '1.0' }] })
    .mockResolvedValue({ packages: [{ source: 'npm:example', scope: 'project', status: 'disabled', version: '1.0' }] });
  render(<PiPackages />);
  await chooseListed('Project', 'Project');
  fireEvent.click(await screen.findByRole('button', { name: 'Disable npm:example' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/packages', { action: 'set_enabled', source: 'npm:example', enabled: false }));
  expect(await screen.findByRole('button', { name: 'Enable npm:example' })).toBeEnabled();
});

it('keeps drafts per project and ignores an old project operation after switching', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    const action = (body as { action: string }).action;
    if (action === 'install') return new Promise((resolve) => { finish = resolve; }) as never;
    return { packages: [{ source: path.includes('/p1/') ? 'npm:first' : 'npm:second', scope: 'project', status: 'available' }] } as never;
  });
  const projectNames = [{ id: 'p1', name: 'First project' }, { id: 'p2', name: 'Second project' }];
  const { rerender } = render(<PiPackages project="p1" projectNames={projectNames} />);
  await screen.findByRole('button', { name: 'Disable npm:first' });
  fireEvent.change(screen.getByLabelText('Package source'), { target: { value: 'npm:draft-first' } });
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  rerender(<PiPackages project="p2" projectNames={projectNames} />);
  await screen.findByRole('button', { name: 'Disable npm:second' });
  expect(screen.getByLabelText('Package source')).toHaveValue('');
  expect(screen.getByRole('status')).toHaveTextContent('A package action in First project is running. Pi handles one package request at a time');
  finish({ packages: [{ source: 'npm:old-result', scope: 'project', status: 'available' }], message: 'Installed' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Disable npm:second' })).toBeEnabled());
  await waitFor(() => expect(screen.queryByText(/A package action in First project is running/)).not.toBeInTheDocument());
  expect(screen.queryByText(/npm:old-result/)).toBeNull();
  expect(screen.queryByText('Installed')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Package source'), { target: { value: 'npm:draft-second' } });
  rerender(<PiPackages project="p1" />);
  await screen.findByRole('button', { name: 'Disable npm:first' });
  expect(screen.getByRole('status')).toHaveTextContent('Installed');
  expect(screen.getByLabelText('Package source')).toHaveValue('');
  rerender(<PiPackages project="p2" />);
  await screen.findByRole('button', { name: 'Disable npm:second' });
  expect(screen.getByLabelText('Package source')).toHaveValue('npm:draft-second');
});

it('keeps package controls unavailable until the selected project list arrives', async () => {
  let finishSecond!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.includes('/second/')) return new Promise((resolve) => { finishSecond = resolve; }) as never;
    return { packages: [{ source: 'npm:first-only', scope: 'project', status: 'available' }] } as never;
  });
  const view = render(<PiPackages project="first" />);
  await screen.findByRole('button', { name: 'Disable npm:first-only' });
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(screen.getByRole('dialog', { name: 'Remove Pi package' })).toHaveTextContent('npm:first-only');
  view.rerender(<PiPackages project="second" />);
  expect(screen.queryByRole('dialog', { name: 'Remove Pi package' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Disable npm:first-only' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
  expect(screen.getByText('Reading packages…')).toBeInTheDocument();
  finishSecond({ packages: [{ source: 'npm:second-only', scope: 'project', status: 'available' }] });
  expect(await screen.findByRole('button', { name: 'Disable npm:second-only' })).toBeEnabled();
});

it('keeps an operation visible after leaving and reopening Packages', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action: string }).action === 'install') return new Promise((resolve) => { finish = resolve; }) as never;
    return { packages: [] } as never;
  });
  const first = render(<PiPackages project="reopen-project" />);
  await screen.findByText('No packages reported.');
  fireEvent.change(screen.getByLabelText('Package source'), { target: { value: 'npm:fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  expect(screen.getByRole('status')).toHaveTextContent('Installing npm:fixture');
  first.unmount();
  const second = render(<PiPackages project="reopen-project" />);
  expect(screen.getByRole('status')).toHaveTextContent('Installing npm:fixture');
  expect(screen.getByRole('button', { name: 'Install' })).toBeDisabled();
  second.unmount();
  finish({ packages: [], message: 'Installed fixture' });
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/reopen-project/pi/packages', { action: 'install', source: 'npm:fixture' }));
  render(<PiPackages project="reopen-project" />);
  expect(await screen.findByText('Installed fixture')).toBeInTheDocument();
});

it('shows a failed operation after reopening its project', async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ((body as { action: string }).action === 'install') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { packages: [] } as never;
  });
  const view = render(<PiPackages project="failed-project" />);
  await screen.findByText('No packages reported.');
  fireEvent.change(screen.getByLabelText('Package source'), { target: { value: 'npm:missing' } });
  fireEvent.click(screen.getByRole('button', { name: 'Install' }));
  view.unmount();
  fail(new Error('Package unavailable'));
  render(<PiPackages project="failed-project" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Installing npm:missing failed: Package unavailable');
  expect(screen.getByRole('alert')).toHaveTextContent('Check the package list before retrying; files may have changed.');
  expect(screen.getByLabelText('Package source')).toHaveValue('npm:missing');
});

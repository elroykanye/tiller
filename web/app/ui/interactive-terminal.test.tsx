import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractiveTerminal } from './interactive-terminal';

const fixtures = vi.hoisted(() => ({ input: null as null | ((data: string) => void), output: [] as Uint8Array[] }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 24;
  loadAddon() {} open() {} dispose() {}
  write(value: string | Uint8Array) { if (value instanceof Uint8Array) fixtures.output.push(value); }
  onData(callback: (data: string) => void) { fixtures.input = callback; return { dispose() {} }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

afterEach(() => { vi.clearAllMocks(); fixtures.output.length = 0; });

describe('interactive terminal', () => {
  it('opens a project shell and sends input through the same PTY', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const frame = { id: 'shell-1', cwd: '/project', current_cwd: '/project/nested', next: 2, bytes: 'b2s=', active: true, more: false };
    vi.mocked(request).mockImplementation(async (_path, data) => {
      const action = (data as { action: string }).action;
      if (action === 'list') return { tabs: [{ id: 'shell-1', cwd: '/project', number: 1, run_id: null, active: true }] } as never;
      return frame as never;
    });
    render(<InteractiveTerminal project="project-1" />);
    await screen.findByRole('tab', { name: 'Terminal 1' });
    await waitFor(() => expect(fixtures.input).not.toBeNull());
    expect(await screen.findByText('Working folder: /project/nested')).toBeInTheDocument();
    fixtures.input?.('pwd\n');
    await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'exchange', id: 'shell-1', input: 'pwd\n' }), { 'x-tiller-desktop': 'shell' }));
    expect(fixtures.output.some((bytes) => new TextDecoder().decode(bytes) === 'ok')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close terminal' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', { action: 'close', id: 'shell-1' }, { 'x-tiller-desktop': 'shell' }));
    vi.unstubAllGlobals();
  });
});

it('does not attach an old project shell after switching projects during creation', async () => {
  let complete: (value: unknown) => void = () => {};
  const pending = new Promise((resolve) => { complete = resolve; });
  vi.mocked(request).mockReset().mockImplementation(async (_path, data) => {
    const action = (data as { action: string }).action;
    if (action === 'new') return pending as never;
    if (action === 'list') return { tabs: [] } as never;
    throw new Error(`Unexpected ${action}`);
  });
  const { rerender } = render(<InteractiveTerminal project="old" />);
  fireEvent.click(await screen.findByRole('button', { name: 'New terminal' }));
  rerender(<InteractiveTerminal project="new" />);
  complete({ id: 'old-shell', cwd: '/old', next: 0, bytes: '', active: true, more: false });
  await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', { action: 'list', project_id: 'new' }, { 'x-tiller-desktop': 'shell' }));
  expect(screen.getByText('Open a terminal in the project folder.')).toBeInTheDocument();
  expect(request).not.toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'attach', id: 'old-shell' }), expect.anything());
});

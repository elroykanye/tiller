import { render, screen, waitFor, fireEvent } from './test-render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractiveTerminal, terminalTheme } from './interactive-terminal';
import { MONO, TOKENS } from './theme';

const fixtures = vi.hoisted(() => ({ input: null as null | ((data: string) => void), output: [] as Uint8Array[], options: [] as Record<string, unknown>[], focused: 0, keys: null as null | ((event: KeyboardEvent) => boolean) }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 24;
  options: Record<string, unknown>;
  constructor(options: Record<string, unknown>) { this.options = { ...options }; fixtures.options.push(this.options); }
  loadAddon() {} open() {} dispose() {} focus() { fixtures.focused += 1; }
  write(value: string | Uint8Array) { if (value instanceof Uint8Array) fixtures.output.push(value); }
  onData(callback: (data: string) => void) { fixtures.input = callback; return { dispose() {} }; }
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { fixtures.keys = handler; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

afterEach(() => { vi.clearAllMocks(); fixtures.output.length = 0; fixtures.options.length = 0; fixtures.focused = 0; fixtures.input = null; fixtures.keys = null; vi.unstubAllGlobals(); });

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
    expect(await screen.findByText('/project/nested')).toBeInTheDocument();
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  let complete: (value: unknown) => void = () => {};
  const pending = new Promise((resolve) => { complete = resolve; });
  vi.mocked(request).mockReset().mockImplementation(async (_path, data) => {
    const body = data as { action: string; target?: { project_id: string }; project_id?: string; id?: string };
    if (body.action === 'new') return (body.target?.project_id === 'old' ? pending : { id: 'new-shell', cwd: '/new', next: 0, bytes: '', active: true, more: false }) as never;
    if (body.action === 'list') return { tabs: body.project_id === 'new' ? [{ id: 'new-shell', cwd: '/new', number: 1, run_id: null, active: true }] : [] } as never;
    if (body.action === 'attach' || body.action === 'exchange') return { id: body.id, cwd: '/x', next: 0, bytes: '', active: true, more: false } as never;
    throw new Error(`Unexpected ${body.action}`);
  });
  // The old project has no shell, so the terminal opens one; the project switches before the engine answers.
  const { rerender } = render(<InteractiveTerminal project="old" />);
  await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'new', target: { project_id: 'old', run_id: null } }), expect.anything()));
  rerender(<InteractiveTerminal project="new" />);
  complete({ id: 'old-shell', cwd: '/old', next: 0, bytes: '', active: true, more: false });
  await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'attach', id: 'new-shell' }), expect.anything()));
  expect(request).not.toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'attach', id: 'old-shell' }), expect.anything());
});

// Elroy, 7 Dec: "Terminal looks terrible. It has to be an actual terminal, not a place to run shit." A terminal is a shell
// that is there when you open it, drawn in the app's own colours and type, filling its pane.
describe('an actual terminal', () => {
  const serveShell = (tabs: { id: string; number: number }[]) => {
    let made = tabs.map((t) => ({ ...t, cwd: '/project', run_id: null, active: true }));
    vi.mocked(request).mockImplementation(async (_path, data) => {
      const action = (data as { action: string }).action;
      if (action === 'list') return { tabs: made } as never;
      if (action === 'new') { made = [{ id: 'shell-9', number: 1, cwd: '/project', run_id: null, active: true }]; return { id: 'shell-9', cwd: '/project', next: 0, bytes: '', active: true, more: false } as never; }
      return { id: 'shell-9', cwd: '/project', next: 0, bytes: '', active: true, more: false } as never;
    });
  };

  // Sweep T9 (14 Dec): opening the Code tab put the keyboard in the shell, so Ctrl+P recalled shell history instead of
  // opening Find a file. The shell opens by itself but leaves the keyboard where it was until you click into it or ask for one.
  it('opens a shell in the project folder by itself when the project has none, without taking the keyboard', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    serveShell([]);
    render(<InteractiveTerminal project="project-1" />);
    await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'new' }), { 'x-tiller-desktop': 'shell' }));
    expect(await screen.findByRole('tab', { name: 'Terminal 1' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(request).toHaveBeenCalledWith('desktop/shell', expect.objectContaining({ action: 'attach' }), expect.anything()));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixtures.focused).toBe(0);
    expect(screen.queryByText(/Open a terminal/)).toBeNull();
  });

  it('takes the keyboard when you ask for a new terminal', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    serveShell([{ id: 'shell-1', number: 1 }]);
    render(<InteractiveTerminal project="project-1" />);
    await screen.findByRole('tab', { name: 'Terminal 1' });
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }));
    await waitFor(() => expect(fixtures.focused).toBeGreaterThan(0));
  });

  it('lets the app’s own shortcuts through instead of sending them to the shell', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    serveShell([{ id: 'shell-1', number: 1 }]);
    render(<InteractiveTerminal project="project-1" />);
    await waitFor(() => expect(fixtures.keys).not.toBeNull());
    const key = (k: string, ctrlKey = true) => fixtures.keys!(new KeyboardEvent('keydown', { key: k, ctrlKey }));
    for (const k of ['p', 'P', 'k', 'n', ',', '\\']) expect(key(k)).toBe(false);
    // Ordinary typing and the shell's own control keys still reach the shell.
    expect(key('c')).toBe(true);
    expect(key('r')).toBe(true);
    expect(key('p', false)).toBe(true);
  });

  it('draws in the app’s colours and monospace type, not a black box', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    serveShell([{ id: 'shell-1', number: 1 }]);
    render(<InteractiveTerminal project="project-1" />);
    await waitFor(() => expect(fixtures.options.length).toBeGreaterThan(0));
    expect(fixtures.options[0].fontFamily).toBe(MONO);
    expect(fixtures.options[0].theme).toEqual(terminalTheme('light'));
    expect(terminalTheme('light')).toMatchObject({ background: TOKENS.light.raised, foreground: TOKENS.light.ink, cursor: TOKENS.light.teal });
    expect(terminalTheme('dark')).toMatchObject({ background: TOKENS.dark.raised, foreground: TOKENS.dark.ink, cursor: TOKENS.dark.teal });
  });

  it('fills its pane instead of a fixed 300 px box', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    serveShell([{ id: 'shell-1', number: 1 }]);
    render(<InteractiveTerminal project="project-1" />);
    const screenBox = await screen.findByLabelText('Terminal');
    expect(screenBox.getAttribute('style') ?? '').not.toMatch(/height/);
    expect(screenBox).toHaveClass('c-term-screen');
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeInTheDocument();
  });
});

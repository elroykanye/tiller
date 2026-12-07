import { fireEvent, render, screen } from './test-render';
import { expect, it, vi } from 'vitest';
import { CodeWorkspace } from './code-workspace';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
vi.mock('./code-editor', () => ({ CodeEditor: () => <div>Editor</div> }));
vi.mock('./file-tree', () => ({ ProjectFileTree: () => <div>Tree</div> }));
import { request } from '../../lib/runner';
it('searches project filenames on the server and reports a result limit', async () => {
  vi.mocked(request).mockResolvedValueOnce({ paths: ['src/late-file.ts'], limited: true, incomplete: true });
  render(<CodeWorkspace project="p" />);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a file to open' }), { target: { value: 'late' } });
  expect(await screen.findByRole('button', { name: 'src/late-file.ts' })).toBeInTheDocument();
  expect(screen.getByText(/Search reached its limit/)).toBeInTheDocument();
  expect(screen.getByText(/Some folders could not be searched/)).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('projects/p/find-files?query=late', undefined, undefined, expect.any(AbortSignal));
});
it('focuses quick open when Ctrl P is pressed', () => {
  render(<CodeWorkspace project="p" />);
  fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
  expect(screen.getByRole('searchbox', { name: 'Find a file to open' })).toHaveFocus();
});
it('shows the project tree open and ready to click while no file is open (Manager, 7 Dec)', () => {
  render(<CodeWorkspace project="p" />);
  const tree = screen.getByText('Tree');
  expect(tree.closest('details')).toBeNull();
  expect(screen.queryByText('Browse folders')).toBeNull();
});
it('keeps the tree under Browse folders once a file is open, so the editor has the room', () => {
  render(<CodeWorkspace project="p" initialPath="README.md" />);
  expect(screen.getByText('Tree').closest('details')).not.toBeNull();
});
it('puts Back at the left end of the open-file row, sized to its label, when Code opened with no task (Manager, 7 Dec)', () => {
  const onBack = vi.fn();
  render(<CodeWorkspace project="p" onBack={onBack} />);
  const back = screen.getByRole('button', { name: 'Back' });
  const row = back.closest('.c-etabs');
  expect(row).not.toBeNull();
  expect(row!.firstElementChild!.contains(back)).toBe(true);
  expect(back).toHaveClass('mantine-Button-root');
  fireEvent.click(back);
  expect(onBack).toHaveBeenCalledOnce();
});
it('has no Back when a task is open', () => {
  render(<CodeWorkspace project="p" />);
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
});
it('scrolls the open file’s tab into view (frame 162-900: HELPERS.md was open with its tab scrolled out of the strip)', () => {
  const seen: string[] = [];
  const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { seen.push(this.getAttribute('aria-label') ?? ''); });
  render(<CodeWorkspace project="p" initialPath="HELPERS.md" />);
  expect(seen).toContain('HELPERS.md');
  spy.mockRestore();
});

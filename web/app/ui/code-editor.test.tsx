import { render, screen, waitFor, fireEvent, act } from './test-render';
import { describe, expect, it, vi } from 'vitest';
import { CodeEditor } from './code-editor';
import { EditorView } from '@codemirror/view';

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';

describe('project editor', () => {
  it('loads a file and saves the changed text with its version', async () => {
    vi.mocked(request).mockResolvedValueOnce({ text: 'hello', version: 'v1', line_ending: 'lf' })
      .mockResolvedValueOnce({ text: 'changed', version: 'v2', line_ending: 'lf' });
    render(<CodeEditor project="project-id" path="hello.txt" />);
    const editor = await screen.findByRole('textbox', { name: 'Editing hello.txt' });
    const view = EditorView.findFromDOM(editor);
    if (!view) throw new Error('Editor did not mount');
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'changed' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('projects/project-id/editor', { path: 'hello.txt', version: 'v1', text: 'changed' }));
  });

  it('gives the fold markers no native title tooltip (tour: "native title tooltip on › | ⌄" on every Code frame)', async () => {
    vi.mocked(request).mockResolvedValueOnce({ text: 'a', version: 'v1', line_ending: 'lf' });
    render(<CodeEditor project="p" path="fold.txt" />);
    const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: 'Editing fold.txt' }));
    expect(view!.state.phrase('Fold line')).toBe('');
    expect(view!.state.phrase('Unfold line')).toBe('');
  });
});

import { CodeWorkspace } from './code-workspace';

it('keeps an unsaved buffer when switching tabs and confirms before discarding it', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.endsWith('/tree-status')) return { entries: {} } as never;
    if (path.includes('/tree?')) return { entries: [] } as never;
    if (path.includes('/find-files?')) return { paths: ['b.txt'], limited: false } as never;
    return { text: path.includes('a.txt') ? 'alpha' : 'beta', version: 'v1', line_ending: '\n' } as never;
  });
  render(<CodeWorkspace project="p" initialPath="a.txt" />);
  const editor = await screen.findByRole('textbox', { name: 'Editing a.txt' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'unsaved' } }));
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a file to open' }), { target: { value: 'b.txt' } });
  fireEvent.click(await screen.findByRole('button', { name: 'b.txt' }));
  await screen.findByRole('textbox', { name: 'Editing b.txt' });
  fireEvent.click(screen.getByRole('tab', { name: /a.txt/ }));
  expect(screen.getByRole('textbox', { name: 'Editing a.txt' })).toHaveTextContent('unsaved');
  fireEvent.click(screen.getByRole('button', { name: 'Close a.txt' }));
  expect(screen.getByRole('dialog', { name: 'Discard unsaved changes' })).toHaveTextContent('a.txt');
  expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus(); // the safe choice is the default (Manager, 7 Dec)
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect(screen.getByRole('textbox', { name: 'Editing a.txt' })).toHaveTextContent('unsaved');
});

it('keeps the text and shows the server reason when a save conflicts', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ text: 'first\r\nsecond\r\n', version: 'old', line_ending: '\r\n' })
    .mockRejectedValueOnce(new Error('The file changed on disk.'));
  render(<CodeEditor project="p" path="windows.txt" />);
  const editor = await screen.findByRole('textbox', { name: 'Editing windows.txt' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ changes: { from: 0, insert: 'changed ' } }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The file changed on disk.');
  expect(editor).toHaveTextContent('changed first');
  expect(request).toHaveBeenLastCalledWith('projects/p/editor', { path: 'windows.txt', version: 'old', text: 'changed first\r\nsecond\r\n' });
});

it('passes selected text and its line numbers to the task action', async () => {
  vi.mocked(request).mockReset();
  vi.mocked(request).mockResolvedValueOnce({ text: 'one\ntwo\nthree', version: 'v1', line_ending: '\n' });
  const onSelection = vi.fn();
  render(<CodeEditor project="p" path="a.txt" onSelection={onSelection} />);
  const editor = await screen.findByRole('textbox', { name: 'Editing a.txt' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ selection: { anchor: 4, head: 7 } }));
  fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
  expect(onSelection).toHaveBeenCalledWith('Explain', 'a.txt', 'two', 2, 2);
});

it('loads language support for a TypeScript file', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ text: 'const answer = 42;', version: 'v1', line_ending: '\n' });
  render(<CodeEditor project="p" path="src/example.ts" />);
  expect(await screen.findByRole('textbox', { name: 'Editing src/example.ts' })).toHaveTextContent('const answer = 42;');
});

it('retains unsaved files when changing projects and returning', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => path.endsWith('/tree-status') ? { entries: {} } as never : path.includes('/tree?') ? { entries: [] } as never : { text: 'original', version: 'v1', line_ending: '\n' } as never);
  const { rerender } = render(<CodeWorkspace project="p1" initialPath="a.txt" />);
  const editor = await screen.findByRole('textbox', { name: 'Editing a.txt' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'unsaved' } }));
  rerender(<CodeWorkspace project="p2" initialPath={null} />);
  expect(await screen.findByText('Find a file to open in the editor.')).toBeInTheDocument();
  rerender(<CodeWorkspace project="p1" initialPath="a.txt" />);
  expect(screen.getByRole('textbox', { name: 'Editing a.txt' })).toHaveTextContent('unsaved');
});

it('opens Markdown rendered with project images and can switch to editing', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ text: '**Hello**\n\n![chart](images/chart.png)', version: 'v1', line_ending: '\n' });
  render(<CodeEditor project="p" path="docs/readme.md" />);
  expect(await screen.findByRole('img', { name: 'chart' })).toHaveAttribute('src', '/api/projects/p/image?path=docs%2Fimages%2Fchart.png');
  expect(screen.getByText('Hello', { selector: 'strong' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Markdown' }));
  expect(screen.getByRole('textbox', { name: 'Editing docs/readme.md' })).toBeVisible();
});

it('opens an editor at the requested search result line', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ text: 'one\ntwo\nthree', version: 'v1', line_ending: '\n' });
  render(<CodeEditor project="p" path="a.txt" initialLine={2} />);
  const editor = await screen.findByRole('textbox', { name: 'Editing a.txt' });
  await waitFor(() => expect(EditorView.findFromDOM(editor)?.state.selection.main.head).toBe(4));
});

// Sweep T12 (14 Dec): a README at the project root showed its name twice (tab and path line), and the preview offered Go to
// line and Save as grey buttons it could not use. The path line names folders only, and a preview offers only Edit.
it('names the folders on the path line and offers only what the preview can do', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ text: '# Tiller', version: 'v1', line_ending: '\n' });
  const { unmount } = render(<CodeEditor project="p" path="README.md" />);
  expect(await screen.findByRole('button', { name: 'Edit Markdown' })).toBeInTheDocument();
  expect(screen.queryByText('README.md')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Go to line' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Markdown' }));
  expect(screen.getByRole('button', { name: 'Go to line' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  unmount();
  render(<CodeEditor project="p" path="docs/guide/readme.md" />);
  expect(await screen.findByText('docs › guide')).toBeInTheDocument();
});

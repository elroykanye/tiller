// Audit #11 (4a4824d): "Selecting Code falls into the branch that renders the current task's note. Ctrl-backslash reaches
// the same state." Acceptance: "Open the referenced file or show a file chooser. Only offer the tab when it can do that."
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from './test-render';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame, type ProjectChoice } from './frame';
import { sampleWorkspace } from './sample';
import type { TaskChanges } from './changes';
import { EditorView } from '@codemirror/view';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
const reads: string[] = [];
function serve() {
  reads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    reads.push(url);
    const fork = url === '/api/chats/chat1/context/history' && typeof init?.body === 'string' && JSON.parse(init.body).action === 'fork';
    const body = fork ? { chat: { id: 'fork1', reply_session: 'fork1' } } : url === '/api/v1/projects/p1/sessions/fork1' ? { version: 1, session: 'fork1', state: 'idle', entries: [], approvals: [], held: [], owner: null } : url === '/api/chats/chat1/context/history' ? { rows: [{ id: 'e1', kind: 'message', role: 'user', text: 'Hello' }], count: 1, truncated: false }
      : url === '/api/v1/projects/p1/sessions/s1' ? { state: 'idle', context: { source: 'live', tokens: 25, window: 100, percent: 25, model: 'GPT' } }
      : url === '/api/v1/command-center' ? { sessions: [] }
      : url === '/api/desktop/shell' ? { tabs: [] }
      : url === '/api/projects/p1/tree?path=' ? { entries: [{ path: 'README.md', kind: 'file' }, { path: 'src', kind: 'directory' }] }
      : url === '/api/projects/p1/tree-status' ? { entries: {} }
      : url === '/api/projects/p1/search?query=needle&path=' ? { hits: [{ path: 'src/app.ts', line: 2, excerpt: 'needle' }], limited: false }
      : url === '/api/projects/p1/editor?path=src%2Fapp.ts' ? { text: 'export const app = 1;\nneedle\n', version: 'v1', line_ending: '\n' }
      : url === '/api/projects/p1/editor?path=README.md' ? { text: '# Readme\n', version: 'v1', line_ending: '\n' } : undefined;
    return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
  }));
}
afterEach(() => vi.unstubAllGlobals());

const projects: ProjectChoice = { list: [{ id: 'p1', name: 'docs-site' }], current: 'p1', pick: () => {}, added: () => {} };
const task = sampleWorkspace.tasks[0];
const edited = (path: string): TaskChanges => ({ files: [{ path, status: 'modified', added: 1, removed: 0, edits: [], uncaptured: 0 }] });

describe('the Code tab (audit #11)', () => {
  it('opens the first file the task changed that still exists, read from the project, and never shows the task note instead', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: { files: [{ ...edited('gone.ts').files[0], status: 'deleted' }, ...edited('src/app.ts').files] } }} />);
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
    const panel = screen.getByRole('tabpanel', { name: 'Code' });
    expect(await within(panel).findByRole('textbox', { name: 'Editing src/app.ts' })).toHaveTextContent('export const app = 1;');
    expect(reads).toContain('/api/projects/p1/editor?path=src%2Fapp.ts');
    expect(reads).not.toContain('/api/projects/p1/editor?path=gone.ts'); // a file the task deleted cannot be opened
    if (task.note) expect(panel).not.toHaveTextContent(task.note);
    const editor = within(panel).getByRole('textbox', { name: 'Editing src/app.ts' });
    const editorView = EditorView.findFromDOM(editor);
    if (!editorView) throw new Error('Editor did not mount');
    act(() => editorView.dispatch({ changes: { from: 0, insert: '// draft\n' } }));
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Conversation/ }));
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
    expect(within(screen.getByRole('tabpanel', { name: 'Code' })).getByRole('textbox', { name: 'Editing src/app.ts' })).toHaveTextContent('// draft');

  });

  it('with no changed file it shows the project file chooser, and a pick opens that file', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: { files: [] } }} />);
    await user.keyboard('{Control>}\\{/Control}');
    const panel = screen.getByRole('tabpanel', { name: 'Code' });
    // With no file open the tree is shown open, with nothing to unfold first (Manager, 7 Dec).
    expect(within(panel).queryByText('Browse folders')).toBeNull();
    await user.click(await within(panel).findByRole('button', { name: 'README.md' }));
    expect(await within(panel).findByRole('heading', { name: 'Readme' })).toBeInTheDocument();
  });

  it('keeps the selected file when returning from conversation', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: edited('src/app.ts') }} />);
    const views = screen.getByRole('tablist', { name: 'Task views' });
    await user.click(within(views).getByRole('tab', { name: /Code/ }));
    await screen.findByRole('textbox', { name: 'Editing src/app.ts' });
    await user.click(screen.getByText('Browse folders'));
    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(await screen.findByRole('heading', { name: 'Readme' })).toBeInTheDocument();
    await user.click(within(views).getByRole('tab', { name: /Conversation/ }));
    await user.click(within(views).getByRole('tab', { name: /Code/ }));
    expect(screen.getByRole('tab', { name: 'README.md' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens a sidebar file and a content search result in the editor at its line', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} />);
    await user.click(screen.getByRole('button', { name: 'Files' }));
    await user.click(await screen.findByRole('button', { name: 'README.md' }));
    expect(await screen.findByRole('heading', { name: 'Readme' })).toBeInTheDocument();
    const side = screen.getByRole('complementary', { name: 'Side panel' });
    await user.click(within(side).getByRole('button', { name: 'Rename' }));
    const destination = within(side).getByRole('textbox', { name: 'New path' });
    await user.clear(destination);
    await user.type(destination, 'renamed.md');
    await user.click(within(side).getByRole('button', { name: 'Rename item' }));
    expect(within(side).getByRole('alert')).toHaveTextContent('Close open files');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search file contents' }), 'needle');
    const searchForm = screen.getByRole('searchbox', { name: 'Search file contents' }).closest('form');
    if (!searchForm) throw new Error('Search form missing');
    await user.click(within(searchForm).getByRole('button', { name: 'Search' }));
    await user.click(await screen.findByRole('button', { name: /src\/app\.ts:2/ }));
    const editor = await screen.findByRole('textbox', { name: 'Editing src/app.ts' });
    const view = EditorView.findFromDOM(editor);
    expect(view?.state.doc.lineAt(view.state.selection.main.head).number).toBe(2);
  });

  it('opens a verified fork from solo-chat history in Sessions', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} conversations={{ [task.id]: { running: false, contextPercent: null, entries: [], nativeSession: { projectId: 'p1', sessionId: 's1' }, historyChatId: 'chat1' } }} />);
    await user.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByText('1 entry')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fork from this entry' }));
    expect(await screen.findByRole('heading', { name: 'Forked session' })).toBeInTheDocument();
    expect(reads).toContain('/api/v1/projects/p1/sessions/fork1');
    expect(reads).toContain('/api/chats/chat1/context/history');
  });

  it('reads Context from the reported native session, never from a task ID', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} conversations={{ [task.id]: { running: false, contextPercent: null, entries: [], nativeSession: { projectId: 'p1', sessionId: 's1' } } }} />);
    await user.click(screen.getByRole('button', { name: 'Context' }));
    expect(await screen.findByText('25 of 100 tokens · 25% used')).toBeInTheDocument();
    expect(reads).toContain('/api/v1/projects/p1/sessions/s1');
  });

  it('opens actual session usage and explains unavailable subscription spend', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} />);
    await user.click(screen.getByRole('button', { name: 'Usage' }));
    expect(await screen.findByText('No Pi sessions reported.')).toBeInTheDocument();
    expect(screen.getByText(/Subscription spend is not reported by Pi/)).toBeInTheDocument();
  });

  it('offers an interactive terminal in the selected project', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} />);
    await user.click(screen.getByRole('button', { name: 'Terminal' }));
    expect(await screen.findByRole('button', { name: 'New terminal' })).toBeInTheDocument();
    // It opens a shell by itself (Elroy, 7 Dec: an actual terminal), so there is no "open one" prompt to press first.
    expect(screen.queryByText(/Open a terminal/)).toBeNull();
    expect(reads).toContain('/api/desktop/shell');
  });

  it('opens project files even before a task exists', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame workspace={{ ...sampleWorkspace, tasks: [] }} projects={projects} />);
    await user.click(screen.getByRole('button', { name: 'Open project files' }));
    expect(await screen.findByRole('tabpanel', { name: 'Code' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'What do you want to do?' })).toBeInTheDocument();
  });

  it('is not offered, and Ctrl \\ does nothing, when no project is open to read files from', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} />);
    const tabs = screen.getByRole('tablist', { name: 'Task views' });
    expect(within(tabs).queryByRole('tab', { name: /Code/ })).toBeNull();
    await user.keyboard('{Control>}\\{/Control}');
    expect(within(tabs).getByRole('tab', { name: /Conversation/ })).toHaveAttribute('aria-selected', 'true');
  });
});

it('sends a selected code passage to the current task and keeps the existing chat draft', async () => {
  serve();
  const user = userEvent.setup();
  const onSend = vi.fn().mockResolvedValue(undefined);
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} conversations={{ [task.id]: { running: false, contextPercent: null, entries: [] } }} routes={{ onSend }} changes={{ [task.id]: edited('src/app.ts') }} />);
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Existing draft');
  await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
  const editor = await screen.findByRole('textbox', { name: 'Editing src/app.ts' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ selection: { anchor: 0, head: 21 } }));
  await user.click(screen.getByRole('button', { name: 'Explain' }));
  expect(onSend).toHaveBeenCalledWith(task.id, expect.stringContaining('src/app.ts'));
  expect(onSend).toHaveBeenCalledWith(task.id, expect.stringContaining('export const app = 1;'));
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Existing draft');
});

it('keeps a rejected code selection in the originating task draft', async () => {
  serve();
  const user = userEvent.setup();
  const onSend = vi.fn().mockRejectedValue(new Error('Session offline'));
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} conversations={{ [task.id]: { running: false, contextPercent: null, entries: [] } }} routes={{ onSend }} changes={{ [task.id]: edited('src/app.ts') }} />);
  await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
  const editor = await screen.findByRole('textbox', { name: 'Editing src/app.ts' });
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('Editor did not mount');
  act(() => view.dispatch({ selection: { anchor: 0, head: 21 } }));
  await user.click(screen.getByRole('button', { name: 'Fix' }));
  expect(await screen.findByText(/Selection was not sent: Session offline/)).toBeInTheDocument();
  expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toContain('export const app = 1;');
});

describe('Code phase 2 in the Code tab', () => {
  it('has the bottom pane under the editor, opening on the Terminal in the project folder', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: edited('src/app.ts') }} />);
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
    const panel = screen.getByRole('tabpanel', { name: 'Code' });
    const pane = within(panel).getByRole('region', { name: 'Bottom pane' });
    expect(within(pane).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Terminal', 'Problems', 'Tasks', 'Agent log']);
    expect(within(pane).getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('the task view tabs (prototype .views, svg.i 16px)', () => {
  it('draws each tab icon at the prototype 16px, so the tabs sit where the prototype puts them', () => {
    serve();
    render(<CalmFrame opensOn="task" workspace={sampleWorkspace} projects={projects} />);
    const tabs = within(screen.getByRole('tablist', { name: 'Task views' })).getAllByRole('tab');
    expect(tabs.length).toBeGreaterThanOrEqual(2);
    for (const tab of tabs) expect(tab.querySelector('svg')).toHaveAttribute('width', '16');
  });
});

// Sweep T10 (14 Dec): a lane task's Code tab listed the main project's files and opened its terminal there, while the
// header said the lane works in its own worktree. The lane's worktree is a project of its own; Code reads that one.
describe('a lane task’s Code tab', () => {
  it('reads the files of the lane’s worktree, not the main project', async () => {
    serve();
    const user = userEvent.setup();
    const laneTask = { ...task, codeProject: 'lane-wt' };
    render(<CalmFrame opensOn="task" workspace={{ ...sampleWorkspace, tasks: [laneTask, ...sampleWorkspace.tasks.slice(1)] }} projects={projects} changes={{ [task.id]: edited('src/app.ts') }} />);
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
    await vi.waitFor(() => expect(reads).toContain('/api/projects/lane-wt/editor?path=src%2Fapp.ts'));
    expect(reads).not.toContain('/api/projects/p1/editor?path=src%2Fapp.ts');
  });
});

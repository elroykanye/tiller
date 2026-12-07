// Ctrl K (Manager, 7 Dec, batch 3): the prototype palette (prototype.html palette()) groups its rows under headings
// (Tasks, Files, Commands, Team, Settings, Panels) and lists project files by name with their folder beside it. A file
// row opens the file in the Code view. Files come from the project's own find-files search, never from a fixed list.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame, type ProjectChoice } from './frame';
import { sampleWorkspace } from './sample';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const reads: string[] = [];
function serve() {
  reads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    reads.push(url);
    const body = url === '/api/projects/p1/find-files?query=app' || url === '/api/projects/p1/find-files?query=e' ? { paths: ['src/app.ts', 'apply.md'], limited: false }
      : url.startsWith('/api/projects/p1/find-files?') ? { paths: [], limited: false }
      : url === '/api/projects/p1/editor?path=src%2Fapp.ts' ? { text: 'export const app = 1;\n', version: 'v1', line_ending: '\n' }
      : url === '/api/projects/p1/tree?path=' ? { entries: [] }
      : url === '/api/projects/p1/tree-status' ? { entries: {} }
      : url === '/api/desktop/shell' ? { tabs: [] } : undefined;
    return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 404 : 200 });
  }));
}
afterEach(() => vi.unstubAllGlobals());

const projects: ProjectChoice = { list: [{ id: 'p1', name: 'docs-site' }], current: 'p1', pick: () => {}, added: () => {} };
const results = () => screen.getByRole('listbox', { name: 'Results' });
const groups = () => within(results()).queryAllByRole('group').map((g) => g.getAttribute('aria-label'));

describe('the Ctrl K palette', () => {
  it('puts its rows under group headings in the prototype order', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
    await user.keyboard('{Control>}k{/Control}');
    expect(groups()).toEqual(['Tasks', 'Commands', 'Settings', 'Panels']);
    const tasks = within(results()).getByRole('group', { name: 'Tasks' });
    expect(within(tasks).getAllByRole('option')).toHaveLength(sampleWorkspace.tasks.length);
    expect(within(tasks).getByText('Tasks')).toBeInTheDocument(); // the heading is on screen, not only a name
  });

  it('lists project files by name with their folder, read from find-files, and opens a pick in the Code view', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('app');
    const files = await within(results()).findByRole('group', { name: 'Files' });
    const rows = within(files).getAllByRole('option');
    expect(rows.map((r) => r.textContent)).toEqual(['app.tssrc', 'apply.md']);
    expect(reads).toContain('/api/projects/p1/find-files?query=app');
    await user.click(rows[0]);
    expect(screen.queryByRole('dialog', { name: 'Command menu' })).not.toBeInTheDocument();
    const code = screen.getByRole('tabpanel', { name: 'Code' });
    expect(await within(code).findByRole('textbox', { name: 'Editing src/app.ts' })).toHaveTextContent('export const app = 1;');
  });

  it('keeps arrow and Enter in step with the grouped order, and counts the rows it shows', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
    await user.keyboard('{Control>}k{/Control}');
    // "e" matches rows before Files (Tasks) and after it (Commands, Settings, Panels), so the cursor must follow the groups.
    await user.keyboard('e');
    await within(results()).findByRole('group', { name: 'Files' });
    expect(groups()[0]).toBe('Tasks');
    const all = within(results()).getAllByRole('option');
    expect(screen.getByText(`${all.length} items`)).toBeInTheDocument();
    const firstFile = all.findIndex((o) => o.textContent === 'app.tssrc');
    for (let i = 0; i < firstFile; i++) await user.keyboard('{ArrowDown}');
    expect(all[firstFile]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    expect(await within(screen.getByRole('tabpanel', { name: 'Code' })).findByRole('textbox', { name: 'Editing src/app.ts' })).toBeInTheDocument();
  });

  it('asks for files only once typing pauses, and not at all with no project open', async () => {
    serve();
    const user = userEvent.setup();
    const { unmount } = render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('ap');
    await user.keyboard('p');
    await within(results()).findByRole('group', { name: 'Files' });
    expect(reads.filter((u) => u.includes('/find-files?'))).toEqual(['/api/projects/p1/find-files?query=app']);
    unmount();
    serve();
    render(<CalmFrame workspace={sampleWorkspace} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('app');
    await new Promise((r) => setTimeout(r, 300));
    expect(reads.some((u) => u.includes('/find-files?'))).toBe(false);
    expect(groups()).not.toContain('Files');
  });
});

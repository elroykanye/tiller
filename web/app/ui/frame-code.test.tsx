// Audit #11 (4a4824d): "Selecting Code falls into the branch that renders the current task's note. Ctrl-backslash reaches
// the same state." Acceptance: "Open the referenced file or show a file chooser. Only offer the tab when it can do that."
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalmFrame, type ProjectChoice } from './frame';
import { sampleWorkspace } from './sample';
import type { TaskChanges } from './changes';

const reads: string[] = [];
function serve() {
  reads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    reads.push(url);
    const body = url === '/api/projects/p1/files' ? { paths: ['README.md', 'src/app.ts'] }
      : url === '/api/projects/p1/files?path=src%2Fapp.ts' ? { text: 'export const app = 1;\n' }
        : url === '/api/projects/p1/files?path=README.md' ? { text: '# Readme\n' } : undefined;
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
    render(<CalmFrame workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: { files: [{ ...edited('gone.ts').files[0], status: 'deleted' }, ...edited('src/app.ts').files] } }} />);
    await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Code/ }));
    const panel = screen.getByRole('tabpanel', { name: 'Code' });
    expect(await within(panel).findByText('export const app = 1;', { exact: false })).toBeInTheDocument();
    expect(reads).toContain('/api/projects/p1/files?path=src%2Fapp.ts');
    expect(reads).not.toContain('/api/projects/p1/files?path=gone.ts'); // a file the task deleted cannot be opened
    if (task.note) expect(panel).not.toHaveTextContent(task.note);
  });

  it('with no changed file it shows the project file chooser, and a pick opens that file', async () => {
    serve();
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} projects={projects} changes={{ [task.id]: { files: [] } }} />);
    await user.keyboard('{Control>}\\{/Control}');
    const panel = screen.getByRole('tabpanel', { name: 'Code' });
    await user.click(await within(panel).findByRole('button', { name: 'README.md' }));
    expect(await within(panel).findByText('# Readme', { exact: false })).toBeInTheDocument();
  });

  it('is not offered, and Ctrl \\ does nothing, when no project is open to read files from', async () => {
    const user = userEvent.setup();
    render(<CalmFrame workspace={sampleWorkspace} />);
    const tabs = screen.getByRole('tablist', { name: 'Task views' });
    expect(within(tabs).queryByRole('tab', { name: /Code/ })).toBeNull();
    await user.keyboard('{Control>}\\{/Control}');
    expect(within(tabs).getByRole('tab', { name: /Conversation/ })).toHaveAttribute('aria-selected', 'true');
  });
});

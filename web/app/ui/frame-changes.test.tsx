// The frame's Changes tab and side panel read the task's verified edits; a task ready for review is accepted or
// returned through routes.onReview with the checkpoint entry the review was shown for (review_task, request 2).
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { parseUnifiedDiff } from './conversation';
import type { TaskChanges } from './changes';
import type { CalmWorkspace } from './sample';

const ws: CalmWorkspace = { sample: true, project: 'pi-workbench', spendToday: '', tasks: [
  { id: 'icon', title: 'Desktop icon fallback', state: 'review', note: 'ready', project: 'pi-workbench', lane: 'Review', branch: 'tiller/lane-review', added: 3, removed: 1, files: 2, checkpointEntry: 'v9' },
  { id: 'docs', title: 'Install guide for Fedora', state: 'backlog', note: 'TIL-20', project: 'pi-workbench', lane: null, branch: null },
] };
const changes: Record<string, TaskChanges> = { icon: { files: [
  { path: 'src/icon.rs', status: 'modified', added: 2, removed: 1, edits: parseUnifiedDiff('diff --git a/src/icon.rs b/src/icon.rs\n@@ -1,1 +1,2 @@\n-a\n+b\n+c\n'), uncaptured: 0 },
  { path: 'assets/icon.png', status: 'added', added: 1, removed: 0, edits: parseUnifiedDiff('diff --git a/assets/icon.png b/assets/icon.png\nnew file mode 100644\n@@ -0,0 +1,1 @@\n+x\n'), uncaptured: 0 },
] } };
const tab = (name: RegExp) => within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name });

describe('the Changes tab in the frame', () => {
  it('draws the side panel and centre file rows as one prototype .rf row: letter, regular name, counts (Manager, run 5 frame 045)', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    await user.click(tab(/Changes/));
    const side = screen.getByRole('list', { name: 'Changed files in this task' });
    const centre = screen.getByRole('listbox', { name: 'Changed files' });
    const shape = (row: Element) => [...row.children].map((c) => c.className.split(' ')[0]);
    const sideRows = [...side.querySelectorAll('.c-rf')], centreRows = [...centre.querySelectorAll('.c-rf')];
    expect(sideRows).toHaveLength(2);
    expect(centreRows).toHaveLength(2);
    for (const row of [...sideRows, ...centreRows]) {
      expect(shape(row)).toEqual(['c-rf-b', 'c-rf-name', 'c-diffstat']);
      expect(row.querySelector('code')).toBeNull(); // a <code> name was bold mono beside a regular centre list
    }
    expect(sideRows.map((r) => r.textContent)).toEqual(centreRows.map((r) => r.textContent));
    expect(sideRows[0]).toHaveTextContent('M src/icon.rs +2 −1');
  });

  it('counts the changed files on the tab and shows them with their diff', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    expect(tab(/Changes/)).toHaveTextContent(/Changes\s*2$/);
    await user.click(tab(/Changes/));
    expect(screen.getByRole('listbox', { name: 'Changed files' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Diff of src/icon.rs' })).toBeInTheDocument();
  });

  it('lists the changed files in the side panel, and opens one in the Changes tab', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    const panel = screen.getByRole('complementary', { name: 'Side panel' });
    await user.click(within(panel).getByRole('button', { name: /assets\/icon.png/ }));
    expect(tab(/Changes/)).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('table', { name: 'Diff of assets/icon.png' })).toBeInTheDocument();
  });

  it('accepts a task ready for review with its checkpoint entry', async () => {
    const user = userEvent.setup();
    const onReview = vi.fn();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} routes={{ onReview }} />);
    await user.click(tab(/Changes/));
    await user.click(within(screen.getByRole('group', { name: 'Review' })).getByRole('button', { name: 'Accept' }));
    expect(onReview).toHaveBeenCalledWith('icon', true, 'v9');
  });

  it('keeps the review actions disabled without a review route', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    await user.click(tab(/Changes/));
    expect(within(screen.getByRole('group', { name: 'Review' })).getByRole('button', { name: 'Accept' })).toBeDisabled();
  });

  it('says a task without verified edits has none yet', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} changes={changes} />);
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Install guide/ }));
    await user.click(tab(/Changes/));
    expect(screen.getByText(/No verified edits/)).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Review' })).not.toBeInTheDocument();
  });
});

describe('one source for the counts (MGR on 2141e40)', () => {
  it('leaves the tab count blank and says the diffs are not read yet when only the engine totals are known', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(tab(/Changes/)).toHaveTextContent(/^Changes$/);
    await user.click(tab(/Changes/));
    const body = screen.getByRole('tabpanel', { name: 'Changes' });
    expect(body).toHaveTextContent('Applied edits +3 −1 in 2 files');
    expect(body).toHaveTextContent(/diffs have not been read yet/);
    expect(body).not.toHaveTextContent(/No verified edits/);
  });
});

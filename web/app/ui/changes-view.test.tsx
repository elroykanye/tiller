// The Changes tab: the files a task edited (verified by Pi), each file's diff, and for a task ready for review the
// Accept and Return actions, sent as review_task through a route the frame passes only when the engine has one.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ChangesView } from './changes-view';
import { parseUnifiedDiff } from './conversation';
import type { TaskChanges } from './changes';

const a = parseUnifiedDiff('diff --git a/src/a.rs b/src/a.rs\n@@ -3,1 +3,2 @@\n-old\n+new\n+more\n')[0];
const t = parseUnifiedDiff('diff --git a/tests/t.ts b/tests/t.ts\nnew file mode 100644\n@@ -0,0 +1,1 @@\n+test()\n')[0];
const changes: TaskChanges = {
  files: [
    { path: 'src/a.rs', status: 'modified', added: 2, removed: 1, edits: [a], uncaptured: 0 },
    { path: 'tests/t.ts', status: 'added', added: 1, removed: 0, edits: [t], uncaptured: 0 },
    { path: 'big.json', status: 'modified', added: 900, removed: 12, edits: [], uncaptured: 1 },
  ],
};

describe('the Changes tab', () => {
  it('does not guess whether a file was added or modified without a diff', () => {
    const unmeasured: TaskChanges = { files: [{ path: 'index.html', status: 'changed', added: null, removed: null, edits: [], uncaptured: 1 }] };
    render(<ChangesView changes={unmeasured} branch={null} applied={null} reviewing={false} />);
    expect(screen.getByLabelText('Changed; file status not measured')).toHaveTextContent('•');
    expect(screen.getByRole('option', { name: /index.html/ })).not.toHaveTextContent(/^M /);
  });
  it('lists the files with their status letter and counts, and shows the first file diff', () => {
    render(<ChangesView changes={changes} branch="task/restore" applied={null} reviewing={false} />);
    const list = screen.getByRole('listbox', { name: 'Changed files' });
    expect(within(list).getAllByRole('option').map((o) => o.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'M src/a.rs +2 −1', 'A tests/t.ts +1 −0', 'M big.json +900 −12',
    ]);
    expect(within(list).getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('table', { name: 'Diff of src/a.rs' })).toBeInTheDocument();
    expect(screen.getByText('task/restore')).toBeInTheDocument();
  });

  it('shows another file when you pick it, and walks the list with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} />);
    await user.click(screen.getByRole('option', { name: /tests\/t.ts/ }));
    expect(screen.getByRole('table', { name: 'Diff of tests/t.ts' })).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /big.json/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('table', { name: 'Diff of src/a.rs' })).toBeInTheDocument();
  });

  it('says when a file patch was not captured instead of showing an empty diff', async () => {
    const user = userEvent.setup();
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} onAddComment={vi.fn()} />);
    expect(screen.getByText(/Click any line to comment/)).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: /big.json/ }));
    expect(screen.queryByText(/Click any line to comment/)).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /Diff of big.json/ })).not.toBeInTheDocument();
    expect(screen.getByText(/patch was not captured/i)).toBeInTheDocument();
  });

  it('shows unmeasured counts as a dash, never as zero', () => {
    render(<ChangesView changes={{ files: [{ path: 'blob.bin', status: 'modified', added: null, removed: null, edits: [], uncaptured: 1 }] }}
      branch={null} applied={null} reviewing={false} />);
    expect(screen.getByRole('option', { name: /blob.bin/ })).toHaveTextContent(/^M blob.bin –$/);
  });

  it('says there are no verified edits yet when the task has none', () => {
    render(<ChangesView changes={{ files: [] }} branch={null} applied={null} reviewing={false} />);
    expect(screen.queryByRole('listbox', { name: 'Changed files' })).not.toBeInTheDocument();
    expect(screen.getByText(/No verified edits/)).toBeInTheDocument();
  });

  it('shows the applied-edit totals when the engine measured them', () => {
    render(<ChangesView changes={changes} branch={null} applied="Applied edits +31 −4 in 2 files" reviewing={false} />);
    expect(screen.getByText('Applied edits +31 −4 in 2 files')).toBeInTheDocument();
  });
});

describe('reviewing a task', () => {
  it('has no review actions while the task is not ready for review', () => {
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} onReview={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Accept/ })).not.toBeInTheDocument();
  });

  it('accepts or returns the task through the review route', async () => {
    const user = userEvent.setup();
    const onReview = vi.fn();
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing onReview={onReview} />);
    const bar = screen.getByRole('group', { name: 'Review' });
    await user.click(within(bar).getByRole('button', { name: /Accept/ }));
    expect(onReview).toHaveBeenLastCalledWith(true);
    await user.click(within(bar).getByRole('button', { name: /Return/ }));
    expect(onReview).toHaveBeenLastCalledWith(false);
    expect(bar).not.toHaveTextContent(/merge/i);
  });

  it('keeps Accept and Return disabled, and says why, when there is no review route', () => {
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing />);
    for (const name of [/Accept/, /Return/]) {
      const b = screen.getByRole('button', { name });
      expect(b).toBeDisabled();
      expect(b).toHaveAccessibleDescription(/not connected yet/i);
    }
  });
});

describe('a file row', () => {
  it('keeps status, path and counts in one row, with the full path in its title for a truncated name', () => {
    render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} />);
    const row = screen.getByRole('option', { name: /src\/a.rs/ });
    expect(row.children).toHaveLength(3);
    expect(row.querySelector('[data-tip="src/a.rs"]')).toHaveTextContent('src/a.rs');
  });
});

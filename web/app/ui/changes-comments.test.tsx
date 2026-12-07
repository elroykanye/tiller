import { expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { ChangesView } from './changes-view';
import { parseUnifiedDiff } from './conversation';
const patch = parseUnifiedDiff('diff --git a/a.ts b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n')[0];
const changes = { files: [{ path: 'a.ts', status: 'modified' as const, added: 1, removed: 1, edits: [patch], uncaptured: 0 }] };
it('attaches a comment to a specific diff line and preserves its anchor', async () => {
  const user = userEvent.setup(); const onAddComment = vi.fn();
  render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} comments={[]} onAddComment={onAddComment} />);
  await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Why this change?');
  await user.click(screen.getByRole('button', { name: 'Add comment' }));
  expect(onAddComment).toHaveBeenCalledWith(expect.objectContaining({ path: 'a.ts', oldLine: null, newLine: 1, lineText: 'new', text: 'Why this change?' }));
});
it('lists draft comments and sends them as a group through the owner', async () => {
  const user = userEvent.setup(); const onSendComments = vi.fn(); const onDeleteComment = vi.fn();
  const comments = [{ id: 'c', path: 'a.ts', oldLine: null, newLine: 1, lineText: 'new', text: 'Why?', sent: false }];
  render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} comments={comments} onAddComment={vi.fn()} onDeleteComment={onDeleteComment} onSendComments={onSendComments} />);
  expect(screen.getByText('Why?')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Send 1 to the agent' }));
  expect(onSendComments).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Delete comment' }));
  expect(onDeleteComment).toHaveBeenCalledWith('c');
});

// Prototype inline comment (prototype.html commentBox, renderReview; Manager run 4 items 1 and 4): the form and every saved
// comment sit inside the diff, right under their line; Add comment is the primary action after a ghost Cancel; the review bar
// counts the drafts ready to send.
it('opens the comment form inside the diff under its line, focused, with Cancel then a primary Add comment', async () => {
  const user = userEvent.setup();
  render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} comments={[]} onAddComment={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  const rows = within(screen.getByRole('table', { name: 'Diff of a.ts' })).getAllByRole('row');
  const at = rows.findIndex((r) => within(r).queryByRole('textbox'));
  expect(at).toBeGreaterThan(0);
  expect(rows[at - 1]).toHaveTextContent('new');
  const box = within(rows[at]).getByRole('textbox', { name: 'Comment' });
  expect(box).toHaveFocus();
  expect(box).toHaveAttribute('placeholder', 'Comment on line 1…');
  const buttons = within(rows[at]).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('data-variant')]);
  expect(buttons.map(([t]) => t)).toEqual(['Cancel', 'Add comment']);
  expect(buttons[1][1]).toBe('filled');
  expect(buttons[0][1]).toBe('subtle');
});
it('shows a saved comment under its line and counts the drafts in the review bar', async () => {
  const comments = [{ id: 'c', path: 'a.ts', oldLine: null, newLine: 1, lineText: 'new', text: 'Why?', sent: false }];
  const { rerender } = render(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} comments={comments} onAddComment={vi.fn()} onDeleteComment={vi.fn()} onSendComments={vi.fn()} />);
  const rows = within(screen.getByRole('table', { name: 'Diff of a.ts' })).getAllByRole('row');
  const at = rows.findIndex((r) => r.textContent?.includes('Why?'));
  expect(rows[at - 1]).toHaveTextContent('new');
  expect(rows[at]).toHaveTextContent(/^You/);
  const bar = screen.getByRole('group', { name: 'Review' });
  expect(bar).toHaveTextContent('1 comment ready to send');
  expect(within(bar).getByRole('button', { name: 'Send 1 to the agent' })).toHaveAttribute('data-variant', 'filled');
  rerender(<ChangesView changes={changes} branch={null} applied={null} reviewing={false} comments={[]} onAddComment={vi.fn()} />);
  expect(screen.queryByRole('group', { name: 'Review' })).toBeNull();
});

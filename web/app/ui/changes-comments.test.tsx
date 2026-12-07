import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
  await user.click(screen.getByRole('button', { name: 'Send 1 to agent' }));
  expect(onSendComments).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Delete comment' }));
  expect(onDeleteComment).toHaveBeenCalledWith('c');
});

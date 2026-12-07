import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';
import { parseUnifiedDiff } from './conversation';
afterEach(() => localStorage.removeItem('tiller.review-comment-drafts.v1'));
const task = sampleWorkspace.tasks[0];
const diff = parseUnifiedDiff('diff --git a/a.ts b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n')[0];
const changes = { [task.id]: { files: [{ path: 'a.ts', status: 'modified' as const, added: 1, removed: 1, edits: [diff], uncaptured: 0 }] } };
it('keeps review comments with the task and marks them sent only after acceptance', async () => {
  const send = vi.fn().mockResolvedValue(undefined); const user = userEvent.setup();
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} changes={changes} routes={{ onSend: send }} />);
  const tab = (name: RegExp) => within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name });
  await user.click(tab(/Changes/));
  await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Please check this');
  await user.click(screen.getByRole('button', { name: 'Add comment' }));
  await user.click(tab(/Conversation/)); await user.click(tab(/Changes/));
  expect(screen.getByText('Please check this')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Send 1 to the agent' }));
  expect(send).toHaveBeenCalledWith(task.id, expect.stringContaining('Please check this'));
  expect(await screen.findByText('· Sent')).toBeInTheDocument();
});
it('keeps unsent review comments after a send failure and does not put them on another task', async () => {
  const send = vi.fn().mockRejectedValue(new Error('Offline')); const user = userEvent.setup();
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} changes={changes} routes={{ onSend: send }} />);
  const tab = (name: RegExp) => within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name });
  await user.click(tab(/Changes/)); await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Keep me'); await user.click(screen.getByRole('button', { name: 'Add comment' }));
  await user.click(screen.getByRole('button', { name: 'Send 1 to the agent' }));
  expect(await screen.findByText(/Review comments were not sent: Offline/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send 1 to the agent' })).toBeEnabled();
  const tasks = within(screen.getByRole('navigation', { name: 'Tasks' }));
  await user.click(tasks.getByRole('button', { name: /Bundle PNG icon/ })); await user.click(tab(/Changes/));
  expect(screen.queryByText('Keep me')).not.toBeInTheDocument();
  await user.click(tasks.getByRole('button', { name: new RegExp(task.title) })); await user.click(tab(/Changes/));
  expect(screen.getByText('Keep me')).toBeInTheDocument();
});

it('restores unsent review comments after the workspace is reopened', async () => {
  localStorage.removeItem('tiller.review-comment-drafts.v1');
  const user = userEvent.setup(); const routes = { onSend: vi.fn() };
  const first = render(<CalmFrame opensOn="task" workspace={sampleWorkspace} changes={changes} routes={routes} />);
  const tab = () => within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Changes/ });
  await user.click(tab()); await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Survive restart'); await user.click(screen.getByRole('button', { name: 'Add comment' }));
  first.unmount();
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} changes={changes} routes={routes} />);
  await user.click(tab());
  expect(await screen.findByText('Survive restart')).toBeInTheDocument();
});

// The Comments side panel (prototype panel 'comments'): the task's review comments with where each one is, or a note
// saying how to add one; never a "coming" placeholder (Manager run 4 item 1).
it('lists the task review comments in the Comments side panel', async () => {
  const user = userEvent.setup();
  render(<CalmFrame opensOn="task" workspace={sampleWorkspace} changes={changes} routes={{ onSend: vi.fn() }} />);
  const rail = within(screen.getByRole('toolbar', { name: 'Panels' }));
  await user.click(rail.getByRole('button', { name: 'Comments' }));
  const side = () => screen.getByRole('complementary', { name: 'Side panel' });
  expect(side()).toHaveTextContent('No review comments yet. Click a line in Changes to add one.');
  expect(side()).not.toHaveTextContent('Coming in this build');
  await user.click(within(screen.getByRole('tablist', { name: 'Task views' })).getByRole('tab', { name: /Changes/ }));
  await user.click(screen.getByRole('button', { name: 'Comment on new line 1' }));
  await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Rename it');
  await user.click(screen.getByRole('button', { name: 'Add comment' }));
  expect(side()).toHaveTextContent('a.ts · new line 1');
  expect(side()).toHaveTextContent('YouRename it · Draft');
});

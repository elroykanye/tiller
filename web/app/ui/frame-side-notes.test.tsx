// Sweep H3/H7: the sidebar said a task's state three times (the group "BLOCKED 1", the symbol, and "Solo · Blocked" in its
// note), and "0 running" sat in both the sidebar footer and the status bar.
import { expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { sampleWorkspace } from './sample';

const workspace = { ...sampleWorkspace, tasks: [
  { id: 'a', title: 'hi', state: 'blocked' as const, note: 'Solo · Blocked', project: sampleWorkspace.project, lane: null },
  { id: 'b', title: 'Write notes', state: 'running' as const, note: 'Solo · Checking', project: sampleWorkspace.project, lane: null },
] };

it('leaves the group’s own state word out of a task’s note when grouped by status, and keeps it in other groupings', async () => {
  render(<CalmFrame workspace={workspace} />);
  const nav = screen.getByRole('navigation', { name: 'Tasks' });
  const row = within(nav).getByRole('button', { name: /^hi/ });
  expect(row).toHaveTextContent(/Solo$/);
  expect(within(nav).getByRole('button', { name: /^Write notes/ })).toHaveTextContent('Solo · Checking');
  await userEvent.setup().click(within(nav).getByRole('radio', { name: 'Project' }));
  expect(within(nav).getByRole('button', { name: /^hi/ })).toHaveTextContent('Solo · Blocked');
});

it('counts running work once, in the status bar', () => {
  render(<CalmFrame workspace={workspace} />);
  expect(screen.getByRole('note', { name: 'Task totals' })).not.toHaveTextContent('running');
  expect(screen.getByRole('contentinfo')).toHaveTextContent('running');
});

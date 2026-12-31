// The needs-you toast (prototype toast(title, note, id)): a task that starts waiting on you while another is open shows a
// toast at the bottom right with Open and Later; tasks already waiting when the window opened are not toasted.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import { mockSnapshot } from './teams-mock';
import type { CalmWorkspace } from './sample';

const base: CalmWorkspace = { sample: false, project: 'p', spendToday: '', tasks: [
  { id: 'a', title: 'Fix restore', state: 'running', note: 'turn 2', project: 'p', lane: null },
  { id: 'b', title: 'Calendar export', state: 'running', note: 'installing', project: 'p', lane: null },
  { id: 'c', title: 'Old ask', state: 'needs', note: 'waiting since start', project: 'p', lane: null },
] };
const waiting = (w: CalmWorkspace): CalmWorkspace => ({ ...w, tasks: w.tasks.map((t) => (t.id === 'b' ? { ...t, state: 'needs', note: 'Allow npm install ics?' } : t)) });
const toasts = () => screen.queryByRole('region', { name: 'Notifications' });

describe('the needs-you toast', () => {
  it('toasts a task that starts waiting on you, and Open goes to it', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CalmFrame opensOn="task" workspace={base} />);
    expect(toasts()).toBeNull(); // "Old ask" was already waiting: not toasted
    rerender(<CalmFrame opensOn="task" workspace={waiting(base)} />);
    const t = within(toasts()!).getByRole('status');
    expect(t).toHaveTextContent('Calendar export needs you');
    expect(t).toHaveTextContent('Allow npm install ics?');
    await user.click(within(t).getByRole('button', { name: 'Open' }));
    expect(toasts()).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Calendar export');
  });

  it('Later dismisses it and leaves the open task alone', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CalmFrame opensOn="task" workspace={base} />);
    rerender(<CalmFrame opensOn="task" workspace={waiting(base)} />);
    await user.click(within(toasts()!).getByRole('button', { name: 'Later' }));
    expect(toasts()).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Fix restore');
  });

  it('removes a notification when the task no longer needs attention', () => {
    const { rerender } = render(<CalmFrame opensOn="task" workspace={base} />);
    rerender(<CalmFrame opensOn="task" workspace={waiting(base)} />);
    expect(toasts()).toHaveTextContent('Calendar export needs you');
    rerender(<CalmFrame opensOn="task" workspace={base} />);
    expect(toasts()).toBeNull();
  });

  it('keeps notifications out of the way of a dialog and restores them afterwards', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CalmFrame opensOn="task" workspace={base} />);
    rerender(<CalmFrame opensOn="task" workspace={waiting(base)} />);
    expect(toasts()).toHaveTextContent('Calendar export needs you');
    await user.click(screen.getByRole('button', { name: 'Settings (Ctrl ,)' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(toasts()).toBeNull();
    await user.keyboard('{Escape}');
    expect(toasts()).toHaveTextContent('Calendar export needs you');
  });

  it('keeps notifications out of the team composer and restores them after leaving', async () => {
    const user = userEvent.setup();
    const team = { teams: mockSnapshot.teams, templates: mockSnapshot.templates, models: [] };
    const { rerender } = render(<CalmFrame opensOn="task" workspace={base} team={team} />);
    rerender(<CalmFrame opensOn="task" workspace={waiting(base)} team={team} />);
    await user.click(screen.getByRole('button', { name: 'Board: manager and lanes' }));
    expect(toasts()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Files' }));
    expect(toasts()).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Board: manager and lanes' }));
    expect(toasts()).toHaveTextContent('Calendar export needs you');
  });
});

it('does not toast already-waiting tasks when the workspace first loads', () => {
  const empty = { ...base, tasks: [] };
  const loaded = waiting(base);
  const { rerender } = render(<CalmFrame opensOn="task" workspace={empty} notificationsReady={false} />);
  rerender(<CalmFrame opensOn="task" workspace={loaded} notificationsReady />);
  expect(toasts()).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Tasks' })).toHaveTextContent('Calendar export');
  rerender(<CalmFrame opensOn="task" workspace={base} notificationsReady />);
  rerender(<CalmFrame opensOn="task" workspace={loaded} notificationsReady />);
  expect(toasts()).toHaveTextContent('Calendar export needs you');
});

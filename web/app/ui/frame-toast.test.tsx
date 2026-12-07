// The needs-you toast (prototype toast(title, note, id)): a task that starts waiting on you while another is open shows a
// toast at the bottom right with Open and Later; tasks already waiting when the window opened are not toasted.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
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
});

// The branch and the applied-edit counts are shown only as the engine measured them (task.branch, task.changes at
// 7e0e8a5); the frame never makes a branch name up from the task id.
import { describe, expect, it } from 'vitest';
import { render, screen, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame } from './frame';
import type { CalmWorkspace } from './sample';

const ws: CalmWorkspace = { sample: true, project: 'pi-workbench', spendToday: '', tasks: [
  { id: 'icon', title: 'Desktop icon fallback', state: 'review', note: 'ready', project: 'pi-workbench', lane: 'Review', branch: 'feature/icon-fallback', added: 31, removed: 4, files: 2 },
  { id: 'docs', title: 'Install guide for Fedora', state: 'backlog', note: 'TIL-20', project: 'pi-workbench', lane: null, branch: null },
] };

describe('branch and applied edits', () => {
  it('shows the measured branch and its lines changed in the status bar (prototype status)', () => {
    render(<CalmFrame opensOn="task" workspace={ws} />);
    expect(within(screen.getByRole('main')).getByText('feature/icon-fallback')).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveTextContent('feature/icon-fallback');
    expect(screen.getByRole('contentinfo')).toHaveTextContent('35 lines changed');
  });

  it('shows no branch and no counts for a task the engine has not measured', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={ws} />);
    await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Install guide/ }));
    expect(screen.queryByText(/task\/docs/)).not.toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).not.toHaveTextContent('lines changed');
  });
});

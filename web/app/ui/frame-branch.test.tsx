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

// Tour 144 (Manager, 7 Dec): a lane's branch is tiller/lane-<uuid>, and its chip wrapped the task details onto a second row
// (the tabs sat 30 px low). The chip is held to a width, its label ends in an ellipsis, and the full name shows on hover.
describe('a long branch in the task details', () => {
  const lane = 'tiller/lane-d4c97d04-591d-430b-993a-87909e6a56d8';
  const long: CalmWorkspace = { ...ws, tasks: [{ ...ws.tasks[0], branch: lane }] };
  it('keeps the chip to a set width and shows the full name on hover', async () => {
    const user = userEvent.setup();
    render(<CalmFrame opensOn="task" workspace={long} />);
    const details = screen.getByRole('group', { name: 'Task details' });
    // Sweep T3 (14 Dec): the chip still cut the name mid-uuid ("tiller/lane-a3690a74-…"). It shows the lane's short id,
    // the first block of the uuid, whole; the full name is on hover.
    const label = within(details).getByText('tiller/lane-d4c97d04');
    const chip = label.closest('.mantine-Badge-root') as HTMLElement;
    expect(chip.className).toMatch(/chipBranch/);
    await user.hover(chip);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(lane);
  });

  it('keeps the details on one row instead of wrapping (sweep N5)', () => {
    render(<CalmFrame opensOn="task" workspace={long} />);
    expect(screen.getByRole('group', { name: 'Task details' }).getAttribute('style')).toMatch(/--group-wrap:\s*nowrap/);
  });
});

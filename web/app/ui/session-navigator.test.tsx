// The Sessions workspace's tabs: the directory and each opened session.
import { expect, it, vi } from 'vitest';
import { render, screen } from './test-render';
import { SessionNavigator } from './session-navigator';

vi.mock('./session-directory', () => ({ SessionDirectory: () => <p>Every session</p> }));
vi.mock('./native-session-view', () => ({ NativeSessionView: ({ title }: { title: string }) => <p>Session {title}</p> }));

const lane = { id: 's1', project: 'p', title: 'Builder and reviewer · Review', nonce: 1 };

// Sweep K3: the header's Sessions button reopened the last session's log, so the directory was hard to get back to.
it('shows the directory again when the header asks for it, keeping the opened session as a tab', () => {
  const { rerender } = render(<SessionNavigator open={lane} directory={0} />);
  expect(screen.getByRole('tab', { name: 'Builder and reviewer · Review' })).toHaveAttribute('aria-selected', 'true');
  rerender(<SessionNavigator open={lane} directory={1} />);
  expect(screen.getByRole('tab', { name: 'All sessions' })).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Builder and reviewer · Review' })).toHaveAttribute('aria-selected', 'false');
});

// Sweep B13: the tabs read as a bare breadcrumb ("Directory Builder and reviewer · Review"); they are the app's tab strip.
it('draws its tabs as the app tab strip', () => {
  render(<SessionNavigator open={lane} directory={0} />);
  expect(screen.getByRole('tablist', { name: 'Session tabs' })).toHaveClass('c-bpane-tabs');
  for (const tab of screen.getAllByRole('tab')) expect(tab).toHaveClass('c-bpane-tab');
});

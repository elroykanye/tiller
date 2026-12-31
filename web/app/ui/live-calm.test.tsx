// The app at /?project=<id> reads the engine; the frame then has every route, so Send, queue, stop and review are live.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from './test-render';
import { LiveCalm } from './live-calm';
import { mockSnapshot } from './teams-mock';
import type { TeamsClient } from './teams-client';

const client = (over: Partial<TeamsClient> = {}): TeamsClient => ({
  snapshot: vi.fn(async () => mockSnapshot),
  session: vi.fn(async (_p: string, s: string) => ({ version: 1 as const, session: s, revision: 'r', state: 'idle' as const, owner: null, context: null, approvals: [], held: [], entries: [] })),
  command: vi.fn(), input: vi.fn(), stop: vi.fn(), answerEdit: vi.fn(), ...over,
} as TeamsClient);

describe('the live app page', () => {
  it('shows the engine tasks without the sample label, with Send live', async () => {
    render(<LiveCalm project="pi-workbench" client={client()} pollMs={0} />);
    const nav = await screen.findByRole('navigation', { name: 'Tasks' });
    expect(await within(nav).findByRole('button', { name: /Fix session restore/ })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).not.toHaveTextContent('Sample data');
    within(nav).getByRole('button', { name: /Fix session restore/ }).click();
    expect(await screen.findByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('says the engine could not be read, with its error, and shows no sample tasks', async () => {
    render(<LiveCalm project="pi-workbench" client={client({ snapshot: vi.fn(async () => { throw new Error('connection refused'); }) })} pollMs={0} />);
    expect(await screen.findByRole('main')).toHaveTextContent(/can.t be read.*connection refused/);
    expect(screen.queryByRole('button', { name: /Fix session restore/ })).not.toBeInTheDocument();
  });
});

describe('when the engine cannot be read (MGR on df0e254)', () => {
  it('says so in the main pane with the HTTP status, shows the requested project, and retries', async () => {
    const snapshot = vi.fn<TeamsClient['snapshot']>()
      .mockRejectedValueOnce(new Error('The engine returned HTTP 503.'))
      .mockResolvedValue(mockSnapshot);
    render(<LiveCalm project="proj-42" client={client({ snapshot })} pollMs={0} />);
    const main = await screen.findByRole('main');
    expect(await within(main).findByText(/can.t be read/i)).toBeInTheDocument();
    expect(main).toHaveTextContent('HTTP 503');
    expect(screen.getByRole('button', { name: 'Project proj-42' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).not.toHaveTextContent('Today');
    within(main).getByRole('button', { name: 'Retry' }).click();
    expect(await screen.findByRole('button', { name: /Fix session restore/ })).toBeInTheDocument();
    expect(snapshot).toHaveBeenCalledTimes(2);
  });
});

it('opens the live team board from the Board button', async () => {
  const { default: userEvent } = await import('@testing-library/user-event');
  const user = userEvent.setup();
  render(<LiveCalm project="pi-workbench" client={client()} pollMs={0} />);
  await screen.findByRole('button', { name: /Fix session restore/ });
  await user.click(screen.getByRole('button', { name: /^Board/ }));
  expect(within(screen.getByRole('main')).getByRole('region', { name: 'Lane Platform' })).toBeInTheDocument();
});

describe('the Pi version in the live app', () => {
  it('shows the version the engine reports in the sidebar footer', async () => {
    render(<LiveCalm project="pi-workbench" client={client({ piVersion: vi.fn(async () => '0.74.0') })} pollMs={0} />);
    const nav = await screen.findByRole('navigation', { name: 'Tasks' });
    expect(await within(nav).findByText('Pi 0.74.0')).toBeInTheDocument();
  });

  it('shows no version when the read fails', async () => {
    render(<LiveCalm project="pi-workbench" client={client({ piVersion: vi.fn(async () => { throw new Error('down'); }) })} pollMs={0} />);
    const nav = await screen.findByRole('navigation', { name: 'Tasks' });
    await within(nav).findByRole('button', { name: /Fix session restore/ });
    expect(within(nav).getByRole('note', { name: 'Task totals' })).not.toHaveTextContent(/Pi/);
  });
});

it('does not present tasks from the first engine read as new notifications', async () => {
  render(<LiveCalm project="pi-workbench" client={client()} pollMs={0} />);
  const nav = await screen.findByRole('navigation', { name: 'Tasks' });
  expect(await within(nav).findByRole('button', { name: /Fix session restore/ })).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Notifications' })).not.toBeInTheDocument();
});

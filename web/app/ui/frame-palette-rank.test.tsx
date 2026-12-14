// Ctrl K: a command named by what was typed comes before the file matches, so "settings" offers Settings first.
import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import { CalmFrame, type ProjectChoice } from './frame';
import { sampleWorkspace } from './sample';

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }));
afterEach(() => vi.unstubAllGlobals());

const projects: ProjectChoice = { list: [{ id: 'p1', name: 'docs-site' }], current: 'p1', pick: () => {}, added: () => {} };

it('lists the Settings command before files when the query names it (preview 14 Dec)', async () => {
  // Preview 3245ba7: Ctrl K "settings" showed eight file rows and Settings only as the ninth, below the fold.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = url.startsWith('/api/projects/p1/find-files?query=settings') ? { paths: ['crates/pi_settings.rs', 'crates/harness_settings.rs'], limited: false } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  const user = userEvent.setup();
  render(<CalmFrame workspace={sampleWorkspace} projects={projects} />);
  await user.keyboard('{Control>}k{/Control}');
  await user.keyboard('settings');
  const results = () => screen.getByRole('listbox', { name: 'Results' });
  await waitFor(() => expect(within(results()).getByRole('option', { name: /pi_settings\.rs/ })).toBeTruthy());
  expect(within(results()).queryAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Settings', 'Files']);
  expect(within(results()).getAllByRole('option')[0]).toHaveTextContent(/^Settings/);
});

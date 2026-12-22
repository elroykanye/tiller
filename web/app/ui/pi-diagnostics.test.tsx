import { act, fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { PiDiagnostics, resetDiagnosticsExportForTests } from './pi-diagnostics';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => { vi.unstubAllGlobals(); resetDiagnosticsExportForTests(); });
it('allows recovery when a diagnostics refresh stalls', async () => {
  const facts = { tiller_version: '0.2.1', pi_version: '1.4.0', bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: true, claude: true }, last_run_turn: null };
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async () => ++reads === 2 ? new Promise(() => {}) as never : facts as never);
  render(<PiDiagnostics />);
  expect(await screen.findByText('1.4.0')).toBeInTheDocument();
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh diagnostics' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(screen.getByText('The displayed diagnostics may be out of date.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export diagnostics' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh diagnostics' }));
    await act(async () => {});
    expect(screen.queryByText('The displayed diagnostics may be out of date.')).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('keeps the diagnostics read error visible when export also fails', async () => {
  vi.mocked(request).mockReset().mockRejectedValue(new Error('Status unavailable'));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
  render(<PiDiagnostics />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Status unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Export diagnostics' }));
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  expect(screen.getByText('Status unavailable')).toBeInTheDocument();
  expect(screen.getByText('Could not export Pi diagnostics.')).toBeInTheDocument();
});
it('keeps a diagnostics export pending across navigation and reports its result', async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  vi.mocked(request).mockReset().mockResolvedValue({ tiller_version: '0.2.1', pi_version: null, bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: false, claude: false }, last_run_turn: null });
  const first = render(<PiDiagnostics />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Export diagnostics' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Export diagnostics' }));
  expect(screen.getByRole('status')).toHaveTextContent('Exporting diagnostics');
  first.unmount();
  render(<PiDiagnostics />);
  expect(screen.getByRole('status')).toHaveTextContent('Exporting diagnostics');
  expect(screen.getByRole('button', { name: 'Export diagnostics' })).toBeDisabled();
  finish(new Response('{}', { status: 500 }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not export Pi diagnostics');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Export diagnostics' })).toBeEnabled());
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('shows Pi version and subscription readiness from the engine', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ tiller_version: '0.1.0', pi_version: '0.99.0', bundled_runtime: true, parked_pi_workers: 1, subscriptions: { gpt: true, claude: false } });
  render(<PiDiagnostics />);
  expect(await screen.findByText('0.99.0')).toBeInTheDocument();
  expect(screen.getByText('Claude needs sign-in')).toBeInTheDocument();
});

it('allows retrying the initial read and labels stale results after a failed refresh', async () => {
  const facts = { tiller_version: '0.2.1', pi_version: '1.4.0', bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: true, claude: true }, last_run_turn: null };
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Local service unavailable')).mockResolvedValueOnce(facts).mockRejectedValueOnce(new Error('Refresh failed'));
  render(<PiDiagnostics />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Local service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh diagnostics' }));
  expect(await screen.findByText('1.4.0')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh diagnostics' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Refresh diagnostics' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed');
  expect(screen.getByText('The displayed diagnostics may be out of date.')).toBeInTheDocument();
});

it('writes the last run with the month in words, never 12/9/2026, 1:49:51 PM (sweep S12)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ tiller_version: '0.1.0', pi_version: '1.4.0', bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: true, claude: true }, last_run_turn: { observed_at_ms: Date.UTC(2026, 11, 9, 13, 49, 51) } });
  render(<PiDiagnostics />);
  const row = await screen.findByRole('group', { name: 'Last run' });
  expect(row.textContent).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{4}/);
  expect(row).toHaveTextContent('2026');
  expect(screen.getByRole('button', { name: 'Refresh diagnostics' }).parentElement).toHaveClass('c-sactions');
});

it('names the commit the running app was built from, and only the version when the build has none', async () => {
  const facts = { tiller_version: '0.1.0', pi_version: '1.4.0', bundled_runtime: true, parked_pi_workers: 0, subscriptions: { gpt: true, claude: true }, last_run_turn: null };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ ...facts, tiller_commit: 'cc18a51' }).mockResolvedValueOnce({ ...facts, tiller_commit: null });
  const first = render(<PiDiagnostics />);
  expect(await screen.findByRole('group', { name: 'Tiller' })).toHaveTextContent('0.1.0 · commit cc18a51');
  first.unmount();
  render(<PiDiagnostics />);
  expect(await screen.findByRole('group', { name: 'Tiller' })).toHaveTextContent(/0\.1\.0$/);
});

// Phone access (TILLER-SPEC-0.1.0 section 7, row 7): the phone page over your tailnet, turned on, paired and turned off
// from the desktop through POST /api/phone. The engine uses this computer's Tailscale; signing in to Tailscale from Tiller
// itself (embedded Tailscale) is not in the engine yet, so that sign-in is shown disabled with the reason.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from './test-render';
import userEvent from '@testing-library/user-event';
import { PhoneAccess } from './phone-access';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';

const calls: unknown[] = [];
function serve(answer: (action: string) => unknown) {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url !== '/api/phone') return new Response('{}', { status: 404 });
    calls.push(body);
    const out = answer(body.action);
    return out instanceof Error ? new Response(JSON.stringify({ error: out.message }), { status: 409 }) : new Response(JSON.stringify(out), { status: 200 });
  }));
}
afterEach(() => { resetTrackedSettingsSavesForTests(); vi.unstubAllGlobals(); });
const NOW = Date.now();
const on = { enabled: true, url: 'http://100.101.1.2:41234', paired: false, code: 'a1b2c3d4e5f6', expires: NOW + 4 * 60_000 };

describe('phone access', () => {
  it('offers retry if the initial status read stalls', async () => {
    let stalled = true;
    vi.stubGlobal('fetch', vi.fn(async () => stalled ? new Promise<Response>(() => {}) : new Response(JSON.stringify({ enabled: false }))));
    vi.useFakeTimers();
    try {
      render(<PhoneAccess />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
      stalled = false;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await act(async () => {});
      expect(screen.getByRole('button', { name: 'Turn on phone access' })).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('hides a potentially stale pairing code when a status check fails and restores it after retry', async () => {
    let checks = 0;
    serve(() => ++checks === 2 ? new Error('Status unavailable') : on);
    vi.useFakeTimers();
    try {
      await act(async () => { render(<PhoneAccess />); });
      expect(screen.getByLabelText('Pairing code')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(screen.getByRole('alert')).toHaveTextContent('Status unavailable');
      expect(screen.queryByLabelText('Pairing code')).toBeNull();
      expect(screen.queryByRole('link', { name: on.url })).toBeNull();
      expect(screen.getByText('Phone access status is unknown until checked.')).toBeInTheDocument();
      expect(screen.queryByText('The pairing code has expired.')).toBeNull();
      expect(screen.getByRole('button', { name: 'Turn off phone access' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Check phone access again' }));
      await act(async () => {});
      expect(screen.getByLabelText('Pairing code')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: on.url })).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
  it('keeps a pending action visible across navigation and refreshes its result', async () => {
    let finish!: (response: Response) => void;
    let enabled = false;
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      const action = JSON.parse(String(init?.body)).action;
      if (action === 'enable') return new Promise<Response>((resolve) => { finish = (response) => { enabled = true; resolve(response); }; });
      return new Response(JSON.stringify(enabled ? on : { enabled: false }));
    });
    vi.stubGlobal('fetch', fetcher);
    const first = render(<PhoneAccess />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    await waitFor(() => expect(finish).toBeDefined());
    first.unmount(); render(<PhoneAccess />);
    expect(screen.getByRole('status')).toHaveTextContent('Turning on phone access');
    expect(screen.queryByRole('button', { name: 'Turn on phone access' })).toBeNull();
    await act(async () => { finish(new Response(JSON.stringify(on))); });
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument();
    expect(fetcher.mock.calls.filter(([, init]) => JSON.parse(String(init?.body)).action === 'enable')).toHaveLength(1);
  });

  it('shows an action failure after returning to the page', async () => {
    let fail!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => JSON.parse(String(init?.body)).action === 'enable'
      ? new Promise<Response>((resolve) => { fail = resolve; }) : new Response(JSON.stringify({ enabled: false }))));
    const first = render(<PhoneAccess />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    await waitFor(() => expect(fail).toBeDefined());
    first.unmount(); render(<PhoneAccess />);
    await act(async () => { fail(new Response(JSON.stringify({ error: 'Tailscale unavailable' }), { status: 503 })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('The request to turn on phone access returned an error: Tailscale unavailable');
    expect(await screen.findByRole('button', { name: 'Turn on phone access' })).toBeEnabled();
  });

  it('checks the actual state after an interrupted action response', async () => {
    let enabled = false;
    serve((action) => {
      if (action === 'enable') { enabled = true; return new Error('Response interrupted'); }
      return enabled ? on : { enabled: false };
    });
    render(<PhoneAccess />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Response interrupted');
    expect(screen.queryByText('Phone access is off.')).toBeNull();
    expect(calls).toEqual([{ action: 'status' }, { action: 'enable' }, { action: 'status' }]);
  });

  it('blocks another enable when checking after an interrupted response also fails', async () => {
    let statusCalls = 0;
    serve((action) => action === 'enable' ? new Error('Response interrupted')
      : ++statusCalls === 1 ? { enabled: false } : new Error('Status unavailable'));
    render(<PhoneAccess />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    expect(await screen.findByText(/displayed status may be out of date/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on phone access' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Check phone access again' })).toBeEnabled();
  });
  it('reads the engine’s state first and offers to turn phone access on', async () => {
    serve(() => ({ enabled: false }));
    render(<PhoneAccess />);
    expect(await screen.findByText('Phone access is off.')).toBeInTheDocument();
    expect(calls[0]).toEqual({ action: 'status' });
    expect(screen.getByRole('button', { name: 'Turn on phone access' })).toBeEnabled();
  });

  it('turns it on and shows the tailnet address and the pairing code with its expiry', async () => {
    serve((a) => (a === 'status' ? { enabled: false } : on));
    const user = userEvent.setup();
    render(<PhoneAccess />);
    await user.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    expect(calls[1]).toEqual({ action: 'enable' });
    expect(await screen.findByRole('link', { name: 'http://100.101.1.2:41234' })).toBeInTheDocument();
    expect(screen.getByLabelText('Pairing code')).toHaveTextContent('a1b2c3d4e5f6');
    expect(screen.getByText(/expires in 4 min/)).toBeInTheDocument();
  });

  it('says a phone is paired, and can make a new code or turn access off', async () => {
    serve((a) => (a === 'status' ? { ...on, paired: true, code: null } : a === 'pair' ? on : { enabled: false }));
    const user = userEvent.setup();
    render(<PhoneAccess />);
    expect(await screen.findByText('A phone is paired.')).toBeInTheDocument();
    expect(screen.getByText(/current phone stays connected until a new phone uses the code/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pair a different phone' }));
    expect(calls[1]).toEqual({ action: 'pair' });
    expect(await screen.findByLabelText('Pairing code')).toHaveTextContent('a1b2c3d4e5f6');
    await user.click(screen.getByRole('button', { name: 'Turn off phone access' }));
    expect(calls[2]).toEqual({ action: 'disable' });
    await waitFor(() => expect(screen.getByText('Phone access is off.')).toBeInTheDocument());
  });

  it('can retry when the initial status request fails', async () => {
    let count = 0;
    serve(() => ++count === 1 ? new Error('Service unavailable') : { enabled: false });
    const user = userEvent.setup();
    render(<PhoneAccess />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Phone access is off.')).toBeInTheDocument();
  });

  it('shows connecting and sign-in states without an invalid link or expired-code message', async () => {
    serve(() => ({ enabled: true, url: null, paired: false, code: null, expires: 0, state: 'sign_in', loginUrl: 'https://login.tailscale.com/test' }));
    render(<PhoneAccess />);
    expect(await screen.findByRole('link', { name: 'Continue signing in to Tailscale' })).toHaveAttribute('href', 'https://login.tailscale.com/test');
    expect(screen.queryByText(/pairing code has expired/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'New pairing code' })).toBeDisabled();
  });

  it('updates the page when the phone completes pairing', async () => {
    let count = 0;
    serve(() => ++count === 1 ? on : { ...on, paired: true, code: null });
    render(<PhoneAccess />);
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument();
    expect(await screen.findByText('A phone is paired.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByLabelText('Pairing code')).toBeNull();
  });

  it('removes the pairing code as soon as it expires, even between refreshes', async () => {
    vi.useFakeTimers();
    const expires = Date.now() + 2_000;
    serve(() => ({ ...on, expires }));
    try {
      await act(async () => { render(<PhoneAccess />); });
      expect(screen.getByLabelText('Pairing code')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_999); });
      expect(screen.getByLabelText('Pairing code')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(screen.queryByLabelText('Pairing code')).toBeNull();
      expect(screen.getByText('The pairing code has expired.')).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('does not overlap slow status checks or let a late check undo turning access off', async () => {
    let finishPoll!: (response: Response) => void;
    let statusCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const action = JSON.parse(String(init?.body)).action;
      if (action === 'disable') return new Response(JSON.stringify({ enabled: false }));
      if (++statusCalls === 1) return new Response(JSON.stringify(on));
      return new Promise<Response>((resolve) => { finishPoll = resolve; });
    }));
    vi.useFakeTimers();
    try {
      await act(async () => { render(<PhoneAccess />); });
      expect(screen.getByLabelText('Pairing code')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
      expect(statusCalls).toBe(2);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off phone access' })); });
      expect(screen.getByText('Phone access is off.')).toBeInTheDocument();
      await act(async () => { finishPoll(new Response(JSON.stringify({ ...on, paired: true }))); });
      expect(screen.getByText('Phone access is off.')).toBeInTheDocument();
      expect(screen.queryByText('A phone is paired.')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('keeps a failed action visible after a successful automatic status check', async () => {
    serve((action) => action === 'disable' ? new Error('Could not stop transport') : on);
    vi.useFakeTimers();
    try {
      await act(async () => { render(<PhoneAccess />); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off phone access' })); });
      expect(screen.getByRole('alert')).toHaveTextContent('The request to turn off phone access returned an error: Could not stop transport');
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByRole('alert')).toHaveTextContent('Could not stop transport');
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss action error' }));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('warns when the displayed status is stale and lets the user check again or turn access off', async () => {
    let checks = 0;
    serve((action) => action === 'status' && ++checks === 2 ? new Error('Status unavailable') : on);
    vi.useFakeTimers();
    try {
      await act(async () => { render(<PhoneAccess />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByRole('alert')).toHaveTextContent('displayed status may be out of date');
      expect(screen.getByRole('button', { name: 'New pairing code' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Turn off phone access' })).toBeEnabled();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check phone access again' })); });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('button', { name: 'New pairing code' })).toBeEnabled();
    } finally { vi.useRealTimers(); }
  });

  it('shows the engine’s reason when Tailscale is not there, never a made-up address', async () => {
    serve((a) => (a === 'status' ? { enabled: false } : new Error('Connect this computer and your phone to Tailscale to enable private phone access.')));
    const user = userEvent.setup();
    render(<PhoneAccess />);
    await user.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connect this computer and your phone to Tailscale');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('explains how Tailscale is connected without an inactive sign-in button', async () => {
    serve(() => ({ enabled: false }));
    render(<PhoneAccess />);
    expect(await screen.findByText(/Tiller uses its bundled Tailscale when available/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in to Tailscale' })).toBeNull();
  });
});

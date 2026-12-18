// Phone access (TILLER-SPEC-0.1.0 section 7, row 7): the phone page over your tailnet, turned on, paired and turned off
// from the desktop through POST /api/phone. The engine uses this computer's Tailscale; signing in to Tailscale from Tiller
// itself (embedded Tailscale) is not in the engine yet, so that sign-in is shown disabled with the reason.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from './test-render';
import userEvent from '@testing-library/user-event';
import { PhoneAccess } from './phone-access';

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
afterEach(() => vi.unstubAllGlobals());
const NOW = Date.now();
const on = { enabled: true, url: 'http://100.101.1.2:41234', paired: false, code: 'a1b2c3d4e5f6', expires: NOW + 4 * 60_000 };

describe('phone access', () => {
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
    await user.click(screen.getByRole('button', { name: 'Pair another phone' }));
    expect(calls[1]).toEqual({ action: 'pair' });
    expect(await screen.findByLabelText('Pairing code')).toHaveTextContent('a1b2c3d4e5f6');
    await user.click(screen.getByRole('button', { name: 'Turn off phone access' }));
    expect(calls[2]).toEqual({ action: 'disable' });
    await waitFor(() => expect(screen.getByText('Phone access is off.')).toBeInTheDocument());
  });

  it('shows the engine’s reason when Tailscale is not there, never a made-up address', async () => {
    serve((a) => (a === 'status' ? { enabled: false } : new Error('Connect this computer and your phone to Tailscale to enable private phone access.')));
    const user = userEvent.setup();
    render(<PhoneAccess />);
    await user.click(await screen.findByRole('button', { name: 'Turn on phone access' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connect this computer and your phone to Tailscale');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('shows signing in to Tailscale from Tiller disabled with the reason', async () => {
    serve(() => ({ enabled: false }));
    render(<PhoneAccess />);
    const signIn = await screen.findByRole('button', { name: 'Sign in to Tailscale' });
    expect(signIn).toBeDisabled();
    expect(signIn).toHaveAccessibleDescription(/uses this computer's Tailscale for now/);
    expect(signIn).toHaveAccessibleDescription(/comes in a later version/);
    expect(signIn).not.toHaveAccessibleDescription(/not there yet/);
  });
});

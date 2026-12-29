'use client';
// The engine serves the phone page on this computer's tailnet address only. A phone joins with a one-time pairing code.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';
import { Actions, Sub } from './settings-parts';
import { useTrackedSettingsSave } from './tracked-settings-save';
import { boundedSettingsRead } from './settings-read';

type Remote = { enabled: false } | { enabled: true; url: string | null; paired: boolean; code: string | null; expires: number; state?: string; loginUrl?: string | null; error?: string | null };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PhoneAccess() {
  const [state, setState] = useState<Remote | null>(null);
  const [statusProblem, setStatusProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const sequence = useRef(0);
  const check = useCallback(async () => {
    const current = ++sequence.current;
    setChecking(true);
    try { const value = await boundedSettingsRead<Remote>('phone', { action: 'status' }); if (current === sequence.current) { setNow(Date.now()); setState(value); setStatusProblem(null); } }
    catch (e) { if (current === sequence.current) setStatusProblem(message(e)); }
    finally { if (current === sequence.current) setChecking(false); }
  }, []);
  const tracked = useTrackedSettingsSave('phone-access', () => { void check(); });
  const busy = checking || tracked.operation.pending;
  const act = async (action: 'enable' | 'pair' | 'disable') => {
    if (busy) return;
    const current = ++sequence.current;
    await tracked.run(async () => {
      try {
        const value = await request<Remote>('phone', { action });
        if (current === sequence.current) { setNow(Date.now()); setState(value); setStatusProblem(null); }
      } catch (e) {
        // The service might have applied the change before the response was lost.
        // Refresh before unlocking the controls, and retain the action error.
        await check();
        throw new Error(`The request to ${action === 'enable' ? 'turn on phone access' : action === 'disable' ? 'turn off phone access' : 'make a new pairing code'} returned an error: ${message(e)}. Check the current status.`);
      }
    }, { subject: action, keys: [] });
  };
  useEffect(() => { if (!tracked.operation.pending) void check(); }, [check]);
  useEffect(() => {
    if (!state?.enabled || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const current = sequence.current;
      try {
        const value = await boundedSettingsRead<Remote>('phone', { action: 'status' });
        if (active && current === sequence.current) { setNow(Date.now()); setState(value); setStatusProblem(null); }
      } catch (e) {
        if (active && current === sequence.current) setStatusProblem(message(e));
      } finally {
        if (active) timer = setTimeout(poll, 3000);
      }
    };
    timer = setTimeout(poll, 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [state?.enabled, busy]);
  const code = !statusProblem && state?.enabled && state.code && state.expires > now ? state.code : null;
  useEffect(() => {
    if (!code) return;
    const expiry = state?.enabled ? state.expires : 0;
    const interval = setInterval(() => setNow(Date.now()), 15_000);
    const timeout = setTimeout(() => setNow(Date.now()), Math.max(0, expiry - Date.now()));
    return () => { clearInterval(interval); clearTimeout(timeout); };
  }, [code, state]);

  return (
    <div className="c-connectors">
      {/* The page title and its one-line intro come from Settings (sweep c5363ff S3). */}
      <section aria-label="Phone access">
        {tracked.operation.pending && <p role="status" className="c-meta">{tracked.operation.subject === 'enable' ? 'Turning on phone access…' : tracked.operation.subject === 'disable' ? 'Turning off phone access…' : 'Making a new pairing code…'}</p>}
        {checking && state && <p role="status" className="c-meta">Checking phone access…</p>}
        {!state && !statusProblem && !tracked.operation.pending && <p className="c-meta">Reading phone access…</p>}
        {state && !state.enabled && (<>
          <p>Phone access is off.</p>
          <Actions><Button variant="filled" type="button" disabled={busy || !!statusProblem} onClick={() => void act('enable')}>Turn on phone access</Button></Actions>
        </>)}
        {state?.enabled && (<>
          {statusProblem ? <p>Phone access status is unknown until checked.</p> : state.url ? <p>Open <a href={state.url} target="_blank" rel="noreferrer">{state.url}</a> on your phone.</p> : <p>{state.error ?? 'Connecting to Tailscale…'}</p>}
          {!statusProblem && state.loginUrl && <p><a href={state.loginUrl} target="_blank" rel="noreferrer">Continue signing in to Tailscale</a></p>}
          {!statusProblem && state.paired && <p>A phone is paired.</p>}
          {!statusProblem && state.paired && <p className="c-meta">Only one phone can be paired at a time. Your current phone stays connected until a new phone uses the code.</p>}
          {code ? (
            <p>Enter this code on the phone: <code aria-label="Pairing code" className="c-phone-code">{code}</code>{' '}
              <span className="c-meta">(expires in {Math.max(1, Math.ceil((state.expires - now) / 60_000))} min)</span></p>
          ) : !statusProblem && state.url && !state.paired && <p className="c-meta">The pairing code has expired.</p>}
          <Actions>
            <Button variant="default" type="button" disabled={busy || !!statusProblem || !state.url} onClick={() => void act('pair')}>{state.paired ? 'Pair a different phone' : 'New pairing code'}</Button>
            <Button variant="default" type="button" disabled={busy} onClick={() => void act('disable')}>Turn off phone access</Button>
          </Actions>
        </>)}
        {tracked.operation.error && <><p className="c-meta" role="alert">{tracked.operation.error}</p><Button variant="default" type="button" onClick={() => tracked.clear()}>Dismiss action error</Button></>}
        {statusProblem && <><p className="c-meta" role="alert">Could not check phone access: {statusProblem}{state ? ' The displayed status may be out of date.' : ''}</p><Button variant="default" type="button" disabled={busy} onClick={() => void check()}>{state ? 'Check phone access again' : 'Retry'}</Button></>}
      </section>
      <section aria-labelledby="c-ts-h">
        <Sub id="c-ts-h">Tailscale</Sub>
        <p className="c-meta">Turn on phone access to connect. Tiller uses its bundled Tailscale when available, or this computer&apos;s existing Tailscale connection. If a sign-in link appears here, follow it; otherwise sign in to Tailscale on this computer.</p>
      </section>
    </div>
  );
}

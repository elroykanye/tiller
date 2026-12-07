'use client';
// Phone access (TILLER-SPEC-0.1.0 section 7, row 7). The engine serves the phone page on this computer's tailnet address
// only (POST /api/phone: status, enable, pair, disable), and a phone joins with a one-time pairing code shown here. The
// spec's sign-in from Tiller itself needs embedded Tailscale in the engine, which is not there yet, so that button is
// shown disabled with the reason; everything else is what the engine reports.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';

type Remote = { enabled: false } | { enabled: true; url: string; paired: boolean; code: string | null; expires: number };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function PhoneAccess() {
  const [state, setState] = useState<Remote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const act = useCallback(async (action: 'status' | 'enable' | 'pair' | 'disable') => {
    setBusy(true);
    try { setState(await request<Remote>('phone', { action })); setProblem(null); }
    catch (e) { setProblem(message(e)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void act('status'); }, [act]);
  const code = state?.enabled && state.code && state.expires > now ? state.code : null;
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, [code]);

  return (
    <div className="c-connectors">
      <section aria-labelledby="c-phone-h">
        <h3 id="c-phone-h" className="c-home-h">Phone access</h3>
        <p className="c-meta">Read and reply in your chats and answer decisions from your phone, over your private tailnet only.</p>
        {!state && !problem && <p className="c-meta">Reading phone access…</p>}
        {state && !state.enabled && (<>
          <p>Phone access is off.</p>
          <Button variant="filled" type="button" disabled={busy} onClick={() => void act('enable')}>Turn on phone access</Button>
        </>)}
        {state?.enabled && (<>
          <p>Open <a href={state.url} target="_blank" rel="noreferrer">{state.url}</a> on your phone.</p>
          {state.paired && <p>A phone is paired.</p>}
          {code ? (
            <p>Enter this code on the phone: <code aria-label="Pairing code" className="c-phone-code">{code}</code>{' '}
              <span className="c-meta">(expires in {Math.max(1, Math.ceil((state.expires - now) / 60_000))} min)</span></p>
          ) : !state.paired && <p className="c-meta">The pairing code has expired.</p>}
          <div className="c-crow">
            <Button variant="default" type="button" disabled={busy} onClick={() => void act('pair')}>{state.paired ? 'Pair another phone' : 'New pairing code'}</Button>
            <Button variant="default" type="button" disabled={busy} onClick={() => void act('disable')}>Turn off phone access</Button>
          </div>
        </>)}
        {problem && <p className="c-meta" role="alert">{problem}</p>}
      </section>
      <section aria-labelledby="c-ts-h">
        <h3 id="c-ts-h" className="c-home-h">Tailscale</h3>
        <p id="c-ts-why" className="c-meta">Tiller uses this computer&apos;s Tailscale for now. Signing in from Tiller itself needs Tailscale built into the engine, which is not there yet.</p>
        <Button variant="default" type="button" disabled aria-describedby="c-ts-why">Sign in to Tailscale</Button>
      </section>
    </div>
  );
}

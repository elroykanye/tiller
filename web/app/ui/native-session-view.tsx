'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { ArrowLeft } from 'lucide-react';
import type { NativeSessionInspection } from '../../lib/teams-api';
import { MessageMarkdown } from './message-markdown';
import { plainError, sessionRoot, sessionRows, shortPath, toolWords } from './native-session-rows';

type Props = { project: string; session: string; title: string; onBack: () => void; active?: boolean; planningStopped?: boolean;
  /** What the session's lane or manager is doing on the board ("Stopped"), shown instead of Pi's "idle" when no turn runs. */ ownerState?: string };
type Attempt = { text: string; action: 'send' | 'steer' | 'follow_up'; id: string };
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const reason = (problem: unknown) => problem instanceof Error ? problem.message : String(problem);

/** A Pi-owned session; all input and decisions go through its native owner. */
export function NativeSessionView({ project, session, title, onBack, active = true, planningStopped = false, ownerState }: Props) {
  const [data, setData] = useState<NativeSessionInspection | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [confirmBack, setConfirmBack] = useState(false);
  const [draftKeyReady, setDraftKeyReady] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const [recoveryChoice, setRecoveryChoice] = useState<{ key: string; nonce: string } | null>(null);
  const [confirmUnknown, setConfirmUnknown] = useState<{ chatId: string; dispatchId: string } | null>(null);
  const attempt = useRef<Attempt | null>(null);
  // Your message, shown the moment you send it until the session's own entry carries it (Elroy, 8 Dec: "takes a few
  // business days to reflect on the UI"); `seen` counts your rows with these words at send time, so a repeat waits.
  const [pending, setPending] = useState<{ text: string; seen: number } | null>(null);
  // The newest row stays in view unless you scrolled up; a sentinel at the end of the log says whether it is on screen.
  const end = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const endpoint = `v1/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(session)}`;
  const storageKey = `tiller.native-draft.v1:${encodeURIComponent(project)}:${encodeURIComponent(session)}`;
  const persist = (value: string, pending: Attempt | null) => {
    try {
      if (value) localStorage.setItem(storageKey, JSON.stringify({ text: value, attempt: pending }));
      else localStorage.removeItem(storageKey);
      setDraftError(null);
    } catch { setDraftError('Could not save this draft locally. Keep this window open; a previously sent message may reappear after restart.'); }
  };
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      const saved: unknown = raw ? JSON.parse(raw) : null;
      if (saved !== null) {
        if (typeof saved !== 'object' || Array.isArray(saved) || typeof (saved as { text?: unknown }).text !== 'string') throw new Error('Invalid draft');
        const data = saved as { text: string; attempt?: Attempt | null };
        const pending = data.attempt;
        if (pending && (typeof pending.id !== 'string' || !/^[0-9a-f]{32}$/.test(pending.id) || typeof pending.text !== 'string' || !['send', 'steer', 'follow_up'].includes(pending.action))) throw new Error('Invalid draft request');
        setText(data.text); attempt.current = pending?.text === data.text.trim() ? pending : null;
      } else { setText(''); attempt.current = null; }
      setDraftKeyReady(storageKey); setDraftError(null);
    } catch { setDraftKeyReady(null); setDraftError('Could not read this session draft. Its saved contents have not been overwritten.'); }
  }, [storageKey]);
  useEffect(() => { if (draftKeyReady === storageKey) persist(text, attempt.current); }, [text, draftKeyReady, storageKey]);
  useEffect(() => {
    setConfirmUnknown(current => current && (current.chatId !== data?.unknownRecovery?.chatId || current.dispatchId !== data?.unknownRecovery?.dispatchId) ? null : current);
  }, [data?.unknownRecovery?.chatId, data?.unknownRecovery?.dispatchId]);

  useEffect(() => {
    if (!active) return;
    let alive = true; let polling = false;
    setRefreshing(true);
    const read = async () => {
      if (polling) return;
      polling = true;
      try { const snapshot = await request<NativeSessionInspection>(endpoint); if (snapshot.session !== session) throw new Error('The engine returned a different session.'); if (alive) { setData(snapshot); setReadError(null); setRefreshing(false); } }
      catch (problem) { if (alive) { setReadError(reason(problem)); setRefreshing(false); } }
      finally { polling = false; }
    };
    void read(); const timer = setInterval(() => void read(), 2000);
    return () => { alive = false; clearInterval(timer); };
  }, [endpoint, round, active, session]);
  const rows = sessionRows(data?.entries ?? []);
  const root = sessionRoot(rows.flatMap((r) => r.kind === 'tool' && !r.failed && r.text ? [r.text] : []));
  const mineWith = (value: string) => rows.filter((r) => r.kind === 'you' && r.text === value).length;
  useEffect(() => { if (pending && mineWith(pending.text) > pending.seen) setPending(null); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = end.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver((seen) => { pinned.current = seen.some((e) => e.isIntersecting); });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const working = data?.state === 'working' || data?.state === 'starting';
  const rowsKey = `${rows.length}:${rows.at(-1)?.id ?? ''}:${rows.at(-1)?.kind === 'reply' ? rows.at(-1)!.text.length : 0}`;
  useEffect(() => { if (pinned.current) end.current?.scrollIntoView?.({ block: 'end' }); }, [rowsKey, pending, working]);
  const send = async (queue: boolean) => {
    const value = text.trim(); if (!data || !value || busy || readError || refreshing) return;
    const running = data.state === 'working' || data.state === 'starting';
    const action = running ? (queue ? 'follow_up' : 'steer') : 'send';
    if (queue && !running) return;
    if (!attempt.current || attempt.current.text !== value) attempt.current = { text: value, action, id: id() };
    const sent = attempt.current;
    if (draftKeyReady === storageKey) persist(text, sent);
    setBusy(true); setError(null); setNotice(null);
    setPending({ text: value, seen: mineWith(value) }); pinned.current = true;
    try {
      const result = await request<{ accepted?: boolean; status?: string }>(`${endpoint}/input`, { action: sent.action, request_id: sent.id, text: value });
      if (!result.accepted) throw new Error('The session did not accept the message.');
      attempt.current = null; setText(''); setNotice(result.status ? `Message ${result.status}.` : 'Message accepted.'); setRound((value) => value + 1);
    } catch (problem) { setPending(null); setError(reason(problem)); }
    finally { setBusy(false); }
  };
  const stop = async () => {
    if (!data?.owner?.epoch || busy || readError || refreshing) return;
    setBusy(true); setError(null);
    try { const result = await request<{ requested?: boolean }>(`${endpoint}/stop`, { epoch: data.owner.epoch, ...(data.stopTurnId ? { turn_id: data.stopTurnId } : {}) }); if (!result.requested) throw new Error('The stop request was not recorded.'); setNotice('Stop requested.'); setRound((value) => value + 1); }
    catch (problem) { setError(reason(problem)); }
    finally { setBusy(false); }
  };
  const decideRecovery = async () => {
    if (!recoveryChoice || busy || readError || refreshing) return;
    setBusy(true); setError(null);
    try {
      const result = await request<{ recorded?: boolean }>(`${endpoint}/mail/${encodeURIComponent(recoveryChoice.key)}/recovery`,
        { action: 'continue_without_redelivery', nonce: recoveryChoice.nonce });
      if (!result.recorded) throw new Error('The recovery choice was not recorded.');
      setRecoveryChoice(null); setNotice('The choice is saved. Check session history for any later delivery result.'); setRound((value) => value + 1);
    } catch (problem) { setError(reason(problem)); }
    finally { setBusy(false); }
  };
  const continueWithoutReplay = async () => {
    const recovery = confirmUnknown;
    if (!recovery || busy || readError || refreshing) return;
    setBusy(true); setError(null);
    try {
      await request(`chats/${encodeURIComponent(recovery.chatId)}/reply`, { action: 'continue_without_replay', expected_dispatch_id: recovery.dispatchId });
      setConfirmUnknown(null); setNotice('You can continue. The previous request was not replayed.'); setRound((value) => value + 1);
    } catch (problem) { setError(reason(problem)); }
    finally { setBusy(false); }
  };
  const answer = async (approval: NonNullable<NativeSessionInspection['approvals']>[number], approved: boolean) => {
    if (busy || readError || refreshing) return;
    setBusy(true); setError(null);
    try { const result = await request<{ recorded?: boolean }>(`${endpoint}/edits/${encodeURIComponent(approval.id)}`, { epoch: approval.epoch, approved }); if (!result.recorded) throw new Error('The edit decision was not recorded.'); setDecisions((current) => ({ ...current, [approval.id]: approved })); setNotice(approved ? 'Approval recorded. Waiting for Pi.' : 'Rejection recorded. Waiting for Pi.'); setRound((value) => value + 1); }
    catch (problem) { setError(reason(problem)); }
    finally { setBusy(false); }
  };
  const running = data?.state === 'working' || data?.state === 'starting';
  return <section aria-label="Pi session" className="c-controls">
    <div className="c-crow"><Button variant="subtle" size="compact-sm" w="auto" style={{ alignSelf: 'flex-start' }} leftSection={<ArrowLeft size={14} aria-hidden="true" />} disabled={busy} onClick={() => text.trim() ? setConfirmBack(true) : onBack()}>Back to sessions</Button><h1 className="c-session-title">{title}</h1></div>
    {confirmBack && <div role="dialog" aria-modal="true" aria-label="Discard session draft"><p>Discard the unsent message?</p>
      <Button variant="default" type="button" autoFocus onClick={() => setConfirmBack(false)}>Keep editing</Button>
      <Button variant="default" type="button" onClick={() => { setText(''); setConfirmBack(false); attempt.current = null; onBack(); }}>Discard draft</Button></div>}
    {data && <p className="c-meta">{planningStopped && !running ? 'Stopped before proposing a plan' : running ? 'Working' : ownerState ?? (data.state.charAt(0).toUpperCase() + data.state.slice(1))} · {data.context?.model ?? data.owner?.model ?? 'Model not reported'}{data.owner?.surface ? ` · Owner: ${data.owner.surface}` : ''}</p>}
    {data?.unknownRecovery && <div role="status"><p>The previous request ended locally, but its result is unknown. It may have changed the project.</p><Button variant="default" disabled={busy || !!readError || refreshing} onClick={() => setConfirmUnknown(data.unknownRecovery ?? null)}>Continue without replay</Button></div>}
    {confirmUnknown && <div role="dialog" aria-modal="true" aria-label="Continue without replay"><p>The previous request will not be sent again. Check the project for changes before continuing. Other messages already queued may still run.</p><Button variant="default" onClick={() => setConfirmUnknown(null)}>Cancel</Button><Button onClick={() => void continueWithoutReplay()} disabled={busy}>Continue</Button></div>}
    {readError && <p className="c-meta" role="alert">Could not update the session: {readError}{data ? ' Showing the last read.' : ''}</p>}
    {!data && !readError && <p className="c-meta">Reading Pi session…</p>}
    <div className="c-col" role="log" aria-label="Session">{rows.map((row) => {
      const md = (text: string) => <MessageMarkdown text={text} project={project === 'no-project' ? undefined : project} />;
      if (row.kind === 'assigned') return <article className="c-you c-session-task" key={row.id} aria-label={`Task given: ${row.task}`}><b>Task given</b><p><strong>{row.task}</strong></p>{row.text && <p className="c-meta">{row.text}</p>}</article>;
      if (row.kind === 'you' || row.kind === 'delivered') return <article className="c-you" key={row.id} aria-label={row.kind === 'you' ? 'Your message' : 'Message delivered'}><b>{row.kind === 'you' ? 'You' : 'Delivered'}</b>{md(row.text)}</article>;
      if (row.kind === 'reply') return <article className="c-say" key={row.id} aria-label="Reply"><b>{row.model ?? 'Reply'}</b>{md(row.text)}</article>;
      if (row.kind !== 'tool') return null;
      // A tool in words, a path short (inside the session's folder, relative to it), an error as its reason (sweep B13).
      return <article className="c-tool c-meta" key={row.id} aria-label={`Tool ${row.tool}`} data-failed={row.failed || undefined}><span>{toolWords(row.tool, row.failed)}</span>
        {row.text && <> · {row.failed ? <span>{plainError(row.text)}</span> : <code>{shortPath(row.text, root)}</code>}</>}</article>;
    })}
    {pending && <article className="c-you" aria-label="Your message" data-pending="true"><b>You</b><p>{pending.text}</p><p className="c-meta"><span className="c-typing" aria-hidden="true"><i /><i /><i /></span> Sending…</p></article>}
    {working && !pending && <p className="c-working-line" role="status" aria-label="Pi working"><span className="c-typing" aria-hidden="true"><i /><i /><i /></span><span>{data?.context?.model ?? data?.owner?.model ?? 'Pi'} is working</span></p>}
    <div ref={end} aria-hidden="true" /></div>
    {data?.held?.map((held) => <article key={held.key}><b>Message from another session</b><MessageMarkdown text={held.text} project={project === 'no-project' ? undefined : project} /></article>)}
    {data?.approvals?.map((approval) => <article key={approval.id} aria-label={approval.tool === 'script_run' ? `Script approval ${String(approval.input.name ?? '')}` : approval.tool === 'write' || approval.tool === 'edit' ? `Edit approval ${approval.path}` : approval.tool === 'bash' ? 'Command approval' : 'Action approval'}><h2>{approval.tool === 'script_run' ? `Run script ${String(approval.input.name ?? '')}?` : approval.tool === 'write' || approval.tool === 'edit' ? `Review edit: ${approval.path}` : approval.tool === 'bash' ? 'Run this command?' : 'Review this action'}</h2><p className="c-meta">Review this exact request. Allowing it continues the waiting work. The request expires 10 minutes after it was made.</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{approval.patch}</pre>
      {approval.id in decisions ? <p className="c-meta">{decisions[approval.id] ? 'Allowed' : 'Rejected'} · Waiting for Pi to consume the decision.</p> : <>
      <Button variant="default" type="button" disabled={busy || !!readError || refreshing} onClick={() => void answer(approval, false)}>{approval.tool === 'write' || approval.tool === 'edit' ? 'Reject edit' : 'Deny'}</Button>
      <Button variant="default" type="button" disabled={busy || !!readError || refreshing} onClick={() => void answer(approval, true)}>{approval.tool === 'write' || approval.tool === 'edit' ? 'Allow edit' : 'Allow once'}</Button></>}
    </article>)}
    {data?.live_inputs?.map((input) => <p className="c-meta" key={input.id}>{input.action === 'follow_up' ? 'Follow-up' : 'Steering'} · {input.status}: {input.text}</p>)}
    {!!data?.mailRecovery?.laterEvidence && <p className="c-meta" role="status">New evidence exists for a delivery you chose not to resend. Check the session history and sender’s results.</p>}
    {!!data?.mailRecovery?.unknownAdmissions && <section aria-label="Unconfirmed deliveries">
      <p className="c-meta">A delivery has an unknown outcome. Check the session history and the sender’s results; work may already have happened.</p>
      {data.mailRecovery.unknownDeliveries?.map((delivery) => <div key={delivery.key}>
        <p className="c-meta">Delivery: {delivery.key} · Source: {delivery.source ?? 'unavailable'}</p>
        {delivery.canDecide && delivery.nonce ? <Button variant="default" type="button" disabled={busy || !!readError || refreshing}
          onClick={() => setRecoveryChoice({ key: delivery.key, nonce: delivery.nonce! })}>Review recovery choice</Button>
          : <p className="c-meta">This delivery needs further recovery before Tiller can offer that choice.</p>}
      </div>)}
    </section>}
    {recoveryChoice && <div role="dialog" aria-modal="true" aria-label="Confirm delivery recovery">
      <p>The outcome of this delivery is still unknown. Tiller will keep that record and will not send this message again. Existing work may still have effects. Tiller checks the latest history and may ask you to try again if the session is still working.</p>
      <Button variant="default" type="button" disabled={busy} onClick={() => setRecoveryChoice(null)}>Go back</Button>
      <Button variant="default" type="button" disabled={busy || !!readError || refreshing} onClick={() => void decideRecovery()}>Confirm: do not send again</Button>
    </div>}
    {draftError && <p className="c-meta" role="status">{draftError}</p>}
    {notice && <p className="c-meta" role="status">{notice}</p>}{error && <p className="c-meta" role="alert">{error}</p>}
    <label>Message <textarea className="c-field" value={text} disabled={!data || busy} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
      if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(event.altKey); }
    }} /></label>
    <div className="c-crow"><Button variant="default" type="button" disabled={!data || busy || !!readError || refreshing || !text.trim()} onClick={() => void send(false)}>{running ? 'Steer' : 'Send'}</Button>
      <Button variant="default" type="button" disabled={!running || busy || !!readError || refreshing || !text.trim()} onClick={() => void send(true)}>Queue follow-up</Button>
      <Button variant="default" type="button" disabled={!running || !data?.owner?.epoch || busy || !!readError || refreshing} onClick={() => void stop()}>Stop</Button></div>
  </section>;
}

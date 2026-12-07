// The team channel (prototype.html: the .chan strip under the board; drawChan and chanSend). Letters are the engine's
// team.channel; a message is a `message` command. Replies come from the manager and lanes through the engine, never
// from this component.
import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Letter, NativeSessionInspection, Team } from '../../lib/teams-api';
import { request } from '../../lib/runner';
import { threadsFor, type Thread } from './channel-thread';
import { channelRows } from './channel-fold';
import { Icon } from './team-icons';
import { letterAuthor, letterTarget, parseMention, type Dispatch } from './team-model';
import { Button } from '@mantine/core';

const CHAN_KEY = 'tiller.channelHeight';
const CHAN_MIN = 120;
const CHAN_MAX = 900;
const CHAN_STEP = 24;
const CHAN_DEFAULT = 320;

/** HH:MM of an ISO time in the team's configured time zone; invariant digits. */
export function teamClock(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  }
}

export interface TeamChannelProps {
  team: Team;
  dispatch: Dispatch;
  /** Set by a lane's "Message" action: puts the text in the field and focuses it. Change the nonce to repeat. */
  prefill?: { text: string; nonce: number } | null;
  /** Opens where a failed agent's model is chosen: a lane's settings, or Team settings for the manager. */
  onChangeModel?: (laneId: string | null) => void;
}

type Target = { key: string; laneId: string | null; name: string; session: string; projectId: string };
/** Who a message you sent went to: the manager for the team, or the @-named lane; null once that agent has no session. */
function targetOf(team: Team, to: string): Target | null {
  // A session lives in its own project (a lane's worktree project), not always the team's: read it there (tour frame 116).
  if (to === 'team' || to === team.manager?.id) return team.manager ? { key: 'manager', laneId: null, name: 'Manager', session: team.manager.id, projectId: team.manager.projectId ?? team.projectId } : null;
  const lane = team.lanes.find((l) => l.id === to);
  return lane?.session ? { key: lane.id, laneId: lane.id, name: lane.name, session: lane.session.id, projectId: lane.session.projectId ?? team.projectId } : null;
}

/** Reads, from Pi, the sessions your messages went to, so each answer shows under the message it answers. While one
 *  of them runs it is read every 1.5 s, otherwise every 8 s. A read that fails leaves the channel as the engine sent it. */
function useThreads(team: Team): Map<string, Thread & { target: Target }> {
  const targets = new Map<string, Target>();
  for (const l of team.channel) if (l.from === 'human') { const t = targetOf(team, l.to); if (t) targets.set(t.session, t); }
  const key = [...targets.keys()].sort().join(',');
  const busy = [team.manager, ...team.lanes.map((l) => l.session)].some((s) => s && targets.has(s.id) && (s.status === 'working' || s.status === 'starting'));
  const [read, setRead] = useState<Record<string, NativeSessionInspection>>({});
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const load = () => { for (const session of key.split(',')) {
      const project = targets.get(session)?.projectId ?? team.projectId;
      void request<NativeSessionInspection>(`v1/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(session)}`)
        .then((r) => { if (alive && r && r.session === session) setRead((m) => ({ ...m, [session]: r })); }, () => {});
    } };
    load();
    const timer = setInterval(load, busy ? 1500 : 8000);
    return () => { alive = false; clearInterval(timer); };
  }, [key, busy, team.projectId, team.channel.length]);
  const out = new Map<string, Thread & { target: Target }>();
  for (const [session, target] of targets) {
    const inspected = read[session];
    if (!inspected) continue;
    const mine = team.channel.filter((l) => l.from === 'human' && targetOf(team, l.to)?.session === session);
    const posted = new Set(team.channel.filter((l) => l.from !== 'human').map((l) => l.text.trim()));
    for (const [id, thread] of threadsFor(mine, inspected, posted)) out.set(id, { ...thread, target });
  }
  return out;
}

export function TeamChannel({ team, dispatch, prefill, onChangeModel }: TeamChannelProps) {
  const [min, setMin] = useState(false);
  // The channel is the main conversation (spec: a real chat): a viewport-sized default, resizable from its top edge,
  // and the height you choose is kept for the next board.
  const chanRef = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number | null>(() => {
    const kept = Number(typeof localStorage === 'undefined' ? NaN : localStorage.getItem(CHAN_KEY));
    return Number.isFinite(kept) && kept >= CHAN_MIN ? kept : null;
  });
  const currentHeight = () => height ?? (Math.round(chanRef.current?.getBoundingClientRect().height ?? 0) || CHAN_DEFAULT);
  const resize = (h: number) => {
    const next = Math.max(CHAN_MIN, Math.min(CHAN_MAX, Math.round(h)));
    setHeight(next);
    try { localStorage.setItem(CHAN_KEY, String(next)); } catch { /* storage off: the height lasts this view */ }
  };
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set());
  const rows = channelRows(team);
  const plan = team.plan && !team.plan.approved ? team.plan : null;
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const threads = useThreads(team);
  const lastMine = [...team.channel].reverse().find((l) => l.from === 'human');
  const replyCount = [...threads.values()].reduce((n, t) => n + t.replies.length + (t.working ? 1 : 0), 0);

  useEffect(() => {
    if (!prefill) return;
    setMin(false);
    setDraft(prefill.text);
    setError(null);
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (prefill && !min) input.current?.focus(); }, [prefill?.nonce, min]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the newest letter in view unless the reader scrolled up (prototype drawChan).
  useEffect(() => {
    const b = box.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [team.channel.length, replyCount, !!plan]);

  const send = () => {
    if (!draft.trim()) return;
    const parsed = parseMention(team, draft);
    if ('error' in parsed) { setError(parsed.error); return; }
    if (!parsed.text) { setError('Write a message after the name.'); return; }
    // The draft stays until the engine took the message; a rejection keeps it and says why (audit #9).
    setError(null);
    void Promise.resolve(dispatch({ kind: 'message', to: parsed.to, text: parsed.text }))
      .then(() => setDraft(''), (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  const letterRow = (m: Letter, folded: boolean) => {
              const who = letterAuthor(team, m.from);
              const to = letterTarget(team, m.to);
              const thread = threads.get(m.id);
              const target = m.from === 'human' ? targetOf(team, m.to) : null;
              const fresh = m.id === lastMine?.id;
              return (
                <Fragment key={m.id}>
                  <li className="c-msg" data-folded={folded || undefined}>
                    <time dateTime={m.at}>{teamClock(m.at, team.limits.timezone)}</time>
                    <span className="c-msg-w" data-who={m.from === 'human' ? 'you' : undefined}>
                      {who}{to && <> <small>→ {to}</small></>}
                    </span>
                    {/* A Pi reply still arriving (snapshot streaming: true): its text so far, with the working dots. */}
                    <span data-streaming={m.streaming || undefined} aria-live={m.streaming ? 'polite' : undefined}>{m.text || (m.streaming ? 'working on it' : '')}
                      {m.streaming && <> <span className="c-typing" aria-hidden="true"><i /><i /><i /></span></>}</span>
                  </li>
                  {thread?.replies.map((r) => (
                    <li key={r.entry} className="c-msg" data-reply="true" data-failed={r.failed ? 'true' : undefined}>
                      <time />
                      <span className="c-msg-w">{thread.target.name}</span>
                      {r.failed
                        ? <span className="c-msg-fail" role="alert">Couldn't run: {r.text}
                          {onChangeModel && <button type="button" className="c-ghl" onClick={() => onChangeModel(thread.target.laneId)}>Change model</button>}</span>
                        : <span className="c-msg-reply">{r.text}</span>}
                    </li>
                  ))}
                  {thread?.working && <li className="c-msg c-msg-state" aria-live="polite"><time /><span className="c-msg-w">{thread.target.name}</span>
                    <span><span className="c-typing" aria-hidden="true"><i /><i /><i /></span> working on it</span></li>}
                  {fresh && target && !thread?.working && !thread?.replies.length && (
                    <li className="c-msg c-msg-state" aria-live="polite"><time /><span /><span>{thread?.delivered ? `Delivered to ${target.name} · waiting for a reply` : `Sent · waiting for ${target.name} to pick it up`}</span></li>
                  )}
                </Fragment>
              );
  };

  return (
    <section className="c-chan" data-min={min} aria-label="Team channel" ref={chanRef}
      style={height !== null && !min ? ({ '--chan-h': `${height}px` } as CSSProperties) : undefined}>
      {!min && (
        <div className="c-chan-edge" role="separator" aria-orientation="horizontal" aria-label="Resize the team channel" tabIndex={0}
          aria-valuemin={CHAN_MIN} aria-valuemax={CHAN_MAX} aria-valuenow={height ?? undefined}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowUp' ? CHAN_STEP : e.key === 'ArrowDown' ? -CHAN_STEP : 0;
            if (!step) return;
            e.preventDefault(); resize(currentHeight() + step);
          }}
          onPointerDown={(e) => {
            const y0 = e.clientY; const h0 = currentHeight();
            const move = (ev: PointerEvent) => resize(h0 + (y0 - ev.clientY));
            const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
            window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
          }} />
      )}
      <div className="c-chan-h">
        Team channel <em>the manager, every lane, and you</em>
        <button type="button" className="c-ib" onClick={() => setMin(!min)} aria-label={min ? 'Show the channel' : 'Hide the channel'}>
          <Icon name={min ? 'send' : 'down'} />
        </button>
      </div>
      {!min && (
        <>
          <ol className="c-msgs" ref={box} style={{ listStyle: 'none', margin: 0 }}
            onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 8; }}>
            {rows.map((row) => {
              if (row.kind === 'fold') {
                const open = unfolded.has(row.id);
                const lanes = [...new Set(row.letters.flatMap((l) => [l.from, l.to]).filter((id) => id !== 'team' && id !== 'service' && letterAuthor(team, id) !== 'Manager').map((id) => letterAuthor(team, id)))];
                const n = row.letters.length;
                return (
                  <Fragment key={row.id}>
                    <li className="c-msg c-msg-fold">
                      <time dateTime={row.letters[0].at}>{teamClock(row.letters[0].at, team.limits.timezone)}</time>
                      <span className="c-msg-w">Team</span>
                      <button type="button" className="c-fold" aria-expanded={open}
                        onClick={() => setUnfolded((s) => { const next = new Set(s); if (open) next.delete(row.id); else next.add(row.id); return next; })}>
                        {n} {n === 1 ? 'message' : 'messages'} between the manager and {lanes.length ? lanes.join(', ') : 'the lanes'}
                        <Icon name="down" size={12} />
                      </button>
                    </li>
                    {open && row.letters.map((m) => letterRow(m, true))}
                  </Fragment>
                );
              }
              return letterRow(row.letter, false);
            })}
            {plan && (
              <li className="c-msg c-msg-card">
                <time />
                <span className="c-msg-w">Manager</span>
                <article className="c-plan" aria-label="Approve the plan?">
                  <b>Approve the plan?</b>
                  {plan.text && <p>{plan.text}</p>}
                  {!!plan.proposedTasks?.length && <ol className="c-plan-tasks">{plan.proposedTasks.map((t) => <li key={t.id}><b>{t.laneId ? team.lanes.find((l) => l.id === t.laneId)?.name ?? 'a removed lane' : 'Backlog'}</b>: {t.title}</li>)}</ol>}
                  <div className="c-plan-acts">
                    <Button variant="filled" type="button" onClick={() => dispatch({ kind: 'approve_plan', planRevision: plan.revision })}>Approve plan</Button>
                    <Button variant="default" type="button" onClick={() => { setDraft('Change the plan: '); setError(null); input.current?.focus(); }}>Change it</Button>
                  </div>
                </article>
              </li>
            )}
            {!team.channel.length && <li className="c-lnote">No messages yet.</li>}
          </ol>
          <div>
            <div className="c-chan-c">
              <input ref={input} className="c-field" aria-label="Message the team" autoComplete="off" value={draft}
                placeholder={team.lanes[0] ? `Message the manager, or start with @${team.lanes[0].name} to message a lane directly` : 'Message the manager'}
                onChange={(e) => { setDraft(e.target.value); setError(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} />
              <Button variant="filled" type="button" onClick={send}><Icon name="send" /> Send</Button>
            </div>
            {error && <div className="c-chan-err" role="alert">{error}</div>}
          </div>
        </>
      )}
    </section>
  );
}

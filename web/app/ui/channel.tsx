// The team channel (prototype.html: the .chan strip under the board; drawChan and chanSend). Letters are the engine's
// team.channel; a message is a `message` command. Replies come from the manager and lanes through the engine, never
// from this component.
import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Letter, NativeSessionInspection, Team } from '../../lib/teams-api';
import { request } from '../../lib/runner';
import { threadsFor, type Thread } from './channel-thread';
import { channelRows, isTeamTraffic } from './channel-fold';
import { Icon } from './team-icons';
import { isToolPlaceholder, ReplyText } from './channel-text';
import { MessageMarkdown } from './message-markdown';
import { letterAuthor, letterTarget, parseMention, type Dispatch } from './team-model';
import { Button } from '@mantine/core';
import { LaneProposalCard } from './lane-proposal';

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
  /** Opens the Manager's own conversation (the board's onOpenChat for the manager session). */
  onOpenManager?: () => void;
}

type Target = { key: string; laneId: string | null; name: string; session: string; projectId: string; /** The engine's session status. */ status: Team['lanes'][number]['state'] | string;
  /** The model id and the engine's start failure, if the session really failed to start. */ model?: string; lastError?: string | null };
/** Who a message you sent went to: the manager for the team, or the @-named lane; null once that agent has no session. */
function targetOf(team: Team, to: string): Target | null {
  // A session lives in its own project (a lane's worktree project), not always the team's: read it there (tour frame 116).
  if (to === 'team' || to === team.manager?.id) return team.manager ? { key: 'manager', laneId: null, name: 'Manager', session: team.manager.id, projectId: team.manager.projectId ?? team.projectId, status: team.manager.status, model: team.manager.model?.id, lastError: team.manager.lastError } : null;
  const lane = team.lanes.find((l) => l.id === to);
  return lane?.session ? { key: lane.id, laneId: lane.id, name: lane.name, session: lane.session.id, projectId: lane.session.projectId ?? team.projectId, status: lane.session.status, model: lane.session.model?.id, lastError: lane.session.lastError } : null;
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
    const posted = new Set(team.channel.filter((l) => l.from === session && l.entryId && !isTeamTraffic(team, l)).map((l) => l.entryId!));
    for (const [id, thread] of threadsFor(mine, inspected, posted)) out.set(id, { ...thread, target });
  }
  return out;
}

/** The engine's failure when the Manager took the plan request and ended without a plan (crates/server/src/teams.rs:1456-1459).
 *  It is written again for each plan key, so it is read as one state for the team, never shown as a row per repeat. */
const PLAN_STOPPED = /^Manager received \S+ and exited without proposing a plan\b/;
const isPlanStop = (l: Letter) => l.from === 'service' && PLAN_STOPPED.test(l.text);
/** A session the engine reports as not running and not woken by a message (Session status). */
const STOPPED = new Set(['stopped', 'interrupted']);

export function TeamChannel({ team, dispatch, prefill, onChangeModel, onOpenManager }: TeamChannelProps) {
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
  // A message you sent, shown at once until the engine's own letter carries it (Elroy, 8 Dec: "takes a few business days
  // to reflect on the UI"). `seen` counts your letters with these words when it was sent, so a repeat waits for a new one.
  const [pending, setPending] = useState<{ text: string; at: string; seen: number } | null>(null);
  const sameWords = (text: string) => team.channel.filter((l) => l.from === 'human' && l.text === text).length;
  const plan = team.plan && !team.plan.approved ? team.plan : null;
  const planKey = plan ? `${team.id}:${plan.revision}` : null;
  const sentApproval = useRef<string | null>(null);
  const [approval, setApproval] = useState<{ key: string; error?: string } | null>(null);
  const planApproval = approval?.key === planKey ? approval : null;
  const approving = !!planApproval && !planApproval.error;
  // The engine's own parked flag (runtime.rs PlanningFailed, 699bb00), set once per failed plan and cleared by retry_plan;
  // its failure letter is shown by this banner instead of as a row.
  const planStopped = team.state === 'planning' && !team.plan && team.planningStopped === true;
  const sending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const threads = useThreads(team);
  // Direct answers are shown under the human message, not duplicated in folded team traffic.
  const directReplies = new Set([...threads.values()].flatMap((thread) => thread.replies.map((reply) => `${thread.target.session}:${reply.entry}`)));
  const rows = channelRows({ ...team, channel: team.channel.filter((l) => !isPlanStop(l) && !(isTeamTraffic(team, l) && l.entryId && directReplies.has(`${l.from}:${l.entryId}`))) });
  const lastMine = [...team.channel].reverse().find((l) => l.from === 'human');
  const replyCount = [...threads.values()].reduce((n, t) => n + t.replies.length + (t.working ? 1 : 0), 0);

  useEffect(() => {
    if (!prefill) return;
    setMin(false);
    setDraft(prefill.text);
    setError(null);
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (prefill && !min) input.current?.focus(); }, [prefill?.nonce, min]); // eslint-disable-line react-hooks/exhaustive-deps
  // The box grows with its lines (the CSS caps it): WebKitGTK has no field-sizing.
  useEffect(() => { const box = input.current; if (!box) return; box.style.height = 'auto'; box.style.height = `${box.scrollHeight}px`; }, [draft]);

  // The engine's letter has arrived: the echo gives way to it.
  useEffect(() => { if (pending && sameWords(pending.text) > pending.seen) setPending(null); }, [team.channel, pending]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the newest row in view unless the reader scrolled up (prototype drawChan): on every new row, whether a letter, a
  // reply, a status line or a card, not only when the letter count changes.
  useEffect(() => {
    const b = box.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [team.channel.length, replyCount, !!plan, pending]);
  useEffect(() => {
    const b = box.current;
    if (!b || typeof MutationObserver === 'undefined') return;
    const toEnd = () => { if (stick.current) b.scrollTop = b.scrollHeight; };
    const follow = new MutationObserver(toEnd);
    follow.observe(b, { childList: true, subtree: true, characterData: true });
    // A resize reflows the letters, so the list grows while its position stays: at 900 px it showed older entries (10 Dec).
    // WebKitGTK has no scroll anchoring to make up for it, so the channel follows its own size too.
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(toEnd);
    sized?.observe(b);
    return () => { follow.disconnect(); sized?.disconnect(); };
  }, [min]);

  const send = () => {
    // One message per intent: Enter again while the engine still has it does not send it a second time.
    if (!draft.trim() || sending.current) return;
    const parsed = parseMention(team, draft);
    if ('error' in parsed) { setError(parsed.error); return; }
    if (!parsed.text) { setError('Write a message after the name.'); return; }
    // The draft stays until the engine took the message; a rejection keeps it and says why (audit #9).
    setError(null);
    sending.current = true;
    // Shown at once and scrolled to, wherever you were reading: you just wrote it.
    setPending({ text: parsed.text, at: new Date().toISOString(), seen: sameWords(parsed.text) });
    stick.current = true;
    void Promise.resolve(dispatch({ kind: 'message', to: parsed.to, text: parsed.text }))
      .then(() => setDraft(''), (err: unknown) => { setPending(null); setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { sending.current = false; });
  };

  const approvePlan = async () => {
    if (!plan || !planKey || sentApproval.current === planKey) return;
    sentApproval.current = planKey;
    setApproval({ key: planKey });
    try {
      await dispatch({ kind: 'approve_plan', planRevision: plan.revision });
    } catch (reason) {
      if (sentApproval.current !== planKey) return;
      sentApproval.current = null;
      const message = reason instanceof Error ? reason.message : String(reason);
      setApproval({ key: planKey, error: message || 'Approval could not be recorded.' });
    }
  };

  const letterRow = (m: Letter, folded: boolean) => {
              if (m.from !== 'human' && isToolPlaceholder(m.text)) return null;
              // The Manager's lane mapping card (team_propose_lanes) stands in place of a text row.
              if (m.kind === 'lane_proposal') return (
                <li key={m.id} className="c-msg c-msg-card">
                  <time dateTime={m.at}>{teamClock(m.at, team.limits.timezone)}</time>
                  <span className="c-msg-w">{letterAuthor(team, m.from)}</span>
                  <LaneProposalCard teamId={team.id} letter={m} />
                </li>
              );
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
                    <div className="c-msg-body" data-streaming={m.streaming || undefined} aria-live={m.streaming ? 'polite' : undefined}>
                      {m.text ? <ReplyText text={m.text} project={team.projectId} streaming={!!m.streaming} /> : (m.streaming ? 'working on it' : '')}
                      {m.streaming && <span className="c-typing" aria-hidden="true"><i /><i /><i /></span>}
                    </div>
                  </li>
                  {thread?.replies.map((r, n) => {
                    // Sweep B15: a failed run the agent has since got past (a later reply in this thread, or a later letter
                    // from it in the channel) is history, said quietly, not a red alert hours later.
                    const since = Date.parse(r.at ?? m.at);
                    const stale = r.failed && !r.tool && (thread.replies.slice(n + 1).some((x) => !x.failed)
                      || team.channel.some((l) => l.id !== m.id && Date.parse(l.at) > since && letterAuthor(team, l.from) === thread.target.name));
                    return (
                    <li key={r.entry} className="c-msg" data-reply="true" data-failed={r.failed ? 'true' : undefined} data-stale={stale ? 'true' : undefined}>
                      {r.at ? <time dateTime={r.at}>{teamClock(r.at, team.limits.timezone)}</time> : <time />}
                      <span className="c-msg-w">{thread.target.name}</span>
                      {/* A refused team tool is Tiller saying no, not a run that failed: another model would get the same answer. */}
                      {stale
                        ? <span className="c-msg-note">Earlier run failed: {r.text}</span>
                        : r.failed && r.tool
                        ? <span className="c-msg-fail" role="alert">Tiller refused {r.tool}: {r.text}</span>
                        : r.failed
                        ? <span className="c-msg-fail" role="alert">Couldn't run: {r.text}
                          {onChangeModel && <button type="button" className="c-ghl" onClick={() => onChangeModel(thread.target.laneId)}>Change model</button>}</span>
                        : <div className="c-msg-body"><ReplyText text={r.text} project={team.projectId} /></div>}
                    </li>
                    );
                  })}
                  {thread?.working && <li className="c-msg c-msg-state" aria-live="polite"><time /><span className="c-msg-w">{thread.target.name}</span>
                    <span><span className="c-typing" aria-hidden="true"><i /><i /><i /></span> working on it</span></li>}
                  {/* A team the engine stopped runs no session, with or without one for the target (native walk, 7 Dec:
                      team stopped, manager null). There is no engine command to restart it, so the line is text only. */}
                  {fresh && m.from === 'human' && team.state === 'stopped' && !thread?.working && !thread?.replies.length && (
                    <li className="c-msg c-msg-state" aria-live="polite"><time /><span /><span>The team is stopped, so nothing will pick this up.</span></li>)}
                  {fresh && target && team.state !== 'stopped' && !thread?.working && !thread?.replies.length && (STOPPED.has(target.status) && target.lastError ? (
                    // Only a real start failure gets a line, with the model, the engine's reason and one fix (MGR, 8 Dec). A session
                    // that is merely not running is woken by the message itself, so it reads as waiting below.
                    <li className="c-msg c-msg-state" role="alert"><time /><span /><span>The {target.name} ({target.model ?? 'its model'}) could not start: {target.lastError}
                      {target.key === 'manager' && team.state === 'planning' && <> <button type="button" className="c-ghl" onClick={() => void Promise.resolve(dispatch({ kind: 'retry_plan' })).catch(() => {})}>Retry</button></>}
                      {target.laneId && onChangeModel && <> <button type="button" className="c-ghl" onClick={() => onChangeModel(target.laneId)}>Change model</button></>}</span></li>
                  ) : (
                    <li className="c-msg c-msg-state" aria-live="polite"><time /><span /><span>{thread?.delivered ? `Delivered to ${target.name} · waiting for a reply` : `Sent · waiting for ${target.name} to pick it up`}</span></li>
                  ))}
                </Fragment>
              );
  };

  return (
    <section className="c-chan" data-min={min} data-stuck={(!min && planStopped) || undefined} aria-label="Team channel" ref={chanRef}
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
      {!min && planStopped && (
        <div className="c-chan-stuck" role="alert" aria-label="Planning stopped">
          <p>The Manager stopped before proposing a plan.</p>
          <Button variant="filled" size="compact-sm" type="button" onClick={() => void Promise.resolve(dispatch({ kind: 'retry_plan' })).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))}>Request a new plan</Button>
          {onOpenManager && <Button variant="default" size="compact-sm" type="button" onClick={onOpenManager}>Open Manager conversation</Button>}
        </div>
      )}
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
            {pending && (<>
              <li className="c-msg" data-pending="true">
                <time dateTime={pending.at}>{teamClock(pending.at, team.limits.timezone)}</time>
                <span className="c-msg-w" data-who="you">You</span>
                <div className="c-msg-body"><ReplyText text={pending.text} project={team.projectId} /></div>
              </li>
              <li className="c-msg c-msg-state" aria-live="polite"><time /><span /><span><span className="c-typing" aria-hidden="true"><i /><i /><i /></span> Sending…</span></li>
            </>)}
            {plan && (
              <li className="c-msg c-msg-card">
                <time />
                <span className="c-msg-w">Manager</span>
                <article className="c-plan" aria-label="Approve the plan?">
                  <b>Approve the plan?</b>
                  {plan.text && <div className="c-msg-body"><MessageMarkdown text={plan.text} project={team.projectId} /></div>}
                  {!!plan.proposedTasks?.length && <ol className="c-plan-tasks">{plan.proposedTasks.map((t) => <li key={t.id}><b>{t.laneId ? team.lanes.find((l) => l.id === t.laneId)?.name ?? 'a removed lane' : 'Backlog'}</b>: {t.title}</li>)}</ol>}
                  <div className="c-plan-acts">
                    <Button variant="filled" type="button" disabled={approving} onClick={() => void approvePlan()}>
                      {approving ? 'Approving plan…' : 'Approve plan'}
                    </Button>
                    <Button variant="default" type="button" disabled={approving} onClick={() => { setDraft('Change the plan: '); setError(null); input.current?.focus(); }}>Change it</Button>
                  </div>
                  {planApproval?.error && <p className="c-chan-err" role="alert">{planApproval.error}</p>}
                </article>
              </li>
            )}
            {!team.channel.length && <li className="c-lnote">No messages yet.</li>}
          </ol>
          <div>
            <div className="c-chan-c">
              {/* Enter sends; Shift+Enter starts a new line (Elroy, 18 Dec: a one-line field sent on Shift+Enter too). */}
              <textarea ref={input} className="c-field" aria-label="Message the team" autoComplete="off" value={draft} rows={1}
                placeholder={team.lanes[0] ? `Message the manager, or start with @${team.lanes[0].name} to message a lane directly` : 'Message the manager'}
                onChange={(e) => { setDraft(e.target.value); setError(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); } }} />
              <Button variant="filled" type="button" onClick={send}><Icon name="send" /> Send</Button>
            </div>
            {error && <div className="c-chan-err" role="alert">{error}</div>}
          </div>
        </>
      )}
    </section>
  );
}

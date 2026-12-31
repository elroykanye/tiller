'use client';
// PA (TILLER-SPEC-0.1.0 section 3, row 4): your main chat over all teams. It steers the managers it is allowed to,
// keeps oversight of every team and recommends new teams, which are created only on your approval.
// - The chat is the engine's PA chat (GET /api/pa, created on first use, personal_assistant.rs:35-112), read from the
//   engine's state and messaged through POST /api/chats/{id}/messages like any chat.
// - Which managers PA may message is granted team by team (GET /api/v1/personal-assistant `configuration.teams`,
//   {projectId, teamId, canMessage}, personal_assistant.rs:4-17): shown as the engine reports it.
// - Recommendations come from GET /api/pa/inbox (attention.ts) and are answered here, in the popup and in Needs you.
// - The oversight is what each team's own snapshot reports, read across every project (GET v1/projects/{id}/teams).
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button, Title } from '@mantine/core';
import { ArrowUp } from 'lucide-react';
import type { Model, Team } from '../../lib/teams-api';
import type { Attention } from './attention';
import { DecisionCard } from './decision-card';
import { budgetText, teamManagerState } from './team-model';
import { MODELS_CHANGED, ModelPicker, modelsOf, modelsProblemOf, namesOf, providerOfFamily, startArgs, type RunPick } from './run-model';
import { Stalled, useWaiting, Working, type LiveReply } from './chat';
import type { ChatEntry } from './conversation';
import { FoldedSteps, readSteps } from './steps';
import { MessageMarkdown } from './message-markdown';
import { newRequestId, type PaGrant, type PiModels, type TeamsClient } from './teams-client';

export type PaRow = { projectId: string; projectName: string; team: Team };
export type PaOverview = {
  status: 'loading' | 'live';
  rows: PaRow[];
  /** Projects whose teams could not be read, with the engine's error: named, never dropped silently. */
  failed: { projectId: string; projectName: string; error: string }[];
  reload: () => void;
};

const REFRESH_MS = 10_000;
const CHAT_REFRESH_MS = 2_000;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The PA chat as the screen shows it; undefined when the engine has no PA route. */
export type PaChat = {
  status: 'loading' | 'live' | 'failed';
  /** The engine's reason when PA could not be opened. */
  error: string | null;
  messages: { speaker: string; text: string; steps?: unknown }[];
  /** PA is working on a reply (the chat's busy flag). */
  busy: boolean;
  /** The engine's grants, or null while unread. */
  grants: PaGrant[] | null;
  send: (text: string) => Promise<unknown>;
  /** The model PA's chat is on, as the engine reports it; null until read. */
  pick?: RunPick | null;
  /** Pi's models, their names, and why there are none. */
  models?: Model[];
  names?: Record<string, string>;
  modelsProblem?: string | null;
  /** The engine's live report while PA replies (GET /api/chats/{id}/live), and the model it replies on, by Pi's name. */
  live?: LiveReply | null;
  modelName?: string | null;
  /** Stops PA's reply, and stops then retries it (POST /api/chats/{id}/reply); absent without the route. */
  stop?: () => Promise<unknown>;
  retry?: () => Promise<unknown>;
  /** Moves PA to a model through the chat's own route; Pi's default resolves to the id Pi is set to for that provider. */
  setModel?: (pick: RunPick) => Promise<unknown>;
};

/** Opens the engine's PA chat while PA is shown and reads it every two seconds; undefined without a PA route. */
export function usePaChat(client: TeamsClient | undefined, active: boolean): PaChat | undefined {
  const [chatId, setChatId] = useState<string | null>(null);
  const [state, setState] = useState<Omit<PaChat, 'send' | 'pick' | 'models' | 'names' | 'modelsProblem' | 'setModel'>>({ status: 'loading', error: null, messages: [], busy: false, grants: null });
  const [pick, setPick] = useState<RunPick | null>(null);
  const [catalog, setCatalog] = useState<PiModels | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [modelsProblem, setModelsProblem] = useState<string | null>(null);
  const model = useRef<string | null>(null);
  const supported = !!client?.pa && !!client.chats && !!client.sendChat;
  useEffect(() => {
    if (!active || !supported || !client) return;
    let alive = true;
    client.pa!().then((r) => { if (alive) setChatId(r.chatId); }, (e: unknown) => { if (alive) setState((s) => ({ ...s, status: 'failed', error: message(e) })); });
    if (!client.models) setModelsProblem('This engine does not list Pi\'s models.');
    if (client.paGrants) void client.paGrants().then((grants) => { if (alive) setState((s) => ({ ...s, grants })); }, () => {});
    return () => { alive = false; };
  }, [active, supported, client]);
  useEffect(() => {
    if (!active || !supported || !client?.models) return;
    let newest = 0;
    const list = () => {
      const mine = ++newest;
      void client.models!().then((m) => {
        if (mine !== newest) return;
        setCatalog(m); setModelsProblem(m.claude_problem ?? null);
        void namesOf(m, client).then((next) => { if (mine === newest) setNames(next); });
      }, (e: unknown) => { if (mine === newest) setModelsProblem(message(e)); });
    };
    list();
    window.addEventListener(MODELS_CHANGED, list);
    return () => { newest = -1; window.removeEventListener(MODELS_CHANGED, list); };
  }, [active, supported, client]);
  const read = useCallback(async () => {
    if (!client?.chats || !chatId) return;
    const chat = (await client.chats()).chats.find((c) => c.id === chatId);
    if (!chat) { setState((s) => ({ ...s, status: 'failed', error: 'The engine does not list the PA chat.' })); return; }
    model.current = chat.model;
    // A chat started on Pi's default carries the provider itself ("openai-codex"), not its family (create_chat).
    const provider = providerOfFamily(chat.model);
    setPick(provider ? { provider, id: chat.model_id ?? null } : null);
    setState((s) => ({ ...s, status: 'live', error: null, busy: chat.busy, messages: chat.messages.map((m) => ({ speaker: m.speaker, text: m.text, steps: m.steps })) }));
  }, [client, chatId]);
  const [live, setLive] = useState<LiveReply | null>(null);
  useEffect(() => {
    if (!active || !chatId || !state.busy || !client?.liveReply) { setLive(null); return; }
    let alive = true;
    const poll = () => void client.liveReply!(chatId).then((r) => { if (alive) setLive(r); }, () => {});
    poll();
    // Every 250 ms while PA's turn runs, so its steps move as they happen (Manager, 8 Dec).
    const timer = setInterval(poll, 250);
    return () => { alive = false; clearInterval(timer); };
  }, [active, chatId, state.busy, client]);
  useEffect(() => {
    if (!active || !chatId) return;
    void read().catch((e: unknown) => setState((s) => ({ ...s, status: 'failed', error: message(e) })));
    const timer = setInterval(() => void read().catch(() => {}), CHAT_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, chatId, read]);
  if (!supported) return undefined;
  const send = async (text: string) => {
    if (!chatId || !model.current) throw new Error('PA is not open yet. Try again in a moment.');
    const sent = await client!.sendChat!(chatId, { text, chat_model: model.current, run_model: model.current, auto: false, manual: false, request_id: newRequestId() });
    await read().catch(() => {});
    return sent;
  };
  const models: Model[] = catalog ? modelsOf(catalog) : [];
  const problem = modelsProblem ?? (catalog && modelsProblemOf(catalog));
  const setModel = client!.setChatModel ? async (next: RunPick) => {
    if (!chatId) throw new Error('PA is not open yet. Try again in a moment.');
    const [family] = startArgs(next);
    // The route needs a concrete id, so Pi's default on a provider is sent as the id Pi reports it is set to.
    const id = next.id ?? (family === 'GPT' ? catalog?.default_gpt : family === 'Claude' ? catalog?.default_claude : null);
    if (!id) throw new Error('Pi names no default model for this provider.');
    const done = await client!.setChatModel!(chatId, family, id);
    model.current = done.model;
    setPick(next);
    return done;
  } : undefined;
  const modelName = pick ? (pick.id ? names[`${pick.provider}/${pick.id}`] ?? pick.id : `Pi default (${pick.provider})`) : model.current;
  const reply = client!.replyAction && chatId ? client!.replyAction.bind(client) : null;
  const stop = reply ? () => reply(chatId!, { action: 'stop' }) : undefined;
  const retry = reply ? async () => {
    const family = model.current;
    if (!family) throw new Error('PA has not been read yet. Try again in a moment.');
    await reply(chatId!, { action: 'stop' }).catch(() => {});
    await reply(chatId!, { action: 'retry', model: family });
    await read().catch(() => {});
  } : undefined;
  return { ...state, send, pick, models, names, modelsProblem: problem, setModel, live, modelName, stop, retry };
}

/** Reads every project's team snapshot while PA is open, and again every ten seconds. */
export function usePaOverview(client: TeamsClient, projects: { id: string; name: string }[], active: boolean): PaOverview {
  const [state, setState] = useState<Omit<PaOverview, 'reload'>>({ status: 'loading', rows: [], failed: [] });
  const key = projects.map((p) => `${p.id}\u0000${p.name}`).join('\u0001');
  const read = useCallback(async () => {
    const list = key ? key.split('\u0001').map((s) => { const [id, name] = s.split('\u0000'); return { id, name }; }) : [];
    const reads = await Promise.allSettled(list.map((p) => client.snapshot(p.id)));
    const rows: PaRow[] = [];
    const failed: PaOverview['failed'] = [];
    reads.forEach((r, i) => {
      const p = list[i];
      if (r.status === 'fulfilled') for (const team of r.value.teams) rows.push({ projectId: p.id, projectName: p.name, team });
      else failed.push({ projectId: p.id, projectName: p.name, error: r.reason instanceof Error ? r.reason.message : String(r.reason) });
    });
    return { status: 'live' as const, rows, failed };
  }, [client, key]);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const go = () => { void read().then((s) => { if (alive) setState(s); }); };
    go();
    const timer = setInterval(go, REFRESH_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [active, read, nonce]);
  return { ...state, reload: () => setNonce((n) => n + 1) };
}

const MANAGER_WORD: Record<ReturnType<typeof teamManagerState>, string> = {
  running: 'Manager working', idle: 'Manager idle', starting: 'Manager starting', unknown: 'Manager status unavailable', waiting: 'Manager waits for you', planning: 'Manager planning', plan_stopped: 'Manager stopped · no plan', paused: 'Paused', stopped: 'Stopped',
};
const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function PaScreen({ overview, onOpenTeam, currentProject, onSwitchProject, chat, recommendations, placement = 'page' }: {
  overview: PaOverview;
  /** 'side': PA in the side panel beside what is open (Elroy, 7 Dec): recommendations on top, every team folded under
   *  them, and the conversation filling the rest with its composer at the bottom. */
  placement?: 'page' | 'side';
  /** The engine's PA chat; absent when the engine has no PA route. */
  chat?: PaChat;
  /** PA's team recommendations waiting for you (attention.ts). */
  recommendations?: Attention[];
  /** Opens a team of the open project on its board. */
  onOpenTeam: (projectId: string, teamId: string) => void;
  /** The open project: a team in another one is reached by switching to its project, since boards open per project. */
  currentProject?: string | null;
  onSwitchProject?: (projectId: string) => void;
}) {
  const teams = (<>
      {chat && chat.status !== 'failed' && <PaGrants grants={chat.grants} rows={overview.rows} />}
      <section className="c-home-recent" aria-labelledby="c-pa-teams-h">
        {/* In the side panel the fold's own summary names the list; the heading stays for screen readers. */}
        <h2 id="c-pa-teams-h" className={placement === 'side' ? 'c-sr' : 'c-home-h'}>Every team</h2>
        {overview.failed.length > 0 && (
          <div role="alert" className="c-meta">
            {overview.failed.map((f) => <p key={f.projectId}>{f.projectName} could not be read: {f.error}</p>)}
          </div>
        )}
        {overview.status === 'loading' ? <p className="c-meta">Reading every project…</p>
          : overview.rows.length === 0 ? <p className="c-meta">No teams yet.</p> : (
            <ul className="c-home-list c-pa-list" aria-label="Every team">
              {overview.rows.map(({ projectId, projectName, team }) => {
                const working = team.lanes.filter((l) => l.state === 'running').length;
                const waiting = team.inbox.filter((i) => i.status === 'pending').length;
                return (
                  <li key={`${projectId}:${team.id}`} className="c-pa-row">
                    <div className="c-pa-name"><b>{team.name}</b> <span className="c-meta">· {projectName}</span></div>
                    <div className="c-meta">
                      {MANAGER_WORD[teamManagerState(team)]} · {working} of {team.lanes.length} lanes working
                      {' · '}{budgetText(team.budget, 'team budget today')}
                      {waiting > 0 && <> · <b>{counted(waiting, 'decision', 'decisions')} for you</b></>}
                    </div>
                    {currentProject && projectId !== currentProject
                      ? onSwitchProject && <Button variant="default" size="compact-sm" type="button" aria-label={`Switch to ${projectName} for ${team.name}`} onClick={() => onSwitchProject(projectId)}>Switch project</Button>
                      : <Button variant="default" size="compact-sm" type="button" aria-label={`Open the ${team.name} board`} onClick={() => onOpenTeam(projectId, team.id)}>Open board</Button>}
                  </li>
                );
              })}
            </ul>
          )}
      </section>
  </>);
  const recs = (
      <section className="c-home-recent" aria-labelledby="c-pa-rec-h">
        <h2 id="c-pa-rec-h" className="c-home-h">Team recommendations</h2>
        {recommendations && recommendations.length > 0 ? (
          <ul className="c-palette-list" aria-label="Recommendations">
            {recommendations.map((r) => <li key={r.key} className="c-needs-card"><DecisionCard item={r.item} who={r.who} team={r.teamName} onAnswer={r.answer} /></li>)}
          </ul>
        ) : <p className="c-meta">No team recommendations right now. PA creates a team only when you approve it.</p>}
      </section>
  );
  if (placement === 'side') {
    const pending = recommendations?.length ?? 0;
    return (
      <div className="c-pa c-pa-side">
        {pending > 0 && recs}
        <details className="c-pa-teams">
          <summary>Every team{overview.status === 'loading' ? '' : ` · ${overview.rows.length}`}</summary>
          {teams}
        </details>
        <PaComposer chat={chat} />
      </div>
    );
  }
  return (
    <div className="c-pa">
      <Title order={1} className="c-home-title">PA</Title>
      <p className="c-meta">Your main chat over every team.</p>
      <PaComposer chat={chat} />
      {teams}
      {recs}
    </div>
  );
}

function PaComposer({ chat }: { chat?: PaChat }) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const open = chat?.status === 'live';
  const entries: ChatEntry[] = (chat?.messages ?? []).map((m, i) => (m.speaker === 'You'
    ? { kind: 'you', id: `m${i}`, text: m.text } : { kind: 'say', id: `m${i}`, by: paSpeaker(m.speaker), text: m.text }));
  const wait = useWaiting({ entries, running: !!chat?.busy }, chat?.live);
  const choose = async (next: RunPick) => {
    if (!chat?.setModel || changing) return;
    setChanging(true); setProblem(null);
    try { await chat.setModel(next); } catch (err) { setProblem(message(err)); } finally { setChanging(false); }
  };
  const reason = !chat ? 'This engine has no PA route, so PA cannot be messaged here.'
    : chat.status === 'failed' ? chat.error ?? 'PA could not be opened.' : chat.status === 'loading' ? 'Opening PA…' : null;
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!chat || !open || !text || sending) return;
    setSending(true); setProblem(null);
    try { await chat.send(text); wait.markSent(); setDraft(''); } catch (err) { setProblem(message(err)); } finally { setSending(false); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); } };
  // The conversation follows its newest row, the working row and its live steps included, as every chat does, unless you
  // scrolled up to read; sending brings it back to the bottom (Elroy, 8 Dec: his "Thinking" row was out of view).
  const logRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const follow = () => { if (stick.current) log.scrollTop = log.scrollHeight; };
    follow();
    const watch = new MutationObserver(follow);
    watch.observe(log, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [open]);
  useEffect(() => { if (sending) stick.current = true; }, [sending]);
  return (<>
    {open && (
      <div ref={logRef} className="c-pa-log" role="log" aria-label="PA conversation"
        onScroll={(e) => { const l = e.currentTarget; stick.current = l.scrollHeight - l.scrollTop - l.clientHeight < 24; }}>
        {chat.messages.length === 0 ? <p className="c-meta">Ask PA about your teams, or what to do next.</p>
          : chat.messages.map((m, i) => { const steps = readSteps(m.steps); const who = paSpeaker(m.speaker); return <article key={i} className={who === 'You' ? 'c-pa-msg c-pa-you' : 'c-pa-msg'}><b className={who === 'Tiller' ? undefined : 'c-sr'}>{who}</b>{steps?.length ? <FoldedSteps steps={steps} /> : null}<MessageMarkdown text={m.text} /></article>; })}
        {wait.stalled ? <Stalled model={chat.modelName} onStop={chat.stop && (() => void chat.stop!().catch((e: unknown) => setProblem(message(e))))}
            onRetry={chat.retry && (() => void chat.retry!().catch((e: unknown) => setProblem(message(e))))} />
          // No model on the working row: the chip under it names the model, and the row stays one line in the panel.
          : wait.waiting && <Working live={chat.live} seconds={wait.seconds} />}
      </div>
    )}
    {/* Greyed as a whole with the reason inside when PA cannot be messaged, so it never reads as a live chat whose Send is broken (frame 120). */}
    <form className="c-cbox c-home-box c-pa-box" data-disabled={open ? undefined : 'true'} onSubmit={(e) => void submit(e)}>
      <textarea aria-label="Message PA" rows={2} disabled={!open} value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey}
        aria-describedby={reason ? 'c-pa-why' : undefined} placeholder={open ? 'Message PA. Enter sends.' : 'PA cannot be messaged.'} />
      <div className="c-crow">
        {reason && <p id="c-pa-why" className="c-meta c-pa-why">{reason}</p>}
        {open && chat.setModel && <ModelPicker chip models={chat.models ?? []} names={chat.names} problem={chat.modelsProblem} pick={chat.pick ?? null} onPick={(p) => void choose(p)} disabled={changing} />}
        <span className="c-crow-fill" />
        {/* The chats' round arrow send (chat.tsx), so PA composes like every other chat (Elroy, 8 Dec). */}
        <button type="submit" className="c-send" aria-label="Send" aria-busy={sending || undefined} disabled={!open || sending || !draft.trim()}
          {...(reason ? { 'aria-describedby': 'c-pa-why' } : {})}><ArrowUp size={16} aria-hidden="true" /></button>
      </div>
    </form>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
  </>);
}

/** Who speaks a row of PA's conversation. The engine records a reply under the model it ran on ("openai-codex", "GPT",
 * which it reads back to resume the session); to you the one answering is PA. Your rows and Tiller's service lines keep
 * their own names. */
function paSpeaker(speaker: string): string {
  return speaker === 'You' || speaker === 'Tiller' ? speaker : 'PA';
}

function PaGrants({ grants, rows }: { grants: PaGrant[] | null; rows: PaRow[] }) {
  const allowed = (grants ?? []).filter((g) => g.canMessage);
  const name = (g: PaGrant) => {
    const row = rows.find((r) => r.projectId === g.projectId && r.team.id === g.teamId);
    return row ? `${row.team.name} · ${row.projectName}` : `Team ${g.teamId} · project ${g.projectId}`;
  };
  return (
    <section className="c-home-recent" aria-labelledby="c-pa-grants-h">
      <h2 id="c-pa-grants-h" className="c-home-h">Teams PA may message</h2>
      {grants === null ? <p className="c-meta">Reading what PA may do…</p>
        : allowed.length === 0 ? <p className="c-meta">PA may not message any team&rsquo;s manager. You grant it team by team.</p> : (
          <ul className="c-home-list" aria-label="Teams PA may message">
            {allowed.map((g) => <li key={`${g.projectId}:${g.teamId}`}>{name(g)}</li>)}
          </ul>
        )}
    </section>
  );
}

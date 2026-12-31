// The team board (prototype.html: renderBoard, laneCol, card, inboxCard, laneMenu, stop menu, lit lanes, drag and drop).
// It draws one Team from the engine snapshot and submits every action as an engine Command through `dispatch`; it never
// changes team state itself. Panels (lane panel, wizard) are opened through the callbacks and mounted by the frame.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { EditPrompt, InboxItem, Lane, Task, Team } from '../../lib/teams-api';
import { StateSymbol } from './frame-parts';
import { TeamChannel, teamClock } from './channel';
import { Icon } from './team-icons';
import { ConfirmSheet, TeamMenu, type MenuItem } from './team-overlays';
import { Button, TextInput } from '@mantine/core';
import { gitApprovalTitle, isGitApproval } from './git-approval';
import {
  JOBS, LANE_SYMBOL, MANAGER_LABEL, STATE_LABEL, CARD_LABEL, askCount, budgetHot, budgetSteps, budgetText, cardState,
  envLabel, gptUsage, inboxWho, laneCanResume, laneDisplayState, laneModelText, modeLabel, openInbox, providerName, readableNumbers, removable, removeBlockedReason, ruleTag, teamDecisions, retryTaskCommand, retryTaskLabel, retryTaskReason,
  nextLaneSpec, sourceLabel, teamManagerState, type Dispatch, type LaneShown, type ManagerShown,
} from './team-model';

/** The answers an edit prompt takes, the same strings the chat card sends. */
export type EditAnswerLabel = 'Allowed' | 'Rejected' | 'Allowed, and this lane edits without asking';

export interface TeamBoardProps {
  worktreeAvailable?: boolean | null;
  onCheckWorktree?: () => void;
  /** The team to draw, from snapshot.teams; null shows the empty board. */
  team: Team | null;
  /** Every team in the project, for the team switcher in the heading. */
  teams?: Team[];
  onSelectTeam?: (teamId: string) => void;
  /** Submits one engine command for `team` (the caller wraps it in a CommandRequest with teamId and revision). */
  dispatch: Dispatch;
  /** The lane whose panel is open, or null. */
  selectedLaneId: string | null;
  onSelectLane: (laneId: string | null) => void;
  onOpenTask: (taskId: string) => void;
  /** Opens an agent's own Pi session (the manager's or a lane's) as a chat. */
  onOpenChat?: (sessionId: string, title: string, projectId: string) => void;
  onNewTeam: () => void;
  onTeamSettings: () => void;
  /** Opens the Who-decides table; defaults to Team settings. */
  onWhoDecides?: () => void;
  /** A lane's "Message" action; when absent the board prefills its own channel. */
  onMessageLane?: (laneId: string) => void;
  /** A Message asked from outside the board (the lane details): addressed to that lane in the board's own composer. */
  messageRequest?: { laneId: string; nonce: number } | null;
  /** snapshot.pendingEdits: edit prompts waiting in a lane's conversation. */
  pendingEdits?: EditPrompt[];
  /** Answers one of them with the chat card's answers (Allowed, Rejected, or allowed with edits allowed for the lane). */
  onAnswerEdit?: (editId: string, answer: EditAnswerLabel) => void;
  /** The lane key hint under the heading; hidden once dismissed. */
  showHint?: boolean;
  onDismissHint?: () => void;
  /** Clock for deadlines, in ms. Defaults to Date.now(). */
  now?: number;
}

type Overlay =
  | { kind: 'menu'; label: string; items: (MenuItem | '-')[]; anchor: HTMLElement }
  | { kind: 'confirm'; title: string; body: ReactNode; actions: { label: string; primary?: boolean; danger?: boolean; onClick: () => void }[] }
  | { kind: 'add_lane' }
  | null;

/** Add lane names the lane first (sweep B1): one misclick must not create a lane. */
function AddLaneSheet({ team, worktreeAvailable, adding, onAdd, onClose }: { team: Team; worktreeAvailable: boolean | null; adding: boolean; onAdd: (name: string) => void | Promise<unknown>; onClose: () => void }) {
  const spec = nextLaneSpec(team, worktreeAvailable === true);
  const [name, setName] = useState(spec.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const trimmed = name.trim();
  const taken = team.lanes.some((l) => l.name.toLowerCase() === trimmed.toLowerCase());
  const ok = !!trimmed && !taken && worktreeAvailable !== null && !busy && !adding;
  const submit = async () => {
    if (!ok || pending.current) return;
    pending.current = true;
    setBusy(true); setError('');
    try { await onAdd(trimmed); if (mounted.current) onClose(); }
    catch (failure) { if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  };
  return (
    <ConfirmSheet title="Add a lane" onClose={onClose}
      actions={[{ label: busy || adding ? 'Adding…' : 'Add lane', primary: true, disabled: !ok, closeOnClick: false, onClick: () => { void submit(); } }]}>
      <p>{worktreeAvailable === null ? 'Checking the project folder…' : <>The new lane starts idle, on {laneModelText({ model: spec.model, session: null })} {worktreeAvailable ? 'in its own worktree' : 'in this project folder'}. Change its model, scope and limits in its settings.</>}</p>
      <TextInput label="Lane name" value={name} onChange={(e) => setName(e.currentTarget.value)}
        error={taken ? `A lane is already called ${trimmed}.` : undefined}
        onKeyDown={(e) => { if (e.key === 'Enter' && ok) { e.preventDefault(); void submit(); } }} />
      {error && <p className="c-chan-err" role="alert">{error}</p>}
    </ConfirmSheet>
  );
}

function Budget({ b, label, className }: { b: Team['budget']; label?: string; className?: string }) {
  const steps = budgetSteps(b);
  return (
    <span className={`c-bud${className ? ` ${className}` : ''}`} data-hot={budgetHot(b)}>
      {steps && <i className="c-bud-scale" aria-hidden="true">{steps.map((on, k) => <s key={k} data-on={on} />)}</i>}
      <em>{budgetText(b, label)}</em>
    </span>
  );
}

function LaneState({ state, label }: { state: LaneShown | ManagerShown; label: string }) {
  return <span className="c-lstate" data-state={state}><StateSymbol state={LANE_SYMBOL[state]} />{label}</span>;
}

export function TeamBoard(props: TeamBoardProps) {
  const { team, dispatch, selectedLaneId, onSelectLane, onOpenTask, onOpenChat, onNewTeam, onTeamSettings, pendingEdits = [], onAnswerEdit } = props;
  const now = props.now ?? Date.now();
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [addingLane, setAddingLane] = useState(false);
  const addingLaneRef = useRef(false);
  const [drop, setDrop] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<{ text: string; nonce: number } | null>(null);
  // Audit #12: the lane details' Message lands in the same composer as the lane menu's, addressed to that lane.
  useEffect(() => {
    const l = props.messageRequest && team?.lanes.find((x) => x.id === props.messageRequest?.laneId);
    if (l) setPrefill({ text: `@${l.name} `, nonce: props.messageRequest!.nonce });
  }, [props.messageRequest?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  // The state each lane had when you last looked at it (prototype l.seen); a lane whose state moved on is lit.
  const seen = useRef<Record<string, LaneShown>>({});
  const [, setSeenTick] = useState(0);

  const shown = useMemo(() => {
    const out: Record<string, LaneShown> = {};
    if (team) for (const l of team.lanes) out[l.id] = laneDisplayState(l, team);
    return out;
  }, [team]);
  for (const [id, s] of Object.entries(shown)) if (!(id in seen.current)) seen.current[id] = s;
  const markSeen = (id: string) => {
    if (seen.current[id] === shown[id]) return;
    seen.current[id] = shown[id];
    setSeenTick((n) => n + 1);
  };
  useEffect(() => { setOverlay(null); }, [team?.id]);

  if (!team) {
    return (
      <div className="c-board" style={{ display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center', maxWidth: 420 }}>
          <h1 className="c-headline">No team yet</h1>
          <p className="c-muted">A team is a manager and its lanes. The manager plans and hands out work; each lane is its own agent session with its own model and worktree.</p>
          <Button variant="filled" type="button" onClick={onNewTeam}><Icon name="plus" /> New team</Button>
        </div>
      </div>
    );
  }

  const open = openInbox(team).filter((i) => i.kind !== 'plan');
  const settled = team.inbox.filter((i) => i.status !== 'pending').slice(-2);
  const planPending = !!team.plan && !team.plan.approved;
  const edits = pendingEdits.filter((e) => e.teamId === team.id);
  const needs = teamDecisions(team, pendingEdits).length;
  const mst = teamManagerState(team);
  const canResume = team.state === 'paused' || team.state === 'stopped';
  const stopping = team.state === 'stopped' && team.lanes.some((lane) => lane.state === 'pausing');
  const backlog = team.tasks.filter((t) => t.state === 'backlog');
  const providers = [...new Set(team.lanes.flatMap((l) => ('provider' in l.model ? [l.model.provider] : [])))];
  const messageLane = (l: Lane) => {
    if (props.onMessageLane) props.onMessageLane(l.id);
    else setPrefill({ text: `@${l.name} `, nonce: Date.now() });
  };
  const close = () => setOverlay(null);

  const confirmStop = (title: string, body: string, label: string, run: () => void) =>
    setOverlay({ kind: 'confirm', title, body, actions: [{ label, primary: true, onClick: run }] });

  const stopMenu = (anchor: HTMLElement) => setOverlay({ kind: 'menu', label: 'Stop', anchor, items: [
    { label: 'Stop every lane', sub: team.name, onSelect: () => confirmStop(`Stop every lane in ${team.name}?`,
      'Every running turn is cut off. Edits already made stay in their worktrees, uncommitted. Hand over is the gentler choice.',
      'Stop every lane', () => dispatch({ kind: 'stop_team' })) },
    ...providers.map((p): MenuItem => ({ label: `Stop ${providerName(p)} lanes`, sub: 'others keep working', onSelect: () => confirmStop(
      `Stop ${providerName(p)} lanes in ${team.name}?`, `Lanes on ${providerName(p)}, and opposite-vendor lanes that run on it, stop now. Lanes on other providers keep working.`,
      `Stop ${providerName(p)} lanes`, () => dispatch({ kind: 'stop_provider', provider: p })) })),
  ] });

  const stopLaneSheet = (l: Lane) => setOverlay({ kind: 'confirm', title: `Stop ${l.name} now?`,
    body: <>The current turn is cut off mid-way. Edits it already made stay in the worktree, uncommitted, and the lane writes no handover.
      <p>“Hand over and stop” is the gentler choice: the lane finishes its turn, commits, writes what is done and what is next, then stops.</p></>,
    actions: [
      { label: 'Hand over and stop', onClick: () => dispatch({ kind: 'handover_lane', laneId: l.id }) },
      { label: 'Stop now', primary: true, onClick: () => dispatch({ kind: 'stop_lane', laneId: l.id }) },
    ] });

  const laneMenu = (l: Lane, anchor: HTMLElement) => {
    const ds = shown[l.id];
    const held = laneCanResume(l, ds);
    const stopped = ds === 'stopped' ? 'already stopped' : undefined;
    setOverlay({ kind: 'menu', label: `${l.name} menu`, anchor, items: [
      { label: `Message ${l.name}`, sub: '@', onSelect: () => messageLane(l) },
      { label: held ? 'Resume' : 'Pause', sub: held ? undefined : 'after this turn',
        onSelect: () => dispatch({ kind: held ? 'resume_lane' : 'pause_lane', laneId: l.id }) },
      { label: 'Lane settings', onSelect: () => onSelectLane(l.id) },
      '-',
      { label: 'Hand over and stop', sub: 'gentle', disabled: stopped, onSelect: () => dispatch({ kind: 'handover_lane', laneId: l.id }) },
      { label: 'Stop now', disabled: stopped, onSelect: () => stopLaneSheet(l) },
      { label: 'Remove lane', danger: true, disabled: removable(team, l) ? undefined : removeBlockedReason(team, l),
        onSelect: () => dispatch({ kind: 'remove_lane', laneId: l.id }) },
    ] });
  };

  const assignMenu = (t: Task, anchor: HTMLElement) => setOverlay({ kind: 'menu', label: `Assign ${t.title}`, anchor,
    items: team.lanes.map((l): MenuItem => ({ label: l.name, onSelect: () => dispatch({ kind: 'move_task', taskId: t.id, laneId: l.id }) })) });

  const cardMenu = (t: Task, anchor: HTMLElement) => setOverlay({ kind: 'menu', label: `Move ${t.title}`, anchor, items: [
    ...team.lanes.filter((l) => l.id !== t.laneId).map((l): MenuItem => ({ label: l.name, onSelect: () => dispatch({ kind: 'move_task', taskId: t.id, laneId: l.id }) })),
    ...(t.laneId ? [{ label: 'Backlog', onSelect: () => dispatch({ kind: 'move_task', taskId: t.id, laneId: null }) }] : []),
  ] });

  const addLane = () => { props.onCheckWorktree?.(); setOverlay({ kind: 'add_lane' }); };
  const working = team.lanes.filter((l) => l.taskId && shown[l.id] !== 'stopped').length;
  const handOverAll = () => setOverlay({ kind: 'confirm', title: `Hand over and stop every lane in ${team.name}?`,
    body: <>
      <p>{working ? `${working} lane${working === 1 ? '' : 's'} with work finish${working === 1 ? 'es' : ''} the current turn, commit, write what is done and what is next, then stop.` : 'No lane has work in progress, so there is nothing to hand over.'}</p>
      <p>Idle lanes stop straight away. Resume all starts them again.</p></>,
    actions: [{ label: 'Hand over and stop', primary: true, onClick: () => dispatch({ kind: 'handover_team' }) }] });

  const answer = (item: InboxItem, choice: { id: string; label: string }) => {
    const run = () => dispatch({ kind: 'answer', itemId: item.id, choiceId: choice.id });
    // Live writes and messages to people get one more look at the exact action (prototype: "Allow one write to dev?").
    if ((item.kind === 'live' || item.kind === 'msg') && !/^(no|deny|not)/i.test(choice.label)) {
      setOverlay({ kind: 'confirm', title: `${choice.label}?`, body: <>
        <p>{inboxWho(team, item)} will do exactly this, once:</p>
        <pre className="c-cmd" style={{ whiteSpace: 'pre-wrap' }}>{item.approvedCommand?.command ?? item.proposed}</pre>
        <p>The permission ends after this action. The manager cannot grant it again.</p></>,
        actions: [{ label: choice.label, primary: true, onClick: run }] });
      return;
    }
    run();
  };

  const settledText = (i: InboxItem) => readableNumbers(i.status === 'expired'
    ? `Expired${i.expiredReason ? `: ${i.expiredReason}` : ''}`
    : `Answered: ${i.choices.find((c) => c.id === i.answer)?.label ?? i.answer ?? ''}`);

  const inboxCard = (i: InboxItem) => {
    const done = i.status !== 'pending';
    return (
      <article key={i.id} className="c-inb" data-done={done} aria-label={i.title}>
        <div className="c-inb-who"><b>{inboxWho(team, i)}</b> asks<span className="c-rule-tag">{ruleTag(team, i)}</span></div>
        <b>{readableNumbers(i.title)}</b>
        {i.proposed && <p>{readableNumbers(i.proposed)}</p>}
        {i.approvedCommand && <p className="c-cmd">{i.approvedCommand.command}<span className="c-meta"> · in {i.approvedCommand.cwd}{i.approvedCommand.image ? ` · image ${i.approvedCommand.image}` : ''}</span></p>}
        {done ? <div className="c-inb-tf">{settledText(i)}</div> : <>
          {i.tried && <details className="c-inb-tf"><summary><Icon name="chev" size={11} />What was tried</summary>{i.tried}</details>}
          {i.recommendation && <div className="c-inb-rec">Manager recommends: {i.recommendation}</div>}
          <div className="c-inb-acts">
            {i.choices.map((c, n) => (
              <Button variant={n === 0 ? 'filled' : 'default'} key={c.id} type="button" onClick={() => answer(i, c)}>{readableNumbers(c.label)}</Button>
            ))}
          </div>
        </>}
      </article>
    );
  };

  const editCard = (e: EditPrompt) => {
    const lane = team.lanes.find((l) => l.id === e.laneId);
    const script = e.tool === 'script_run';
    const git = isGitApproval(e.tool);
    const title = git ? gitApprovalTitle(e.tool) : script ? `Run script ${typeof e.input?.name === 'string' ? e.input.name : ''}?`.replace(' ?', '?') : `Apply edit to ${e.path}`;
    return (
      <article key={e.id} className="c-inb" aria-label={title}>
        <div className="c-inb-who"><b>{lane?.name ?? 'Manager'}</b> asks{lane && <span className="c-rule-tag" data-tip={`lane permissions: ${modeLabel(lane.mode)}`}>lane permissions: {modeLabel(lane.mode)}</span>}</div>
        <b>{title}</b>
        {(script || git) && <><p className="c-meta">{script ? 'This request applies only to this exact script and arguments.' : 'This request applies only to this exact Git action.'} It expires 10 minutes after it was requested.</p><pre className="c-meta" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{e.patch}</pre></>}
        <div className="c-inb-acts">
          {onAnswerEdit && <>
            <Button variant="filled" type="button" onClick={() => onAnswerEdit(e.id, 'Allowed')}>{script || git ? 'Allow once' : 'Allow'}</Button>
            {lane && !script && !git && <Button variant="default" type="button" aria-label={`Allow, and let ${lane.name} edit without asking`} data-tip={`Allow, and let ${lane.name} edit without asking`}
 onClick={() => onAnswerEdit(e.id, 'Allowed, and this lane edits without asking')}>Allow all edits</Button>}
            <Button variant="default" type="button" onClick={() => onAnswerEdit(e.id, 'Rejected')}>Reject</Button>
          </>}
          {lane?.taskId && <Button variant={onAnswerEdit ? 'subtle' : 'filled'} type="button"  onClick={() => onOpenTask(lane.taskId!)}>Open the task</Button>}
        </div>
      </article>
    );
  };

  const card = (t: Task) => {
    const st = cardState(team, t);
    const lane = t.laneId ? team.lanes.find((l) => l.id === t.laneId) : null;
    const note = st === 'running' ? (t.progress || (lane?.taskId === t.id ? lane.status : '') || '') : '';
    const retry = !t.editApproval ? retryTaskCommand(team, t) : null;
    return (
      <div key={t.id} className="c-bc" draggable="true"
        onDragStart={(e) => { e.dataTransfer.setData('text/plain', t.id); e.dataTransfer.effectAllowed = 'move'; }}>
        <button type="button" className="c-bc-open" onClick={() => onOpenTask(t.id)}>
          <b>{t.title}</b>
          <span className="c-bc-row"><StateSymbol state={st} />{CARD_LABEL[st]}<span className="c-bc-note">{note.slice(0, 22)}</span></span>
        </button>
        {retry && <Button type="button" variant="subtle" onClick={() => dispatch(retry)}>{retryTaskLabel(t)}</Button>}
        <button type="button" className="c-bc-mv" aria-label={`Move ${t.title}`} onClick={(e) => cardMenu(t, e.currentTarget)}><Icon name="dots" /></button>
      </div>
    );
  };

  const deadlineRow = (l: Lane) => {
    if (!l.deadline) return null;
    const at = teamClock(l.deadline, team.limits.timezone);
    const due = Date.parse(l.deadline);
    if (l.taskId && Number.isFinite(due) && now > due) {
      return <div className="c-lmeta-r c-over"><Icon name="bell" size={12} />Overdue since {at}</div>;
    }
    return <div className="c-lmeta-r">Due {at}{l.showStatus ? ' · status line required' : ''}</div>;
  };

  const laneCol = (l: Lane) => {
    const ds = shown[l.id];
    const ts = team.tasks.filter((t) => t.laneId === l.id && t.state !== 'backlog');
    const live = ts.filter((t) => t.state !== 'complete' || ts.length < 4);
    const held = laneCanResume(l, ds);
    const waitingN = openInbox(team).filter((i) => i.laneId === l.id).length + edits.filter((e) => e.laneId === l.id).length;
    const capUsed = l.budget.limit > 0 && l.budget.used >= l.budget.limit;
    const provider = l.session?.model?.provider ?? ('provider' in l.model ? l.model.provider : undefined);
    const gptLimit = team.limits.dailyGptTokens ?? 0;
    const gptHeld = (provider === 'openai-codex' || provider === 'GPT') && gptLimit > 0 && gptUsage(team.budget) >= gptLimit;
    const empty = ds === 'paused' ? (capUsed ? 'Paused: its daily token cap is used up.' : 'Paused. Resume to continue.')
      // The handover is the text the engine kept on the lane (written when a turn ends on a stop). A lane with no work stops
      // at once (crates/teams/src/commands.rs request_stop), so it has nothing to hand over; one stopped mid-task was cut off.
      : ds === 'stopped' ? (l.handover?.trim() ? `Stopped. Its last handover: ${l.handover.trim()}`
        : l.taskId ? 'Stopped mid-task, so it wrote no handover.' : 'Stopped. It had nothing in progress to hand over.')
      : ds === 'running' ? 'Working on a message.' : 'Idle. The manager gives it the next backlog item.';
    const status = l.status && l.status.toLowerCase() !== STATE_LABEL[ds] ? l.status : '';
    return (
      <section key={l.id} className="c-lane" aria-label={`Lane ${l.name}`} tabIndex={0} data-state={ds}
        data-selected={selectedLaneId === l.id} data-lit={seen.current[l.id] !== ds} data-drop={drop === l.id}
        onMouseOver={() => markSeen(l.id)} onFocus={() => markSeen(l.id)}
        onDragOver={(e) => { e.preventDefault(); if (drop !== l.id) setDrop(l.id); }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}
        onDrop={(e) => { e.preventDefault(); setDrop(null); const id = e.dataTransfer.getData('text/plain'); const t = team.tasks.find((x) => x.id === id);
          if (t && t.laneId !== l.id) dispatch({ kind: 'move_task', taskId: id, laneId: l.id }); }}>
        <div className="c-lh">
          {l.session && onOpenChat
            ? <button type="button" className="c-lname" data-tip={`Open ${l.name}'s chat`} onClick={() => onOpenChat(l.session!.id, `${team.name} · ${l.name}`, l.session!.projectId ?? team.projectId)}>{l.name}</button>
            : <button type="button" className="c-lname" data-tip="Lane settings" onClick={() => onSelectLane(l.id)}>{l.name}</button>}
          <button type="button" className="c-dots" aria-label={`${held ? 'Resume' : 'Pause'} ${l.name}`} data-tip={held ? 'Resume' : 'Pause after this turn'}
            onClick={() => dispatch({ kind: held ? 'resume_lane' : 'pause_lane', laneId: l.id })}><Icon name={held ? 'play' : 'pause'} /></button>
          <button type="button" className="c-dots" aria-label={`${l.name} settings`} data-tip="Lane settings" aria-pressed={selectedLaneId === l.id}
            onClick={() => onSelectLane(l.id)}><Icon name="sliders" /></button>
          <button type="button" className="c-dots" aria-label={`${l.name} menu`} data-tip="Hand over, stop, move, remove" onClick={(e) => laneMenu(l, e.currentTarget)}><Icon name="dots" /></button>
        </div>
        <div className="c-lmeta">
          <div className="c-lmeta-r"><LaneState state={ds} label={STATE_LABEL[ds]} /></div>
          <div className="c-lmeta-r">{laneModelText(l)} · {envLabel(l)}</div>
          {deadlineRow(l)}
          <Budget b={l.budget} />
          {gptHeld && <div className="c-lnote">ChatGPT daily limit reached. <button type="button" onClick={onTeamSettings}>Change limit</button></div>}
        </div>
        {ds === 'waiting' && waitingN > 0
          ? <div className="c-lnote">Waiting on you: {waitingN} item{waitingN === 1 ? '' : 's'} in Needs you</div>
          : ds === 'queued' && l.queueReason === 'slot_limit'
            ? <div className="c-lnote">Queued by the engine until it can start</div>
            : status ? <div className="c-lnote">{status}</div> : null}
        {live.map(card)}
        {!gptHeld && !live.some((t) => t.state !== 'complete') && <div className="c-lnote">{empty}</div>}
      </section>
    );
  };

  const multi = (props.teams?.length ?? 0) > 1;
  return (
    <div className="c-board">
      <div className="c-main-head">
        <h1 className="c-headline">
          {multi
            ? <select className="c-team-select" aria-label="Team" value={team.id} onChange={(e) => props.onSelectTeam?.(e.target.value)}>
                {props.teams!.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            : team.name}{' '}
          <span className="c-team-sub">· manager and {team.lanes.length} lane{team.lanes.length === 1 ? '' : 's'}</span>
        </h1>
        <div className="c-team-row">
          <div className="c-team-info"><div className="c-chips">
            <span className="c-chip"><Icon name="layers" />Manager · {team.managerModel.id}</span>
            <button type="button" className="c-chip" data-tip="Who decides what" onClick={props.onWhoDecides ?? onTeamSettings}><Icon name="user" />Who decides · {askCount(team)} ask you</button>
            <span className="c-chip"><Budget b={team.budget} label="team budget today" className="c-team-bud" /></span>
            {(team.limits.dailyGptTokens ?? 0) > 0 && gptUsage(team.budget) >= team.limits.dailyGptTokens! && <button type="button" className="c-chip" onClick={onTeamSettings}>ChatGPT daily limit reached · Change limit</button>}
          </div></div>
          <div className="c-team-btns">
            <Button variant="default" type="button" disabled={stopping} onClick={() => dispatch({ kind: canResume ? 'resume_team' : 'pause_team' })}>
              {stopping ? 'Stopping lanes…' : canResume ? <><Icon name="play" /> Resume all</> : 'Pause all'}</Button>
            <Button variant="default" type="button" data-tip="Each lane finishes its turn, writes a handover, then stops" onClick={handOverAll}>Hand over</Button>
            <Button variant="filled" type="button" data-tip="Add a lane" onClick={addLane}><Icon name="plus" /> Add lane</Button>
            <Button variant="default" type="button" data-tip="Team settings: lanes, who decides, limits" aria-label="Team settings" onClick={onTeamSettings}><Icon name="sliders" /> <span className="c-tbtn-label">Team settings</span></Button>
            <Button variant="default" type="button" data-tip="New team" aria-label="New team" onClick={onNewTeam}><Icon name="board" /> <span className="c-tbtn-label">New team</span></Button>
            <Button variant="default" type="button" className="c-team-stop" onClick={(e) => stopMenu(e.currentTarget)}>Stop <Icon name="down" /></Button>
          </div>
        </div>
        {props.showHint !== false && (
          <div className="c-lhint" role="note" aria-label="Key">
            <span>Each column is a lane.</span>
            <span className="c-lhint-key">
              <LaneState state="running" label="running" /><LaneState state="waiting" label="needs you" />
              <LaneState state="queued" label="queued" /><LaneState state="paused" label="paused" /><LaneState state="stopped" label="stopped" />
            </span>
            <span className="c-lhint-key c-lhint-btns" aria-label="Lane buttons: pause, settings, more">Lane buttons:
              <span><Icon name="pause" size={12} /> pause</span><span><Icon name="sliders" size={12} /> settings</span><span><Icon name="dots" size={12} /> more</span></span>
            <button type="button" className="c-ghl c-lhint-close" onClick={props.onDismissHint}>Hide key</button>
          </div>
        )}
      </div>
      <div className="c-board-body">
        <div className="c-lanes">
          <section className="c-lane c-lane-mgr" aria-label="Manager" tabIndex={0}>
            <div className="c-lh">{team.manager && onOpenChat
              ? <button type="button" className="c-lname" data-tip="Open the manager's chat" onClick={() => onOpenChat(team.manager!.id, `${team.name} · Manager`, team.manager!.projectId ?? team.projectId)}>Manager</button>
              : <span className="c-lname">Manager</span>}</div>
            <div className="c-lmeta">
              <div className="c-lmeta-r"><LaneState state={mst} label={MANAGER_LABEL[mst]} /></div>
              <div className="c-lmeta-r">{team.managerModel.id} · {sourceLabel(team.source)}</div>
            </div>
            <div className="c-sect"><span>Needs you</span><b>{needs}</b></div>
            {planPending && <div className="c-lnote">The plan to approve is in the team channel.</div>}
            {mst === 'plan_stopped' && <div className="c-lnote">The Manager stopped without a plan. Request a new plan in the team channel.</div>}
            {open.map(inboxCard)}
            {team.inbox.filter((item) => item.reviewRecovery).map((item) => <article className="c-inb" key={`recovery:${item.id}`}>
              <b>Check the interrupted review</b>
              <p>Tiller has not confirmed the review outcome yet. No second request was sent. Inspect the reviewer session before continuing.</p>
              {onOpenChat && item.reviewRecovery!.projectId && <Button type="button" variant="default" onClick={() => onOpenChat(item.reviewRecovery!.reviewer, 'Interrupted review', item.reviewRecovery!.projectId!)}>Open reviewer</Button>}
              {!item.reviewRecovery!.projectId && <p>The reviewer project is unavailable. Reopen it before inspecting the session.</p>}
            </article>)}
            {edits.map(editCard)}
            {team.tasks.map((task) => {
              const retry = task.editApproval ? retryTaskCommand(team, task) : null;
              return retry && <article className="c-inb" key={task.id}>
                <b>{task.title}</b>
                <div>{retryTaskReason(task)}</div>
                <div className="c-inb-acts"><Button type="button" variant="default" onClick={() => dispatch(retry)}>{retryTaskLabel(task)}</Button></div>
              </article>;
            })}
            {needs === 0 && <div className="c-lnote">Nothing needs you.</div>}
            {settled.length > 0 && (
              <details className="c-answered">
                <summary><Icon name="chev" size={11} />Answered ({settled.length})</summary>
                {settled.map(inboxCard)}
              </details>
            )}
            <div className="c-sect"><span>Backlog</span><b>{backlog.length}</b></div>
            {backlog.map((t) => (
              <div key={t.id} className="c-bl">
                <span>{t.title}{t.sourceRef && <em>{t.sourceRef}</em>}</span>
                <Button variant="default" type="button" aria-label={`Assign ${t.title}`} aria-haspopup="menu"
 disabled={!team.lanes.length} onClick={(e) => assignMenu(t, e.currentTarget)}>Assign <Icon name="down" /></Button>
              </div>
            ))}
            {!backlog.length && <div className="c-lnote">No tasks in the backlog.</div>}
            <div className="c-sect"><span>Standing jobs</span></div>
            {team.jobs.map((j) => <div key={j} className="c-job"><i />{JOBS.find((x) => x.id === j)?.label ?? j}</div>)}
            {!team.jobs.length && <div className="c-lnote">None.</div>}
          </section>
          {team.lanes.map(laneCol)}
          <button type="button" className="c-addcol" onClick={addLane}><Icon name="plus" /><span>Add lane</span></button>
        </div>
        <TeamChannel team={team} dispatch={dispatch} prefill={prefill} onChangeModel={(laneId) => laneId ? onSelectLane(laneId) : onTeamSettings()}
          onOpenManager={team.manager && onOpenChat ? () => onOpenChat(team.manager!.id, `${team.name} · Manager`, team.manager!.projectId ?? team.projectId) : undefined} />
      </div>
      {overlay?.kind === 'menu' && <TeamMenu label={overlay.label} items={overlay.items} anchor={overlay.anchor} onClose={close} />}
      {overlay?.kind === 'add_lane' && <AddLaneSheet team={team} worktreeAvailable={props.worktreeAvailable === undefined ? false : props.worktreeAvailable} adding={addingLane} onClose={close}
        onAdd={async (name) => {
          if (addingLaneRef.current) return;
          addingLaneRef.current = true; setAddingLane(true);
          try { await dispatch({ kind: 'add_lane', spec: { ...nextLaneSpec(team, props.worktreeAvailable === true), name } }); }
          finally { addingLaneRef.current = false; setAddingLane(false); }
        }} />}
      {overlay?.kind === 'confirm' && <ConfirmSheet title={overlay.title} actions={overlay.actions} onClose={close}>{overlay.body}</ConfirmSheet>}
    </div>
  );
}

function laneNameOf(team: Team, laneId: string): string {
  return team.lanes.find((l) => l.id === laneId)?.name ?? 'a removed lane';
}

'use client';
import { restoreUnsentDraft, type BeginDraftSend, type DraftSendState } from './chat-drafts';
// The Calm conversation (DESIGN.md: cards, composer, removed lines as a neutral wash). Prompt cards that wait on you carry
// the orange halo until answered; answering replaces the buttons with the answer in words.
import { MESSAGE_LIMIT_NOTICE, messageExceedsLimit } from '../../lib/message-size';
import { useDiffHighlight, lineText } from './diff-highlight';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, FileText, ListChecks, Pencil, Search, SquareTerminal } from 'lucide-react';
import { PERMISSION_MODES, type ChatEntry, type Conversation, type DiffFile, type PermissionMode, type Policy } from './conversation';
import { CHAT_MODES } from './chats-home';
import { RingProgress, Button, Select } from '@mantine/core';
import type { Model } from '../../lib/teams-api';
import { Kbd } from './frame-parts';
import { FoldedSteps, StepList, stepsKey, type TurnStep } from './steps';
import { isToolPlaceholder, ReplyText } from './channel-text';
import { MessageMarkdown } from './message-markdown';

type Answer = { label: string; answer: string; primary?: boolean; ghost?: boolean; scope?: string };
// Allowing every later edit changes the lane's permission, so it names the lane and appears only when the lane is known.
const editAnswers = (policy: Policy | null | undefined): Answer[] => [
  { label: 'Reject', answer: 'Rejected', ghost: true },
  // prototype wording "Allow all edits"; the button's name and tip still say the exact scope (audit: scope before approval).
  ...(policy?.laneId ? [{ label: 'Allow all edits', scope: `Allow, and let ${policy.lane} edit without asking`, answer: 'Allowed, and this lane edits without asking' }] : []),
  { label: 'Allow', answer: 'Allowed', primary: true },
];
const COMMAND_ANSWERS: Answer[] = [
  { label: 'Deny', answer: 'Denied', ghost: true },
  { label: 'Always allow', answer: 'Always allowed' },
  { label: 'Allow once', answer: 'Allowed once', primary: true },
];
const PLAN_ANSWERS: Answer[] = [
  { label: 'Keep planning', answer: 'Kept planning', ghost: true },
  { label: 'Approve plan', answer: 'Approved', primary: true },
];
// An inbox command carries its own choices: the first is the recommended one and sits on the right as the primary.
const answersFor = (e: ChatEntry, policy?: Policy | null): Answer[] =>
  e.kind === 'ask-edit' ? editAnswers(policy)
  : e.kind === 'ask-git' ? [{ label: 'Deny', answer: 'Rejected', ghost: true }, { label: 'Allow once', answer: 'Allowed', primary: true }]
  : e.kind === 'ask-command' ? (e.choices?.length ? e.choices.map((c, i) => ({ label: c.label, answer: c.label, primary: i === 0, ghost: i > 0 })).reverse() : COMMAND_ANSWERS)
  : e.kind === 'ask-plan' ? PLAN_ANSWERS : [];
export const NOT_CONNECTED = 'Not connected yet: the engine has no route for this.';
const isAsk = (e: ChatEntry): e is Extract<ChatEntry, { answer: string | null }> => e.kind.startsWith('ask-');

const TOOL_ICON: Record<string, typeof FileText> = { Read: FileText, Search, Run: SquareTerminal, Edit: Pencil, Write: Pencil };

function CardFoot({ question, entry, onAnswer, policy }: { question: string; entry: Extract<ChatEntry, { answer: string | null }>; onAnswer: (id: string, a: string) => void; policy?: Policy | null }) {
  if (entry.answer) return null;
  return (
    <div className="c-card-foot">
      <span className="c-card-q">{question}</span>
      {answersFor(entry, policy).map((a) => (
        <Button variant={a.primary ? 'filled' : a.ghost ? 'subtle' : 'default'} key={a.label} type="button" aria-label={a.scope} data-tip={a.scope}
          onClick={() => onAnswer(entry.id, a.answer)}>
          {a.label}
        </Button>
      ))}
    </div>
  );
}

function Card({ label, icon, right, asking, children }: { label: string; icon: ReactNode; right: ReactNode; asking: boolean; children: ReactNode }) {
  return (
    <div className="c-card" role="group" aria-label={label} data-asking={asking ? 'true' : 'false'}>
      <div className="c-card-head">{icon}<span className="c-card-label">{label}</span><span className="c-card-right">{right}</span></div>
      {children}
    </div>
  );
}

export function Diff({ file }: { file: DiffFile }) {
  const tokens = useDiffHighlight(file);
  return (
    <div className="c-diff" role="table" aria-label={`Diff of ${file.path}`}>
      {file.lines.map((l, i) => (
        <div key={i} role="row" className={`c-diff-line c-diff-${l.kind}`} data-kind={l.kind}>
          <span role="cell" className="c-diff-n">{l.old ?? ''}</span>
          <span role="cell" className="c-diff-n">{l.new ?? ''}</span>
          <span role="cell" className="c-diff-sign">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '-' : ''}</span>
          <span role="cell" className="c-diff-text">{lineText(tokens?.[i], l.text)}</span>
        </div>
      ))}
    </div>
  );
}

function Entry({ e, onAnswer, policy, project }: { e: ChatEntry; onAnswer: (id: string, a: string) => void; policy?: Policy | null; project?: string }) {
  switch (e.kind) {
    case 'you':
      return <div className="c-message c-message-you"><span className="c-message-avatar" aria-hidden="true">Y</span><div className="c-message-content"><div className="c-message-name">You</div><div className="c-you">{e.text}{e.tag && <span className="c-chip c-chip-sm">{e.tag}</span>}</div></div></div>;
    case 'say':
      return <div className="c-message"><span className="c-message-avatar" aria-hidden="true">✳</span><div className="c-message-content"><div className="c-message-name">{e.by}</div>
        {e.steps && e.steps.length > 0 && <FoldedSteps steps={e.steps} />}
        {e.by === 'Tiller' ? <div className="c-say c-msg-body"><MessageMarkdown text={e.text} project={project} /></div>
          : !isToolPlaceholder(e.text) && <div className="c-msg-body"><ReplyText text={e.text} project={project} /></div>}
      </div></div>;
    case 'tool': {
      const Icon = TOOL_ICON[e.tool] ?? FileText;
      return (
        <div className="c-tool-wrap">
          <div className="c-tool" data-running={e.running ? 'true' : 'false'}>
            <span className="c-tool-ic">{e.running ? <span className="c-spin" aria-label="running" /> : <Icon size={12} aria-hidden="true" />}</span>
            <span className="c-tool-what"><b>{e.tool}</b> {e.target && <code>{e.target}</code>}</span>
            {e.failed ? <span className="c-tool-rt c-failed">failed</span> : e.meta && <span className="c-tool-rt">{e.meta}</span>}
          </div>
          {e.note && <p className="c-tool-note">{e.note}</p>}
        </div>
      );
    }
    case 'ask-edit': {
      const verb = e.file.status === 'added' ? 'Create' : e.file.status === 'deleted' ? 'Delete' : 'Edit';
      return (
        <Card label={`${verb} ${e.file.path}`} icon={<Pencil size={14} aria-hidden="true" />} asking={!e.answer}
          right={e.answer ?? <><span className="c-add">+{e.file.added}</span> <span className="c-rem">−{e.file.removed}</span></>}>
          <Diff file={e.file} />
          <CardFoot question="Apply this edit?" entry={e} onAnswer={onAnswer} policy={policy} />
        </Card>
      );
    }
    case 'ask-git':
      return <Card label={e.title} icon={<SquareTerminal size={14} aria-hidden="true" />} asking={!e.answer} right={e.answer ?? 'waiting on you'}>
        <div className="c-card-body"><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{e.details}</pre></div>
        <CardFoot question="Allow this action once?" entry={e} onAnswer={onAnswer} />
      </Card>;
    case 'ask-command':
      return (
        <Card label="Run a command" icon={<SquareTerminal size={14} aria-hidden="true" />} asking={!e.answer} right={e.answer ?? 'waiting on you'}>
          <div className="c-card-body"><code className="c-cmd">$ {e.command}</code><div className="c-meta">{e.why}</div></div>
          <CardFoot question="Allow this command?" entry={e} onAnswer={onAnswer} />
        </Card>
      );
    case 'ask-plan':
      return (
        <Card label={`Plan by ${e.by}`} icon={<ListChecks size={14} aria-hidden="true" />} asking={!e.answer} right={e.answer ?? 'waiting on you'}>
          <ol className="c-plan">{e.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          <CardFoot question="Start on this plan?" entry={e} onAnswer={onAnswer} />
        </Card>
      );
  }
}

/**
 * onSend (also steers while the agent runs), onQueue and onStop are given only when the engine has a route for them.
 * A missing one leaves its control disabled and labelled, never faked (engine request 9).
 */
/** What the engine reports about a turn still running (GET /api/chats/{id}/live, crates/server/src/lib.rs:511-530). */
export type LiveReply = { text: string | null; activity: string | null; streamProblem?: string | null;
  /** Opaque identity of the currently observed stoppable chat turn. */
  stopTurnId?: string | null;
  stopRequestId?: string | null;
  settledStopRequests?: string[];
  stopRun?: { runId: string; generation: string; turnId: string } | null;
  /** The current turn's steps, in order, when the engine reports them; absent from an engine without them. */
  steps?: TurnStep[] };

/** No event for this long and the row stops spinning and says so, with Stop and Retry (Elroy, 7 Dec). */
export const STALL_MS = 120_000;

/**
 * The agent row between Send and the reply: the working dots, the engine's activity text or "Thinking", the model and the
 * seconds waited (only when this window saw the message go); a reply streaming in shows its text with the dots at its end.
 */
export function useWaiting(conversation: Pick<Conversation, 'entries' | 'running' | 'initialRunActive'>, live: LiveReply | null | undefined) {
  const { entries, running, initialRunActive } = conversation;
  const [sent, setSent] = useState<{ at: number; base: number } | null>(null);
  const [lastEvent, setLastEvent] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const replied = sent ? entries.slice(sent.base).some((e) => e.kind !== 'you') : false;
  const waiting = !!initialRunActive || (sent ? !replied : running && entries[entries.length - 1]?.kind === 'you');
  useEffect(() => { if (sent && replied) setSent(null); }, [sent, replied]);
  useEffect(() => { const t = Date.now(); setLastEvent(t); setNow(t); }, [entries.length, live?.text, live?.activity, stepsKey(live?.steps), sent]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [waiting]);
  return {
    waiting, stalled: waiting && now - lastEvent >= STALL_MS,
    seconds: sent ? Math.max(0, Math.floor((now - sent.at) / 1_000)) : null,
    markSent: () => { const t = Date.now(); setSent({ at: t, base: entries.length }); },
  };
}

export function Working({ model, live, seconds, project }: { model?: string | null; live?: LiveReply | null; seconds: number | null; project?: string }) {
  const dots = <span className="c-typing" aria-hidden="true"><i /><i /><i /></span>;
  const steps = live?.steps ?? [];
  // With steps on screen they are the sign of life; the row then carries only the reply streaming in under them.
  return (<>
    {steps.length > 0 && <StepList steps={steps} />}
    {live?.streamProblem && <p className="c-meta" role="alert">{live.streamProblem}</p>}
    {(steps.length === 0 || live?.text) && (
      <div className={live?.text && !isToolPlaceholder(live.text) ? 'c-working c-message' : 'c-working'} role="status" aria-label="Agent working">
        {live?.text && !isToolPlaceholder(live.text)
          ? <><span className="c-message-avatar" aria-hidden="true">✳</span><div className="c-message-content"><div className="c-message-name">{model || 'Pi'}</div><div className="c-msg-body"><ReplyText text={live.text} project={project} streaming />{dots}</div></div></>
          : <p className="c-working-line">{dots}<span>{live?.activity || 'Thinking'}</span>
            {model && <span className="c-meta">· {model}</span>}{seconds != null && <span className="c-meta">· {seconds}s</span>}</p>}
      </div>
    )}
  </>);
}

/** A reply with no event for STALL_MS: says so, with Stop and Retry where the engine has them. */
export function Stalled({ model, onStop, onRetry, canChooseModel = false }: { model?: string | null; onStop?: () => void; onRetry?: () => void; canChooseModel?: boolean }) {
  return (
    <div className="c-working c-working-stall" role="alert">
      <p>No reply from {model || 'the agent'} for 2 minutes.</p>
      {canChooseModel && <p>Stop this attempt first if you want to retry it with another model.</p>}
      {onStop && <Button size="compact-sm" variant="default" onClick={() => onStop()}>Stop</Button>}
      {onRetry && <Button size="compact-sm" variant="default" onClick={() => onRetry()}>Retry</Button>}
    </div>
  );
}

export function ChatView({ conversation, modePending = null, onModeChange, onSend, onQueue, onStop, onStopSending, onRetry, onRetryWithModel, premiumModels = [], onContinueUnknown, onOpenHistory, onOpenSeparateChat, onOpenContext, live, onAnswer, draft, hasChanges = false, sendBlocked, modelControl }: {
  conversation: Conversation;
  /** The model menu of a chat of its own; without it the model is shown as a chip. */
  modelControl?: ReactNode;
  /** The engine's live report on the running turn: its activity text and the reply so far. */
  live?: LiveReply | null;
  /** Retries a stalled reply: POST /api/chats/{id}/reply action stop, then action retry on the chat's model (live-teams.ts onRetry). */
  onRetry?: () => void;
  onRetryWithModel?: (model: Model, identity: string) => Promise<void>;
  premiumModels?: Model[];
  onContinueUnknown?: (recovery: { chatId: string; dispatchId: string; imported?: boolean }) => void | Promise<void>;
  onOpenHistory?: () => void;
  onOpenSeparateChat?: () => void;
  onOpenContext?: () => void;
  /** Whether the task has measured changes; only then does the composer offer to ask about them. */
  hasChanges?: boolean;
  sendBlocked?: string;
  /** Optional owner-managed draft survives navigation between workspaces. */
  draft?: {
    text: string;
    setText: (text: string) => void;
    send?: DraftSendState;
    beginSend: BeginDraftSend;
    uncertain: boolean;
    confirmUncertain: () => void;
  };
  /** A permission asked of the engine and not yet reported back; the chip says so instead of claiming it. */
  modePending?: PermissionMode | null; onModeChange?: (m: PermissionMode) => void;
  onSend?: (text: string) => void | Promise<void>; onQueue?: (text: string) => void | Promise<void>; onStop?: () => void; onStopSending?: () => void; onAnswer: (id: string, answer: string) => void;
}) {
  const [localText, setLocalText] = useState('');
  const [escalationOpen, setEscalationOpen] = useState(false);
  const [escalationIdentity, setEscalationIdentity] = useState<string | null>(null);
  const [escalationModel, setEscalationModel] = useState<string | null>(null);
  const [escalationPending, setEscalationPending] = useState(false);
  const [escalationProblem, setEscalationProblem] = useState<string | null>(null);
  const eligibleRetryIdentity = conversation.unknownRecovery ? null : conversation.replyRetryEligible ? conversation.replyRetryIdentity : conversation.initialRetryEligible ? conversation.initialRetryIdentity : null;
  useEffect(() => { setEscalationOpen(false); setEscalationModel(null); setEscalationProblem(null); }, [eligibleRetryIdentity]);
  useEffect(() => { if (conversation.running || !eligibleRetryIdentity) setEscalationOpen(false); }, [conversation.running, eligibleRetryIdentity]);
  const [unknownChoice, setUnknownChoice] = useState<{ chatId: string; dispatchId: string; imported?: boolean } | null>(null);
  const [resolvingUnknown, setResolvingUnknown] = useState(false);
  useEffect(() => {
    setUnknownChoice(current => current && (current.chatId !== conversation.unknownRecovery?.chatId || current.dispatchId !== conversation.unknownRecovery?.dispatchId) ? null : current);
  }, [conversation.unknownRecovery?.chatId, conversation.unknownRecovery?.dispatchId]);
  const text = draft?.text ?? localText;
  const oversizedDraft = useMemo(() => messageExceedsLimit(text), [text]);
  const setText = draft?.setText ?? setLocalText;
  const [localSend, setLocalSend] = useState<DraftSendState>();
  const localSending = useRef(false);
  const [localUncertain, setLocalUncertain] = useState(false);
  const [stopBase, setStopBase] = useState<number | null>(null);
  const send = draft?.beginSend ? draft.send : localSend;
  const sending = !!send?.kind;
  const sendingTurn = send?.kind === 'turn';
  const notSent = send?.error;
  const uncertain = draft?.uncertain ?? localUncertain;
  const wait = useWaiting(conversation, live);
  const feedRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  // Starting a chat removes the focused Start button. Keep Escape available
  // without taking focus away from another control the user has chosen.
  useLayoutEffect(() => {
    if ((conversation.running || conversation.initialRunActive) && document.activeElement === document.body
      && !document.querySelector('[role="dialog"], [role="menu"]')) boxRef.current?.focus();
  }, [conversation.running, conversation.initialRunActive]);
  const policy = conversation.policy ?? null;
  // A chat of its own takes the three chat modes; a lane takes the lane modes.
  const modes: { value: PermissionMode; label: string }[] = policy?.chatId ? CHAT_MODES : PERMISSION_MODES;
  const label = (m: PermissionMode) => modes.find((x) => x.value === m)?.label ?? m;
  const canChange = !!policy && !!onModeChange && !modePending;
  const nextMode = () => {
    if (!canChange) return;
    const i = modes.findIndex((m) => m.value === policy.mode);
    onModeChange(modes[(i + 1) % modes.length].value);
  };

  // Pinned to the bottom while the turn streams, unless you have scrolled up to read; sending pins it again.
  const pinned = useRef(true);
  const onFeedScroll = () => { const f = feedRef.current; if (f) pinned.current = f.scrollHeight - f.scrollTop - f.clientHeight < 48; };
  const liveKey = stepsKey(live?.steps);
  const lastEntry = conversation.entries.at(-1);
  const savedReply = lastEntry?.kind === 'say' ? lastEntry.text : undefined;
  const scrollToLatest = useCallback(() => {
    const feed = feedRef.current;
    if (pinned.current && feed) feed.scrollTo?.({ top: feed.scrollHeight });
  }, []);
  useLayoutEffect(scrollToLatest, [scrollToLatest, conversation.entries.length, lastEntry?.id, savedReply,
    conversation.running, wait.waiting, wait.stalled, live?.text, liveKey]);
  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (!feed || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(feed);
    return () => observer.disconnect();
  }, [scrollToLatest]);

  // A card is answered only by a decision you click or focus: a bare Enter elsewhere never authorizes work (audit 4a4824d).

  // Move the submitted text out of the composer immediately so later typing is a new draft.
  const submit = async (to: ((t: string) => void | Promise<void>) | undefined) => {
    const value = text.trim();
    if (!value || !to || sending || oversizedDraft || sendBlocked || uncertain || conversation.unknownRecovery) return;
    const kind = to === onSend ? 'turn' : 'queued';
    if (!draft?.beginSend && localSending.current) return;
    const finish = draft?.beginSend ? draft.beginSend(kind, text) : (error?: string) => { localSending.current = false; setLocalSend(error === undefined ? undefined : { error }); };
    if (!finish) return;
    if (!draft?.beginSend) { localSending.current = true; setLocalSend({ kind }); setText(''); }
    let failure: string | undefined;
    try {
      await to(value);
      if (to === onSend) { wait.markSent(); pinned.current = true; }
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      if (!draft?.beginSend) { setLocalText((current) => restoreUnsentDraft(text, current)); setLocalUncertain(true); }
    } finally { finish(failure); }
  };
  const canQueue = !!onQueue && conversation.running;
  // While the live steps are on screen they stand for the running turn's tool rows, so each call shows once.
  const liveSteps = conversation.running && !!live?.steps?.length;
  const lastYou = conversation.entries.map((e) => e.kind).lastIndexOf('you');
  const visibleEntries = liveSteps ? conversation.entries.filter((e, i) => !(e.kind === 'tool' && i > lastYou)) : conversation.entries;
  const project = conversation.nativeSession?.projectId;
  // The streamed text stays on screen after the turn stops until the finished reply has arrived, so it is swapped in
  // place instead of vanishing and printing again (Elroy, 15 Dec). It belongs to the turn after the last message you sent.
  const streamed = useRef<{ base: number; text: string } | null>(null);
  if (live?.text && !isToolPlaceholder(live.text)) streamed.current = { base: lastYou, text: live.text };
  const repliedSince = (base: number) => conversation.entries.slice(base + 1).some((e) => e.kind !== 'you' && e.kind !== 'tool');
  if (streamed.current && (streamed.current.base !== lastYou || repliedSince(streamed.current.base))) streamed.current = null;
  const held = !conversation.running && !live?.text && streamed.current ? streamed.current.text : null;
  const stoppingText = stopBase === lastYou && !live?.text && streamed.current
    && (!live?.activity || live.activity.startsWith('Stopping')) ? streamed.current.text : null;
  const workingLive = stoppingText ? { ...live, activity: live?.activity ?? null, text: stoppingText } : live;
  const requestStop = onStop ? () => { setStopBase(lastYou); onStop(); } : undefined;

  return (
    <div className="c-chat">
      <div ref={feedRef} className="c-feed" role="log" aria-label="Conversation" onScroll={onFeedScroll}>
        <div className="c-col">
          {visibleEntries.map((e) => <Entry key={e.id} e={e} onAnswer={onAnswer} policy={policy} project={project} />)}
          {sendingTurn ? <Working model={conversation.model} live={{ text: null, activity: 'Sending' }} seconds={null} />
            : wait.stalled ? <Stalled model={conversation.model} onStop={requestStop} onRetry={onRetry} canChooseModel={!!onRetryWithModel && premiumModels.length > 0} />
            : (wait.waiting || liveSteps || (conversation.running && !!live?.text)) ? <Working model={conversation.model} live={workingLive} seconds={wait.seconds} project={project} />
            : held && <div className="c-working c-message" role="status" aria-label="Agent finishing"><span className="c-message-avatar" aria-hidden="true">✳</span><div className="c-message-content"><div className="c-message-name">{conversation.model || 'Pi'}</div><div className="c-msg-body"><ReplyText text={held} project={project} /></div></div></div>}
          {!conversation.running && conversation.replyRetryEligible && onRetry && <div className="c-working" role="status"><p>{conversation.replyRetryNotStarted ? 'The reply did not start.' : 'The reply stopped and local child work ended. External effects may already have occurred; inspect the work before retrying.'}</p><Button size="compact-sm" variant="default" onClick={() => onRetry()}>Retry reply</Button>{onRetryWithModel && premiumModels.length > 0 && eligibleRetryIdentity && <Button size="compact-sm" variant="default" onClick={() => { setEscalationIdentity(eligibleRetryIdentity); setEscalationOpen(true); }}>Try another model</Button>}</div>}
          {escalationOpen && onRetryWithModel && <div className="c-working" role="dialog" aria-label="Approve a different model">
            <p>The previous attempt did not complete. This retry sends the saved request, conversation, referenced files and images to the selected provider. It may read project files under this chat’s existing permissions and may use your allowance or incur charges. The change applies only to this retry; existing project changes are not undone.</p>
            <Select label="Provider and model" placeholder="Choose a model" searchable value={escalationModel} onChange={setEscalationModel} data={premiumModels.map((model) => ({value: JSON.stringify(model), label: `${model.provider === 'openai-codex' ? 'ChatGPT' : model.provider === 'claude-code-cli' ? 'Claude Code' : model.provider} · ${model.id}`}))} />
            {escalationProblem && <p role="alert">{escalationProblem}</p>}
            <Button variant="default" disabled={escalationPending} onClick={() => { setEscalationOpen(false); setEscalationModel(null); }}>Continue without changing</Button>
            <Button disabled={!escalationModel || escalationPending || !escalationIdentity || escalationIdentity !== eligibleRetryIdentity} onClick={() => {
              const selected = premiumModels.find((model) => JSON.stringify(model) === escalationModel);
              if (!selected || !escalationIdentity || escalationIdentity !== eligibleRetryIdentity) return;
              setEscalationPending(true); setEscalationProblem(null);
              void onRetryWithModel(selected, escalationIdentity).then(() => { setEscalationOpen(false); setEscalationModel(null); }, (error: unknown) => setEscalationProblem(error instanceof Error ? error.message : 'Could not start this retry.')).finally(() => setEscalationPending(false));
            }}>Approve and retry</Button>
          </div>}
          {!conversation.running && !conversation.replyRetryEligible && conversation.initialRetryEligible && onRetry && <div className="c-working" role="status"><p>{conversation.initialRetryReason === 'failed' ? 'The provider failed and local child work ended. External effects may already have occurred; inspect the work before retrying.' : conversation.initialRetryReason === 'interrupted' ? 'The reply was interrupted and local child work ended. External effects may already have occurred; inspect the work before retrying.' : 'The original request did not start.'} This sends the saved request as a chat message; the original run and its verification stay unchanged.</p><Button size="compact-sm" variant="default" onClick={() => onRetry()}>Retry in this chat</Button>{onRetryWithModel && premiumModels.length > 0 && eligibleRetryIdentity && <Button size="compact-sm" variant="default" onClick={() => { setEscalationIdentity(eligibleRetryIdentity); setEscalationOpen(true); }}>Try another model</Button>}</div>}
        </div>
      </div>
      <div className="c-composer">
        {conversation.unknownRecovery && onContinueUnknown && <div role="status" id="c-recovery-needed"><p>{conversation.unknownRecovery.imported ? 'This backup captured work that may still have been running. Tiller cannot verify what happened on the original system.' : 'The previous reply may be incomplete. Local work ended, but its outcome is unknown and it may have changed the project.'} You can write a draft while you check.</p><Button type="button" size="compact-sm" variant="default" disabled={resolvingUnknown} onClick={() => setUnknownChoice(conversation.unknownRecovery ?? null)}>Continue without replay</Button></div>}
        {unknownChoice && <div role="dialog" aria-modal="true" aria-label="Continue without replay"><p>{unknownChoice.imported ? 'Confirm that the original work has stopped before continuing. Check the project for changes; the result may still be unknown. Tiller will not replay the previous request. Other messages already queued may still run.' : 'The previous request will not be sent again. Check the project for changes before continuing. Other messages already queued may still run.'}</p><Button variant="default" disabled={resolvingUnknown} onClick={() => setUnknownChoice(null)}>Cancel</Button><Button disabled={resolvingUnknown} onClick={() => { setResolvingUnknown(true); void Promise.resolve(onContinueUnknown?.(unknownChoice)).then(() => setUnknownChoice(null)).catch(() => {}).finally(() => setResolvingUnknown(false)); }}>{unknownChoice.imported ? 'I checked; continue' : 'Continue'}</Button></div>}
        {conversation.mailRecovery && (conversation.mailRecovery.unknownAdmissions > 0 || (conversation.mailRecovery.pendingSettlements > 0 && conversation.mailRecovery.activeAdmissions === 0)) && <p className="c-meta" role="alert">{conversation.mailRecovery.unknownAdmissions > 0 ? 'Tiller has not yet confirmed a message delivery. If this does not clear, check this session’s history and the sender’s results. Tiller has not resent it.' : 'A message result is waiting for confirmation. Tiller will keep its saved receipt for recovery.'}</p>}
        {!!conversation.mailRecovery?.unknownAdmissions && onOpenHistory && <Button type="button" size="compact-sm" variant="default" onClick={onOpenHistory}>Open session history</Button>}
        {!!conversation.mailRecovery?.unknownAdmissions && onOpenSeparateChat && <div className="c-meta"><p>You can open the new chat composer without copying this session’s queued messages. Check any existing draft and folder choice; nothing starts until you send. Work from this session may still affect the same project.</p><Button type="button" size="compact-sm" variant="default" onClick={onOpenSeparateChat}>Open new chat composer</Button></div>}
        {!!conversation.mailRecovery?.unknownDeliveries?.length && <details className="c-meta"><summary>Delivery details</summary>{conversation.mailRecovery.unknownDeliveries.map(delivery => <p key={delivery.key}>Delivery: {delivery.key} · Source: {delivery.source ?? 'unavailable'}</p>)}</details>}
        {conversation.readError && <p className="c-meta" role="status" aria-label="Session read">This task could not be read just now: {conversation.readError}. Showing the last read.</p>}
        {sendBlocked && <p className="c-meta" role="status" id="c-send-blocked">{sendBlocked}</p>}
        {uncertain && <div className="c-meta" role="status"><p>A previous send may have arrived. Check the conversation before sending this draft.</p><Button type="button" size="compact-sm" variant="default" onClick={() => { if (draft) draft.confirmUncertain(); else { setLocalUncertain(false); setLocalSend(undefined); } }}>I've checked; allow sending</Button></div>}
        {oversizedDraft ? <p className="c-meta" role="alert">{MESSAGE_LIMIT_NOTICE}</p>
          : notSent && <p className="c-meta" role="alert">Delivery not confirmed: {notSent}. Check the conversation before resending; the text is back in your draft.</p>}
        <div className="c-cbox">
          <textarea ref={boxRef} aria-label="Message" value={text} rows={2}
            placeholder={!onSend ? 'Sending is not connected yet. You can answer the cards above.'
              : `${conversation.running ? 'Steer the agent, or queue a follow-up with Alt ↵' : hasChanges ? 'Follow up, or ask about the changes' : 'Follow up'}  ·  @ to add context`}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void submit(ev.altKey ? (canQueue ? onQueue : undefined) : onSend); }
              else if (ev.key === 'Tab' && ev.shiftKey && canChange) { ev.preventDefault(); nextMode(); }
              else if (ev.key === 'Escape' && sendingTurn && onStopSending) { ev.preventDefault(); onStopSending(); }
              else if (ev.key === 'Escape' && (conversation.running || conversation.initialRunActive) && requestStop) { requestStop(); }
            }} />
          <div className="c-crow">
            {policy && onModeChange ? (
              <button type="button" className="c-chip c-chip-mode" aria-label={`Permission mode for ${policy.lane}: ${label(policy.mode)}. Change`} disabled={!!modePending} onClick={nextMode}>
                <span className={`c-dot c-dot-${modePending ?? policy.mode}`} aria-hidden="true" />{modePending ? `Changing to ${label(modePending)}…` : label(policy.mode)}
              </button>
            ) : policy ? <span className="c-chip c-chip-mode">{label(policy.mode)}</span> : null}
            {modelControl ?? (conversation.model && <span className="c-chip">{conversation.model}</span>)}
            {onSend && (
              // prototype "@ Context": starts a mention in the message, as typing @ does.
              <button type="button" className="c-chip c-chip-mode" aria-label="Add context with @"
                onClick={() => { setText(`${text}${text && !text.endsWith(' ') ? ' ' : ''}@`); boxRef.current?.focus(); }}>@ Context</button>
            )}
            <span className="c-crow-fill" />
            {conversation.contextPercent != null && (onOpenContext ? (
              <button type="button" className="c-chip c-chip-mode" aria-label={`Context ${conversation.contextPercent}% used. Open context and compaction`} onClick={onOpenContext}>
                <RingProgress size={18} thickness={2.5} roundCaps aria-hidden="true"
                  sections={[{ value: Math.min(100, Math.max(0, conversation.contextPercent)), color: 'teal' }]} rootColor="var(--line-strong)" />
              </button>
            ) : <RingProgress size={18} thickness={2.5} roundCaps role="img" aria-label={`${conversation.contextPercent}% of context used`}
              sections={[{ value: Math.min(100, Math.max(0, conversation.contextPercent)), color: 'teal' }]} rootColor="var(--line-strong)" />)}
            <button type="button" className="c-send" aria-label="Send" disabled={!onSend || sending || oversizedDraft || !!sendBlocked || uncertain || !!conversation.unknownRecovery} aria-describedby={sendBlocked ? 'c-send-blocked' : conversation.unknownRecovery && onContinueUnknown ? 'c-recovery-needed' : onSend ? undefined : 'c-send-why'} data-tip={onSend ? undefined : NOT_CONNECTED}
              onClick={() => { void submit(onSend); boxRef.current?.focus(); }}><ArrowUp size={16} aria-hidden="true" /></button>
            {!onSend && <span id="c-send-why" className="c-sr">{NOT_CONNECTED}</span>}
          </div>
        </div>
        <div className="c-hints" role="note" aria-label="Composer keys">
          {([['↵', 'send', !!onSend && !sendBlocked && !conversation.unknownRecovery], ['Alt ↵', 'queue', !!onQueue && !sendBlocked && !conversation.unknownRecovery], ['Shift Tab', 'mode', !!policy && !!onModeChange], ['Esc', 'stop', !!onStop]] as const).filter(([, word]) => word !== 'stop' || conversation.running || conversation.initialRunActive).map(([k, word, ok]) => (
            // Stop is offered only while the agent runs (sweep T5): a stopped task had "Esc stop" under its box.
            // While the agent runs, the Esc hint is also the pointer's way to stop it (the prototype has no other Stop control).
            word === 'stop' && ok && (conversation.running || conversation.initialRunActive) ? (
              <span key={word}><button type="button" className="c-hint-btn" aria-label="Stop the agent (Esc)" onClick={() => onStop?.()}><Kbd>{k}</Kbd> {word}</button></span>
            ) : (
            <span key={word} data-unavailable={ok ? 'false' : 'true'} data-tip={ok ? undefined : NOT_CONNECTED}><Kbd>{k}</Kbd> {word}{!ok && <span className="c-sr"> (not connected yet)</span>}</span>
            )
          ))}
          {conversation.contextPercent != null && <span className="c-hints-right c-hints-keep">{conversation.contextPercent}% of context used</span>}
        </div>
      </div>
    </div>
  );
}


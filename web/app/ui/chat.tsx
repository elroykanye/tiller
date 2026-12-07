'use client';
// The Calm conversation (DESIGN.md: cards, composer, removed lines as a neutral wash). Prompt cards that wait on you carry
// the orange halo until answered; answering replaces the buttons with the answer in words.
import { useDiffHighlight, lineText } from './diff-highlight';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, FileText, ListChecks, Pencil, Search, SquareTerminal } from 'lucide-react';
import { PERMISSION_MODES, type ChatEntry, type Conversation, type DiffFile, type PermissionMode, type Policy } from './conversation';
import { CHAT_MODES } from './chats-home';
import { RingProgress, Button } from '@mantine/core';
import { Kbd } from './frame-parts';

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

function Entry({ e, onAnswer, policy }: { e: ChatEntry; onAnswer: (id: string, a: string) => void; policy?: Policy | null }) {
  switch (e.kind) {
    case 'you':
      return <div className="c-you">{e.text}{e.tag && <span className="c-chip c-chip-sm">{e.tag}</span>}</div>;
    case 'say':
      return <div className="c-say"><p>{e.text}</p></div>;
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
export function ChatView({ conversation, modePending = null, onModeChange, onSend, onQueue, onStop, onAnswer, draft, hasChanges = false }: {
  conversation: Conversation;
  /** Whether the task has measured changes; only then does the composer offer to ask about them. */
  hasChanges?: boolean;
  /** Optional owner-managed draft survives navigation between workspaces. */
  draft?: { text: string; setText: (text: string) => void; clearIfUnchanged?: (text: string) => void };
  /** A permission asked of the engine and not yet reported back; the chip says so instead of claiming it. */
  modePending?: PermissionMode | null; onModeChange?: (m: PermissionMode) => void;
  onSend?: (text: string) => void | Promise<void>; onQueue?: (text: string) => void | Promise<void>; onStop?: () => void; onAnswer: (id: string, answer: string) => void;
}) {
  const [localText, setLocalText] = useState('');
  const text = draft?.text ?? localText;
  const setText = draft?.setText ?? setLocalText;
  const [sending, setSending] = useState(false);
  const [notSent, setNotSent] = useState<string | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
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

  useEffect(() => { feedRef.current?.scrollTo?.({ top: feedRef.current.scrollHeight }); }, [conversation.entries.length]);

  // A card is answered only by a decision you click or focus: a bare Enter elsewhere never authorizes work (audit 4a4824d).

  // The text stays until the engine accepted it; a rejection keeps it and says why beside the composer (audit #9).
  const submit = async (to: ((t: string) => void | Promise<void>) | undefined) => {
    const value = text.trim();
    if (!value || !to || sending) return;
    setSending(true); setNotSent(null);
    try {
      await to(value);
      if (draft?.clearIfUnchanged) draft.clearIfUnchanged(text);
      else if (!draft) setLocalText((current) => current === text ? '' : current);
      else setText('');
    } catch (err) {
      setNotSent(err instanceof Error ? err.message : String(err));
    } finally { setSending(false); }
  };
  const canQueue = !!onQueue && conversation.running;

  return (
    <div className="c-chat">
      <div ref={feedRef} className="c-feed" role="log" aria-label="Conversation">
        <div className="c-col">{conversation.entries.map((e) => <Entry key={e.id} e={e} onAnswer={onAnswer} policy={policy} />)}</div>
      </div>
      <div className="c-composer">
        {conversation.readError && <p className="c-meta" role="status" aria-label="Session read">This task could not be read just now: {conversation.readError}. Showing the last read.</p>}
        {notSent && <p className="c-meta" role="alert">Not sent: {notSent}. Press Send to try again.</p>}
        <div className="c-cbox">
          <textarea ref={boxRef} aria-label="Message" value={text} rows={2}
            placeholder={!onSend ? 'Sending is not connected yet. You can answer the cards above.'
              : `${conversation.running ? 'Steer the agent, or queue a follow-up with Alt ↵' : hasChanges ? 'Follow up, or ask about the changes' : 'Follow up'}  ·  @ to add context`}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); void submit(ev.altKey ? (canQueue ? onQueue : undefined) : onSend); }
              else if (ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); nextMode(); }
              else if (ev.key === 'Escape' && conversation.running && onStop) { onStop(); }
            }} />
          <div className="c-crow">
            {policy && onModeChange ? (
              <button type="button" className="c-chip c-chip-mode" aria-label={`Permission mode for ${policy.lane}: ${label(policy.mode)}. Change`} disabled={!!modePending} onClick={nextMode}>
                <span className={`c-dot c-dot-${modePending ?? policy.mode}`} aria-hidden="true" />{modePending ? `Changing to ${label(modePending)}…` : label(policy.mode)}
              </button>
            ) : policy ? <span className="c-chip c-chip-mode">{label(policy.mode)}</span> : null}
            {conversation.model && <span className="c-chip">{conversation.model}</span>}
            {onSend && (
              // prototype "@ Context": starts a mention in the message, as typing @ does.
              <button type="button" className="c-chip c-chip-mode" aria-label="Add context with @"
                onClick={() => { setText(`${text}${text && !text.endsWith(' ') ? ' ' : ''}@`); boxRef.current?.focus(); }}>@ Context</button>
            )}
            <span className="c-crow-fill" />
            {conversation.contextPercent != null && (
              <RingProgress size={18} thickness={2.5} roundCaps role="img" aria-label={`${conversation.contextPercent}% of context used`}
                sections={[{ value: Math.min(100, Math.max(0, conversation.contextPercent)), color: 'teal' }]} rootColor="var(--line-strong)" />
            )}
            <button type="button" className="c-send" aria-label="Send" disabled={!onSend || sending} aria-describedby={onSend ? undefined : 'c-send-why'} data-tip={onSend ? undefined : NOT_CONNECTED}
              onClick={() => void submit(onSend)}><ArrowUp size={16} aria-hidden="true" /></button>
            {!onSend && <span id="c-send-why" className="c-sr">{NOT_CONNECTED}</span>}
          </div>
        </div>
        <div className="c-hints" role="note" aria-label="Composer keys">
          {([['↵', 'send', !!onSend], ['Alt ↵', 'queue', !!onQueue], ['Shift Tab', 'mode', !!policy && !!onModeChange], ['Esc', 'stop', !!onStop]] as const).map(([k, word, ok]) => (
            // While the agent runs, the Esc hint is also the pointer's way to stop it (the prototype has no other Stop control).
            word === 'stop' && ok && conversation.running ? (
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


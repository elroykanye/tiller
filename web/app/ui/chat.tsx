'use client';
// The Calm conversation (DESIGN.md: cards, composer, removed lines as a neutral wash). Prompt cards that wait on you carry
// the orange halo until answered; answering replaces the buttons with the answer in words.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, FileText, ListChecks, Pencil, Search, SquareTerminal } from 'lucide-react';
import { PERMISSION_MODES, type ChatEntry, type Conversation, type DiffFile, type PermissionMode } from './conversation';
import { Kbd } from './frame-parts';

type Answer = { label: string; answer: string; primary?: boolean; ghost?: boolean };
const EDIT_ANSWERS: Answer[] = [
  { label: 'Reject', answer: 'Rejected', ghost: true },
  { label: 'Allow all edits', answer: 'Allowed, and edits allowed for this task' },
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
const answersFor = (e: ChatEntry): Answer[] =>
  e.kind === 'ask-edit' ? EDIT_ANSWERS
  : e.kind === 'ask-command' ? (e.choices?.length ? e.choices.map((c, i) => ({ label: c.label, answer: c.label, primary: i === 0, ghost: i > 0 })).reverse() : COMMAND_ANSWERS)
  : e.kind === 'ask-plan' ? PLAN_ANSWERS : [];
export const NOT_CONNECTED = 'Not connected yet: the engine has no route for this.';
const isAsk = (e: ChatEntry): e is Extract<ChatEntry, { answer: string | null }> => e.kind.startsWith('ask-');

const TOOL_ICON: Record<string, typeof FileText> = { Read: FileText, Search, Run: SquareTerminal, Edit: Pencil, Write: Pencil };

function CardFoot({ question, entry, onAnswer }: { question: string; entry: Extract<ChatEntry, { answer: string | null }>; onAnswer: (id: string, a: string) => void }) {
  if (entry.answer) return null;
  return (
    <div className="c-card-foot">
      <span className="c-card-q">{question}</span>
      {answersFor(entry).map((a) => (
        <button key={a.label} type="button" className={`c-btn${a.primary ? ' c-btn-primary' : ''}${a.ghost ? ' c-btn-ghost' : ''}`} onClick={() => onAnswer(entry.id, a.answer)}>
          {a.label}{a.primary && <> <Kbd>↵</Kbd></>}
        </button>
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
  return (
    <div className="c-diff" role="table" aria-label={`Diff of ${file.path}`}>
      {file.lines.map((l, i) => (
        <div key={i} role="row" className={`c-diff-line c-diff-${l.kind}`} data-kind={l.kind}>
          <span role="cell" className="c-diff-n">{l.old ?? ''}</span>
          <span role="cell" className="c-diff-n">{l.new ?? ''}</span>
          <span role="cell" className="c-diff-sign">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '-' : ''}</span>
          <span role="cell" className="c-diff-text">{l.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

function Entry({ e, onAnswer }: { e: ChatEntry; onAnswer: (id: string, a: string) => void }) {
  switch (e.kind) {
    case 'you':
      return <div className="c-you">{e.text}{e.tag && <span className="c-chip c-chip-sm">{e.tag}</span>}</div>;
    case 'say':
      return <div className="c-say"><p>{e.text}</p></div>;
    case 'tool': {
      const Icon = TOOL_ICON[e.tool] ?? FileText;
      return (
        <div className="c-tool" data-running={e.running ? 'true' : 'false'}>
          <span className="c-tool-ic">{e.running ? <span className="c-spin" aria-label="running" /> : <Icon size={13} aria-hidden="true" />}</span>
          <span><b>{e.tool}</b> {e.target && <code>{e.target}</code>}</span>
          {e.failed && <span className="c-tool-rt c-failed">failed</span>}
        </div>
      );
    }
    case 'ask-edit': {
      const verb = e.file.status === 'added' ? 'Create' : e.file.status === 'deleted' ? 'Delete' : 'Edit';
      return (
        <Card label={`${verb} ${e.file.path}`} icon={<Pencil size={14} aria-hidden="true" />} asking={!e.answer}
          right={e.answer ?? <><span className="c-add">+{e.file.added}</span> <span className="c-rem">−{e.file.removed}</span></>}>
          <Diff file={e.file} />
          <CardFoot question="Apply this edit?" entry={e} onAnswer={onAnswer} />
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
export function ChatView({ conversation, model, mode, onModeChange, onSend, onQueue, onStop, onAnswer }: {
  conversation: Conversation; model: string; mode: PermissionMode; onModeChange: (m: PermissionMode) => void;
  onSend?: (text: string) => void; onQueue?: (text: string) => void; onStop?: () => void; onAnswer: (id: string, answer: string) => void;
}) {
  const [text, setText] = useState('');
  const feedRef = useRef<HTMLDivElement>(null);
  const waiting = conversation.entries.find((e) => isAsk(e) && !e.answer);
  const modeLabel = PERMISSION_MODES.find((m) => m.value === mode)?.label ?? mode;
  const nextMode = () => {
    const i = PERMISSION_MODES.findIndex((m) => m.value === mode);
    onModeChange(PERMISSION_MODES[(i + 1) % PERMISSION_MODES.length].value);
  };

  useEffect(() => { feedRef.current?.scrollTo?.({ top: feedRef.current.scrollHeight }); }, [conversation.entries.length]);

  // Enter, when you are not typing anywhere, gives the waiting card its primary answer (the prototype's flow).
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Enter' || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
      const el = document.activeElement;
      const typing = el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName));
      if (typing || !waiting || !isAsk(waiting)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const primary = answersFor(waiting).find((a) => a.primary);
      if (primary) { ev.preventDefault(); onAnswer(waiting.id, primary.answer); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [waiting, onAnswer]);

  const submit = (to: ((t: string) => void) | undefined) => {
    const value = text.trim();
    if (!value || !to) return;
    to(value);
    setText('');
  };
  const canQueue = !!onQueue && conversation.running;

  return (
    <div className="c-chat">
      <div ref={feedRef} className="c-feed" role="log" aria-label="Conversation">
        <div className="c-col">{conversation.entries.map((e) => <Entry key={e.id} e={e} onAnswer={onAnswer} />)}</div>
      </div>
      <div className="c-composer">
        <div className="c-cbox">
          <textarea aria-label="Message" value={text} rows={2}
            placeholder={!onSend ? 'Sending is not connected yet. You can answer the cards above.'
              : `${conversation.running ? 'Steer the agent, or queue a follow-up with Alt ↵' : 'Follow up, or ask about the changes'}  ·  @ to add context`}
            onChange={(ev) => setText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); submit(ev.altKey ? (canQueue ? onQueue : undefined) : onSend); }
              else if (ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); nextMode(); }
              else if (ev.key === 'Escape' && conversation.running && onStop) { onStop(); }
            }} />
          <div className="c-crow">
            <button type="button" className="c-chip c-chip-mode" aria-label={`Permission mode: ${modeLabel}. Change`} onClick={nextMode}>
              <span className={`c-dot c-dot-${mode}`} aria-hidden="true" />{modeLabel}
            </button>
            <span className="c-chip">{model}</span>
            <span className="c-crow-fill" />
            <button type="button" className="c-send" aria-label="Send" disabled={!onSend} aria-describedby={onSend ? undefined : 'c-send-why'} data-tip={onSend ? undefined : NOT_CONNECTED}
              onClick={() => submit(onSend)}><ArrowUp size={16} aria-hidden="true" /></button>
            {!onSend && <span id="c-send-why" className="c-sr">{NOT_CONNECTED}</span>}
          </div>
        </div>
        <div className="c-hints" role="note" aria-label="Composer keys">
          {([['↵', 'send', !!onSend], ['Alt ↵', 'queue', !!onQueue], ['Shift Tab', 'mode', true], ['Esc', 'stop', !!onStop]] as const).map(([k, word, ok]) => (
            <span key={word} data-unavailable={ok ? 'false' : 'true'} data-tip={ok ? undefined : NOT_CONNECTED}><Kbd>{k}</Kbd> {word}{!ok && <span className="c-sr"> (not connected yet)</span>}</span>
          ))}
          {conversation.contextPercent != null && <span className="c-hints-right">{conversation.contextPercent}% of context used</span>}
        </div>
      </div>
    </div>
  );
}


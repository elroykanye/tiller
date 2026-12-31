'use client';
// The agent's work in a turn, shown as it happens (Elroy via Manager, 8 Dec: "like Pi in the terminal and the Claude Code
// extension"): thinking as muted text that grows, each tool as a row with its name, what it ran on, a spinner, tick or cross
// and the seconds taken, opening to its output. A finished turn folds them into one line that opens them again.
// Shown on this machine only (TILLER-SPEC amendment): nothing here is written to the activity ledger or synced.
import { useEffect, useState } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import { MessageMarkdown } from './message-markdown';

/** One step of a turn as the engine reports it (GET /api/chats/{id}/live "steps"; a saved message's "steps"). */
export type TurnStep = {
  id: string; kind: 'thinking' | 'tool'; text?: string | null; tool?: string | null; summary?: string | null;
  status?: 'running' | 'ok' | 'error' | null; output?: string | null; truncated?: boolean | null;
  startedAt?: string | number | null; endedAt?: string | number | null;
};

// Pi's tool names as the conversation names them (the same words on a lane's tool rows and on a turn's steps).
const TOOL_NAMES: Record<string, string> = {
  read: 'Read', grep: 'Search', find: 'Search', glob: 'Search', ls: 'List', bash: 'Run', edit: 'Edit', write: 'Write', script_run: 'Run script',
};
/** Pi calls a connector's tool mcp__<server>__<tool>; a person reads "server · tool" (walk, 17 Dec). Null for any other tool. */
export const connectorTool = (tool: string) => { const m = /^mcp__(.+?)__(.+)$/.exec(tool); return m && `${m[1]} · ${m[2]}`; };
export const toolName = (tool: string) => TOOL_NAMES[tool.toLowerCase()] ?? connectorTool(tool) ?? tool.charAt(0).toUpperCase() + tool.slice(1);

// Pi's answer to a call for a tool the session was never given (a chat without a folder has none, by design): not work
// the agent did, so it shows no row (Manager, 8 Dec). A real failure of a tool the chat has keeps its row.
const NEVER_HAD = /^Tool \S+ not found\s*$/;

/** The steps the engine sent, in its order; anything not shaped as a step is left out rather than guessed at. */
export function readSteps(raw: unknown): TurnStep[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((s): s is TurnStep => !!s && typeof s === 'object' && typeof (s as TurnStep).id === 'string'
    && ((s as TurnStep).kind === 'thinking' || (s as TurnStep).kind === 'tool'))
    .filter((s) => !(s.kind === 'tool' && s.status === 'error' && NEVER_HAD.test(s.output ?? '')));
}

const at = (t: string | number | null | undefined): number | null => {
  if (t == null || t === '') return null;
  const ms = typeof t === 'number' ? t : Date.parse(t);
  return Number.isFinite(ms) ? ms : null;
};
/** Whole seconds between two reported times; null when either was not reported. */
const seconds = (from: number | null, to: number | null) => from == null || to == null ? null : Math.max(0, Math.round((to - from) / 1_000));
const isReadOnlyCommandFailure = (s: TurnStep) => s.tool?.toLowerCase() === 'bash' && s.status === 'error'
  && /read-only file system/i.test(s.output ?? '');
const isStaleEditFailure = (s: TurnStep) => ['write', 'edit'].includes(s.tool?.toLowerCase() ?? '') && s.status === 'error'
  && /The file changed during review\. Request approval again\./i.test(s.output ?? '');

/** The folded line: how long the turn worked, from its first step's start to its last step's end, and its tool count. */
export function foldSummary(steps: TurnStep[]): string {
  const starts = steps.map((s) => at(s.startedAt)).filter((n): n is number => n != null);
  const ends = steps.map((s) => at(s.endedAt)).filter((n): n is number => n != null);
  const span = starts.length && ends.length ? seconds(Math.min(...starts), Math.max(...ends)) : null;
  const thought = steps.some((s) => s.kind === 'thinking');
  const tools = steps.filter((s) => s.kind === 'tool').length;
  const failed = steps.filter((s) => s.kind === 'tool' && s.status === 'error').length;
  return [
    span != null ? `${thought ? 'Thought' : 'Worked'} for ${span} s` : thought ? 'Thought' : null,
    tools ? `${tools} ${tools === 1 ? 'tool' : 'tools'}` : null,
    failed ? `${failed} failed` : null,
  ].filter(Boolean).join(' · ');
}

function ToolStep({ s, now }: { s: TurnStep; now: number }) {
  const [open, setOpen] = useState(false);
  const took = seconds(at(s.startedAt), s.status === 'running' ? now : at(s.endedAt));
  const readOnlyProject = isReadOnlyCommandFailure(s);
  const icon = s.status === 'running' ? <span className="c-spin" aria-label="running" />
    : s.status === 'error' ? <X size={12} aria-label="failed" className="c-failed" /> : <Check size={12} aria-label="done" />;
  const head = (<>
    <span className="c-tool-ic">{icon}</span>
    <span className="c-tool-what"><b>{s.tool ? toolName(s.tool) : 'Tool'}</b> {s.summary && <code>{s.summary}</code>}</span>
    {took != null && <span className="c-tool-rt">{took} s</span>}
  </>);
  if (!s.output) return <li className="c-step"><div className="c-tool" data-running={s.status === 'running' ? 'true' : 'false'}>{head}</div></li>;
  return (
    <li className="c-step">
      <button type="button" className="c-tool c-step-row" aria-expanded={open} data-running={s.status === 'running' ? 'true' : 'false'} onClick={() => setOpen(!open)}>
        {head}<ChevronRight size={12} aria-hidden="true" className="c-step-chev" />
      </button>
      {readOnlyProject && <p className="c-meta">Project commands run with a read-only view of the project. Pi can use its file-editing tools for persistent changes; configured scripts can request approval.</p>}
      {isStaleEditFailure(s) && <p className="c-meta">The file changed while you were reviewing it. Your newer changes were kept; ask Pi to propose the edit again.</p>}
      {open && (<div className="c-step-out">
        {s.truncated && <p className="c-meta">Earlier output not shown</p>}
        <pre>{s.output}</pre>
      </div>)}
    </li>
  );
}

/** The steps in order; a running tool's seconds count up from its start. */
export function StepList({ steps }: { steps: TurnStep[] }) {
  const running = steps.some((s) => s.status === 'running');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);
  return (
    <ol className="c-steps" aria-label="Agent steps">
      {steps.map((s) => s.kind === 'thinking'
        ? <li key={s.id} className="c-step"><div className="c-step-think"><MessageMarkdown text={s.text ?? ''} /></div></li>
        : <ToolStep key={s.id} s={s} now={now} />)}
    </ol>
  );
}

/** A finished turn's steps as one line ("Thought for 12 s · 6 tools") that opens them. */
export function FoldedSteps({ steps }: { steps: TurnStep[] }) {
  const [open, setOpen] = useState(() => steps.some((step) => isReadOnlyCommandFailure(step) || isStaleEditFailure(step)));
  return (
    <div className="c-steps-fold">
      <button type="button" className="c-steps-sum" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} aria-hidden="true" className="c-step-chev" />{foldSummary(steps)}
      </button>
      {open && <StepList steps={steps} />}
    </div>
  );
}

/** A short key that changes whenever a step is added, changes state or grows, for effects that follow the stream. */
export const stepsKey = (steps: TurnStep[] | null | undefined) =>
  (steps ?? []).map((s) => `${s.id}:${s.status ?? ''}:${s.text?.length ?? 0}:${s.output?.length ?? 0}`).join('|');

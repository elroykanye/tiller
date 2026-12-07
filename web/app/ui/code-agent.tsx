'use client';
// Code phase 2 (TILLER-FULL-BUILD-PLAN 3.6).
// - CodeAgentEdits: each edit the agent is still waiting on, shown in Code with Accept, Reject and Ask about this. The
//   answers are the ones the chat's edit card sends; the engine takes one answer per edit, so an edit is accepted or
//   rejected whole, and the bar says which edit of how many it is.
// - CodeBottomPane: Terminal (a real shell in the project folder), Problems, Tasks and Agent log. The log is the task's own
//   tool calls as the engine reported them. Problems and Tasks need the engine to run the project's checks and list its
//   scripts, which it does not do yet, so they say why and show no count.
import { useState, type KeyboardEvent } from 'react';
import { Button } from '@mantine/core';
import type { ChatEntry, DiffFile } from './conversation';
import dynamic from 'next/dynamic';

type PendingEdit = Extract<ChatEntry, { kind: 'ask-edit' }>;

/** The changed lines of an edit as a small diff, with the new-side line range they cover. */
function changed(file: DiffFile) {
  const lines = file.lines.filter((l) => l.kind !== 'context');
  const text = lines.map((l) => `${l.kind === 'added' ? '+' : '-'}${l.text}`).join('\n');
  const numbers = lines.map((l) => l.new ?? l.old).filter((n): n is number => n != null);
  return { text, from: numbers.length ? Math.min(...numbers) : 1, to: numbers.length ? Math.max(...numbers) : 1 };
}

export function CodeAgentEdits({ entries, onAnswer, onAsk }: {
  entries: ChatEntry[];
  onAnswer: (id: string, answer: string) => void;
  /** Sends a question about the edit to the task, with its changed lines as context. */
  onAsk: (path: string, text: string, fromLine: number, toLine: number) => void;
}) {
  const pending = entries.filter((e): e is PendingEdit => e.kind === 'ask-edit' && e.answer === null);
  if (!pending.length) return null;
  return (
    // A section, not a div: the Code body stretches its div children (one per project), and this bar keeps its own height.
    <section className="c-agent-edits" aria-label="Agent edits">
      {pending.map((e, i) => (
        <div key={e.id} role="group" aria-label={`Agent edit ${e.file.path}`} className="c-agent-edit">
          <span className="c-agent-edit-what"><b>Agent edit</b> <code>{e.file.path}</code>
            <span className="c-meta"> · Edit {i + 1} of {pending.length} · +{e.file.added} −{e.file.removed}</span></span>
          <span className="c-crow-fill" />
          <Button variant="subtle" size="compact-sm" type="button" onClick={() => { const c = changed(e.file); onAsk(e.file.path, c.text, c.from, c.to); }}>Ask about this</Button>
          <Button variant="default" size="compact-sm" type="button" onClick={() => onAnswer(e.id, 'Rejected')}>Reject</Button>
          <Button variant="filled" size="compact-sm" type="button" onClick={() => onAnswer(e.id, 'Allowed')}>Accept</Button>
        </div>
      ))}
    </section>
  );
}

// The bottom pane's Terminal is the real shell (Elroy, 7 Dec: "an actual terminal, not a place to run shit"); xterm needs the
// browser, so it loads on the client.
const InteractiveTerminal = dynamic(() => import('./interactive-terminal').then((m) => m.InteractiveTerminal), { ssr: false, loading: () => <p className="c-meta">Opening terminal…</p> });
const TABS = ['Terminal', 'Problems', 'Tasks', 'Agent log'] as const;
type PaneTab = (typeof TABS)[number];

export function CodeBottomPane({ project, entries }: { project: string; entries: ChatEntry[] }) {
  const [tab, setTab] = useState<PaneTab>('Terminal');
  const tools = entries.filter((e): e is Extract<ChatEntry, { kind: 'tool' }> => e.kind === 'tool');
  const step = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    setTab(TABS[(TABS.indexOf(tab) + d + TABS.length) % TABS.length]);
  };
  const id = (t: PaneTab) => `c-bpane-${t.replace(/\s+/g, '-').toLowerCase()}`;
  return (
    <section className="c-bpane" aria-label="Bottom pane">
      <div role="tablist" aria-label="Bottom pane" className="c-bpane-tabs" onKeyDown={step}>
        {TABS.map((t) => (
          <button key={t} type="button" role="tab" id={`${id(t)}-tab`} aria-controls={id(t)} aria-selected={tab === t} tabIndex={tab === t ? 0 : -1}
            className="c-bpane-tab" onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      <div role="tabpanel" id={id(tab)} aria-labelledby={`${id(tab)}-tab`} className="c-bpane-body">
        {tab === 'Terminal' && <InteractiveTerminal key={project} project={project} />}
        {tab === 'Problems' && (<>
          <p id="c-bpane-problems-why" className="c-meta">Problems come from the project&apos;s own checks run on save, such as cargo check, vitest or eslint. The engine does not run the project&apos;s checks on save yet, so none are listed.</p>
          <Button variant="default" size="compact-sm" type="button" disabled aria-describedby="c-bpane-problems-why">Fix all with agent</Button>
        </>)}
        {tab === 'Tasks' && <p className="c-meta">The project&apos;s scripts (build, test, lint) will be listed here to run. The engine does not list the project&apos;s scripts yet.</p>}
        {tab === 'Agent log' && (tools.length === 0 ? <p className="c-meta">The agent has not run a tool in this task yet.</p> : (
          <ul className="c-bpane-log" aria-label="Agent log">
            {tools.map((t) => (
              <li key={t.id} data-failed={t.failed ? 'true' : undefined}>
                <code>{t.tool} {t.target}</code>
                {t.running ? <span className="c-meta"> · running</span> : t.failed ? <span className="c-meta c-bpane-fail"> · failed{t.note ? `: ${t.note}` : ''}</span> : t.meta ? <span className="c-meta"> · {t.meta}</span> : null}
              </li>
            ))}
          </ul>
        ))}
      </div>
    </section>
  );
}

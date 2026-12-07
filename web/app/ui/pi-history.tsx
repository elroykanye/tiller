'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { MessageMarkdown } from './message-markdown';
import { Button } from '@mantine/core';

type Row = { id: string; parent?: string | null; kind: string; role?: string; label?: string | null; when?: string; text?: string; model?: string };
type Tree = { rows: Row[]; count: number; truncated: boolean; leaf?: string | null; compaction?: { summary: string; tokens_before?: number; retained_count: number; retained_offset: number; retained: { id: string; speaker?: string; role: string; text?: string }[] } | null };
export function PiHistory({ chat, project, nativeSession, onFork, requireNativeFork = false }: { chat?: string; project?: string; nativeSession?: { projectId: string; sessionId: string }; onFork?: (session: string) => void; requireNativeFork?: boolean }) {
  const [tree, setTree] = useState<Tree | null>(null);
  const [round, setRound] = useState(0);
  const [retainedOffset, setRetainedOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [instructions, setInstructions] = useState('');
  const historyPath = nativeSession ? `v1/projects/${encodeURIComponent(nativeSession.projectId)}/sessions/${encodeURIComponent(nativeSession.sessionId)}/history` : `chats/${encodeURIComponent(chat ?? '')}/context/history`;
  useEffect(() => {
    let active = true;
    setTree(null); setError(null);
    void request<Tree>(historyPath, { action: 'tree', retained_offset: retainedOffset })
      .then((value) => { if (active) setTree(value); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [historyPath, round, retainedOffset]);
  const act = async (body: object, fork = false) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const result = await request<{ chat?: { id: string; reply_session?: string } }>(historyPath, body);
      if (fork) {
        if (!result.chat?.id) throw new Error('Pi did not return the new chat.');
        if (requireNativeFork && result.chat.reply_session !== result.chat.id) throw new Error('Fork created, but it cannot be opened as a native session. Find it in the chat list.');
        onFork?.(result.chat.id);
      } else setRound((value) => value + 1);
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  const compact = async () => {
    if (busy || !chat) return;
    setBusy(true); setError(null);
    try { await request(`chats/${encodeURIComponent(chat)}/context/compact`, { instructions }); setRound((value) => value + 1); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  return <section aria-label="Pi session history">
    <Button variant="default" type="button" disabled={busy} onClick={() => setRound((value) => value + 1)}>Refresh history</Button>
    {error && <p role="alert" className="c-meta">{error}</p>}{!tree && !error && <p className="c-meta">Reading Pi history…</p>}
    {tree && <><p className="c-meta">{tree.count} {tree.count === 1 ? 'entry' : 'entries'}{tree.truncated ? ' · Showing the most recent 240' : ''}</p>
      {tree.compaction && <details><summary>Latest compaction · {tree.compaction.retained_count} retained messages</summary>
        <MessageMarkdown text={tree.compaction.summary} project={project} />
        <div className="c-crow"><Button variant="default" type="button" disabled={retainedOffset === 0 || busy} onClick={() => setRetainedOffset((value) => Math.max(0, value - 24))}>Previous retained messages</Button>
          <Button variant="default" type="button" disabled={retainedOffset + 24>= tree.compaction.retained_count || busy} onClick={() => setRetainedOffset((value) => value + 24)}>Next retained messages</Button></div>
        {tree.compaction.retained.map((entry) => <article key={entry.id}><b>{entry.speaker ?? entry.role}</b>{entry.text && <MessageMarkdown text={entry.text} project={project} />}</article>)}
      </details>}
      <ol>{tree.rows.map((entry) => <li key={entry.id}>
        <p><b>{entry.label || entry.role || entry.kind}</b>{entry.model ? ` · ${entry.model}` : ''}{entry.id === tree.leaf ? ' · Current' : ''}{entry.parent ? ` · Parent ${entry.parent}` : ''}</p>
        {entry.text && <MessageMarkdown text={entry.text} project={project} />}
        <label>Checkpoint label <input className="c-field" value={labels[entry.id] ?? entry.label ?? ''} onChange={(event) => setLabels((current) => ({ ...current, [entry.id]: event.target.value }))} /></label>
        <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'label', entry: entry.id, label: labels[entry.id] ?? entry.label ?? '' })}>Save label</Button>
        <Button variant="default" type="button" disabled={busy || !onFork || !!nativeSession} onClick={() => void act({ action: 'fork', entry: entry.id }, true)}>Fork from this entry</Button>
      </li>)}</ol>
      {(!onFork || nativeSession) && <p className="c-meta">Opening a forked chat is not connected in this view.</p>}
      {chat ? <><label>Compaction instructions <textarea className="c-field" maxLength={4000} value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
      <Button variant="default" type="button" disabled={busy} onClick={() => void compact()}>Compact now</Button></> : <p className="c-meta">Compaction is unavailable for this session in this view.</p>}
    </>}
  </section>;
}

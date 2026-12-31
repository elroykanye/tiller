'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { PiContextInspector } from './pi-context-inspector';
import { Button } from '@mantine/core';

type Context = { source: string; tokens: number | null; window: number | null; percent: number | null; model: string | null; at?: number | null };
type Session = { context: Context | null; state: string };
export function PiContextPanel({ project, session, captureId, chat, blockedReason }: { project: string; session: string; captureId?: string; chat?: string | null; blockedReason?: string }) {
  const [data, setData] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [compacting, setCompacting] = useState(false);
  const compactPending = useRef(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactNotice, setCompactNotice] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let polling = false;
    setData(null); setError(null);
    const read = async () => {
      if (polling) return;
      polling = true;
      try {
        const result = await request<Session>(`v1/projects/${encodeURIComponent(project)}/sessions/${encodeURIComponent(session)}`);
        if (active) { setData(result); setError(null); }
      } catch (problem) { if (active) setError(problem instanceof Error ? problem.message : String(problem)); }
      finally { polling = false; }
    };
    void read();
    const timer = setInterval(() => void read(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, [project, session, round]);
  const context = data?.context;
  const measured = context?.tokens != null && Number.isFinite(context.tokens) && context.tokens >= 0 && context.window != null && Number.isFinite(context.window) && context.window > 0;
  const percent = measured ? context!.tokens! / context!.window! * 100 : context?.percent != null && Number.isFinite(context.percent) && context.percent >= 0 ? context.percent : null;
  const instructionBytes = new TextEncoder().encode(instructions).length;
  const piBusy = data?.state === 'working' || data?.state === 'starting';
  return <section aria-label="Pi context">
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!data && !error && <p className="c-meta">Reading Pi context…</p>}
    {data && !context && <p className="c-meta">Pi has not reported context usage for this session.</p>}
    {context && <>
      <p>{context.model ?? 'Model not reported'} · {context.source === 'live' ? 'Live' : 'Last settled'}</p>
      {measured ? <><p>{context.tokens!.toLocaleString()} of {context.window!.toLocaleString()} tokens · {Math.round(percent!)}% used</p><progress aria-label="Context used" value={context.tokens!} max={context.window!} /></> : percent !== null ? <><p>{Math.round(percent)}% of context used</p><progress aria-label="Context used" value={Math.min(percent, 100)} max={100} /><p className="c-meta">Pi did not report token counts for this sample.</p></> : <p className="c-meta">Token usage or context window is not reported.</p>}
      {percent !== null && percent >= 80 && <p className="c-meta">Context is getting full. Pi may compact automatically; you can also compact when the chat is idle.</p>}
      <p className="c-meta">Pi does not report a category breakdown for this sample.</p>
      {context.at && <p className="c-meta">Observed {new Date(context.at).toLocaleString()}</p>}
    </>}
    {chat ? <section aria-label="Compaction">
      <p className="c-meta">Compaction summarizes older conversation to make room. It uses a model request, and the chat must finish its current work first. Automatic compaction is controlled in Settings.</p>
      <label>Compaction instructions (optional) <textarea className="c-field" maxLength={4000} value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
      {instructionBytes > 4000 && <p role="alert" className="c-meta">Instructions must fit within 4,000 bytes. Shorten the text before compacting.</p>}
      {piBusy && <p className="c-meta" role="status">Wait for Pi to finish its current work before compacting.</p>}
      {blockedReason && <p className="c-meta" role="status">{blockedReason}</p>}
      <Button variant="default" type="button" disabled={!data || piBusy || !!blockedReason || compacting || instructionBytes > 4000} onClick={() => {
 if (compactPending.current) return;
 compactPending.current = true; setCompacting(true); setCompactError(null); setCompactNotice(null);
 void request<{ accepted?: boolean }>(`chats/${encodeURIComponent(chat)}/context/compact`, { instructions })
 .then((result) => { if (!result.accepted) throw new Error('Pi did not accept the compaction request.'); setCompactNotice('Compaction requested. Its result will appear in the chat.'); setRound((value) => value + 1); })
 .catch((problem: unknown) => setCompactError(problem instanceof Error ? problem.message : String(problem)))
 .finally(() => { compactPending.current = false; setCompacting(false); });
 }}>{compacting ? 'Requesting…' : 'Compact now'}</Button>
      {compactError && <p role="alert" className="c-meta">{compactError}</p>}
      {compactNotice && <p role="status" className="c-meta">{compactNotice}</p>}
    </section> : <p className="c-meta">Compaction controls are unavailable for this session in this view.</p>}
    {captureId && <PiContextInspector captureId={captureId} project={project} />}
  </section>;
}

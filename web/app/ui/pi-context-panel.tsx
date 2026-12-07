'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { PiContextInspector } from './pi-context-inspector';

type Context = { source: string; tokens: number | null; window: number | null; percent: number | null; model: string | null; at?: number | null };
type Session = { context: Context | null; state: string };
export function PiContextPanel({ project, session, captureId, chat }: { project: string; session: string; captureId?: string; chat?: string | null }) {
  const [data, setData] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [compacting, setCompacting] = useState(false);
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
  const measured = context?.tokens != null && context.window != null && context.window > 0;
  return <section aria-label="Pi context">
    <h2>Context</h2>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!data && !error && <p className="c-meta">Reading Pi context…</p>}
    {data && !context && <p className="c-meta">Pi has not reported context usage for this session.</p>}
    {context && <>
      <p>{context.model ?? 'Model not reported'} · {context.source === 'live' ? 'Live' : 'Last settled'}</p>
      {measured ? <><p>{context.tokens!.toLocaleString()} of {context.window!.toLocaleString()} tokens</p><progress aria-label="Context used" value={context.tokens!} max={context.window!} /></> : <p className="c-meta">Token usage or context window is not reported.</p>}
      <p className="c-meta">Pi does not report a category breakdown for this sample.</p>
      {context.at && <p className="c-meta">Observed {new Date(context.at).toLocaleString()}</p>}
    </>}
    {chat ? <section aria-label="Compaction">
      <label>Compaction instructions <textarea className="c-field" maxLength={4000} value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
      <button type="button" className="c-btn" disabled={compacting} onClick={() => {
        setCompacting(true); setCompactError(null); setCompactNotice(null);
        void request<{ accepted?: boolean }>(`chats/${encodeURIComponent(chat)}/context/compact`, { instructions })
          .then((result) => { if (!result.accepted) throw new Error('Pi did not accept the compaction request.'); setCompactNotice('Compaction requested. Its result will appear in the chat.'); setRound((value) => value + 1); })
          .catch((problem: unknown) => setCompactError(problem instanceof Error ? problem.message : String(problem)))
          .finally(() => setCompacting(false));
      }}>{compacting ? 'Compacting…' : 'Compact now'}</button>
      {compactError && <p role="alert" className="c-meta">{compactError}</p>}
      {compactNotice && <p role="status" className="c-meta">{compactNotice}</p>}
    </section> : <p className="c-meta">Compaction controls are unavailable for this session in this view.</p>}
    {captureId && <PiContextInspector captureId={captureId} project={project} />}
  </section>;
}

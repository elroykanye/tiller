'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { PiContextInspector } from './pi-context-inspector';

type Context = { source: string; tokens: number | null; window: number | null; percent: number | null; model: string | null; at?: number | null };
type Session = { context: Context | null; state: string };
export function PiContextPanel({ project, session, captureId }: { project: string; session: string; captureId?: string }) {
  const [data, setData] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  }, [project, session]);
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
    {captureId && <PiContextInspector captureId={captureId} project={project} />}
  </section>;
}

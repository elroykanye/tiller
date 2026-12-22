'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Usage = { input: number; output: number; cached: number; cacheWrite: number; replies: number; total: number; model?: string; at?: number };
type Session = { id: string; title: string; usage: Usage | null };
/** The session used most recently first, as Pi stamped its usage; sessions Pi reported no usage for go last. The engine
 * lists chats in the order they were made, so the chat just run sat at the bottom (preview 3245ba7). */
const newestFirst = (sessions: Session[]) => [...sessions].sort((a, b) => (b.usage?.at ?? -Infinity) - (a.usage?.at ?? -Infinity));
export function UsagePanel() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [round, setRound] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setError(null);
    void request<{ sessions: Session[] }>('v1/command-center').then((value) => { if (active) setSessions(newestFirst(value.sessions)); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [round]);
  return <section aria-label="Usage">
    <p className="c-meta">Subscription spend is not reported by Pi. Token totals cover recorded assistant replies, are cumulative per session and can include multiple models. They exclude separate cache-warming and compaction usage. Cached context is counted again each time a reply reports it.</p>
    <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Refresh usage</Button>
    {error && <p role="alert" className="c-meta">{error}</p>}{!sessions && !error && <p className="c-meta">Reading session usage…</p>}
    {sessions?.length === 0 && <p className="c-meta">No Pi sessions reported.</p>}
    {sessions?.map((session) => <article key={session.id}><h3>{session.title}</h3>
      {session.usage ? <><p>{session.usage.total.toLocaleString()} tokens</p><p className="c-meta">{session.usage.input.toLocaleString()} input · {session.usage.output.toLocaleString()} output · {session.usage.cached.toLocaleString()} cache read · {session.usage.cacheWrite.toLocaleString()} cache write · {session.usage.replies} replies</p>
        {session.usage.at && <p className="c-meta">Last updated {new Date(session.usage.at).toLocaleString()}</p>}</> : <p className="c-meta">Pi has not reported usage for this session.</p>}
    </article>)}
  </section>;
}

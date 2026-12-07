'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { MessageMarkdown } from './message-markdown';
import { Button } from '@mantine/core';

type Observations = { rule_paths: string[]; rule_text?: { path: string; text: string; digest: string; truncated: boolean }[]; advertised_skills: string[]; read_skills: string[]; active_tools: string[]; completed_tools: string[]; declared_tools?: string[]; called_tools?: string[]; failed_tools?: string[] };
type Captured = { request: number; model: string | null; provider: string | null; messages: { role: string; text: string; truncated: boolean }[]; omitted_messages: number; observations?: Observations | null };
const List = ({ label, values }: { label: string; values?: string[] }) => <section><h4>{label}</h4>{values === undefined ? <p className="c-meta">Not reported.</p> : values.length ? <ul>{values.map((value, index) => <li key={`${value}:${index}`}>{value}</li>)}</ul> : <p className="c-meta">None reported.</p>}</section>;
export function PiContextInspector({ captureId, project }: { captureId: string; project?: string }) {
  const generation = useRef(0);
  const [requests, setRequests] = useState<Captured[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { generation.current += 1; setRequests(null); setError(null); setBusy(false); return () => { generation.current += 1; }; }, [captureId]);
  const inspect = async () => {
    const currentGeneration = generation.current;
    setBusy(true); setError(null);
    try { const result = await request<{ requests: Captured[] }>(`pi-context/${encodeURIComponent(captureId)}`, {}); if (generation.current === currentGeneration) setRequests(result.requests); }
    catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setBusy(false); }
  };
  return <section aria-label="Captured Pi context">
    <Button variant="default" type="button" disabled={busy} onClick={() => void inspect()}>{busy ? 'Reading…' : 'Inspect captured context'}</Button>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {requests?.length === 0 && <p className="c-meta">No requests were captured.</p>}
    {requests?.map((item) => <article key={item.request}>
      <h3>Request {item.request} · {item.provider ?? 'Provider not reported'} · {item.model ?? 'Model not reported'}</h3>
      {item.omitted_messages > 0 && <p className="c-meta">{item.omitted_messages} messages omitted from this capture.</p>}
      {item.observations ? <>
        <List label="Rule paths" values={item.observations.rule_paths} /><List label="Skills advertised" values={item.observations.advertised_skills} />
        <List label="Skills read" values={item.observations.read_skills} /><List label="Tools active" values={item.observations.active_tools} />
        <List label="Tools offered" values={item.observations.declared_tools} /><List label="Tools called" values={item.observations.called_tools} />
        <List label="Tools completed" values={item.observations.completed_tools} /><List label="Tools failed" values={item.observations.failed_tools} />
        {item.observations.rule_text?.map((rule) => <details key={rule.path}><summary>{rule.path}{rule.truncated ? ' · truncated' : ''}</summary><MessageMarkdown text={rule.text} project={project} /></details>)}
      </> : <p className="c-meta">Pi did not report resource observations for this request.</p>}
      {item.messages.map((message, index) => <details key={index}><summary>{message.role}{message.truncated ? ' · truncated' : ''}</summary><MessageMarkdown text={message.text} project={project} /></details>)}
    </article>)}
  </section>;
}

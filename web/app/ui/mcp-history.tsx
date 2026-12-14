'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, when } from './settings-parts';

type Entry = { nonce: string; tool: string; owner: string; kind: string; allow: boolean; timestamp_ms: number; outcome: string | null };
type Project = { id: string; name: string; archived?: boolean };
type Page = { history: Entry[]; older: string | null };
export function McpHistory() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState('');
  const [history, setHistory] = useState<Entry[] | null>(null);
  const [older, setOlder] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void request<{ projects: Project[] }>('state').then((result) => { if (active) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!project) { setHistory(null); setOlder(null); return; }
    let active = true;
    setHistory(null); setOlder(null); setError(null);
    void request<Page>(`connectors/history?${new URLSearchParams({ project })}`)
      .then((page) => { if (active) { setHistory(page.history); setOlder(page.older); } })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [project]);
  const more = async () => {
    if (!older || busy) return;
    setBusy(true); setError(null);
    try { const page = await request<Page>(`connectors/history?${new URLSearchParams({ project, before: older })}`); setHistory((current) => [...(current ?? []), ...page.history]); setOlder(page.older); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  return <section className="c-controls" aria-label="MCP approval history">
    <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={busy} onChange={setProject} data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {project && !history && !error && <p className="c-meta">Reading approval history…</p>}
    {history?.length === 0 && <p className="c-meta">No recorded MCP decisions.</p>}
    <ul>{history?.map((entry) => <li key={entry.nonce}>{when(entry.timestamp_ms)} · {entry.tool} · {entry.allow ? 'Allowed' : 'Denied'} · {entry.kind} {entry.owner} · {entry.outcome ? entry.outcome.replaceAll('_', ' ') : 'Outcome not reported'}</li>)}</ul>
    {older && <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void more()}>Load older decisions</Button></Actions>}
  </section>;
}

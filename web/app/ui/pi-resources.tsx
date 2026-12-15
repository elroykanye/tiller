'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Sub, Text, when } from './settings-parts';

type Resource = { kind: string; name?: string | null; path?: string | null; scope?: string | null; status: string; description?: string | null; selected_path?: string | null };
type Inventory = { resources: Resource[]; diagnostics: Resource[]; active_tools: string[]; truncated: boolean; provider?: string | null; model?: string | null; observed_at?: number | null };
type Cache = { model?: string | null; provider?: string | null; status?: { state?: string; decision?: string; reason?: string } | null; activity?: { requests: number; completed: number; unconfirmed: number; with_cache_reads: number; without_cache_reads: number; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } } | null };
type Project = { id: string; name: string; archived?: boolean };

/** The last two parts of a path (folder/file); the full path stays in the row's title. */
const shortPath = (path: string) => path.split('/').filter(Boolean).slice(-2).join('/');

export function PiResources({ project: given }: { project?: string } = {}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [own, setOwn] = useState('');
  const project = given ?? own;
  const currentProject = useRef(project);
  currentProject.current = project;
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [round, setRound] = useState(0);
  const [trust, setTrust] = useState<'inherit' | 'allow' | 'deny'>('inherit');
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ path: string; content: string; truncated: boolean } | null>(null);
  const [cache, setCache] = useState<Cache | null | undefined>(undefined);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    void request<{ projects: Project[] }>('state').then((result) => { if (live) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given]);
  useEffect(() => {
    if (!project) { setInventory(null); setLoaded(false); return; }
    let live = true;
    setLoaded(false); setError(null); setInventory(null); setCache(undefined); setPreview(null);
    void request<{ inventory: Inventory | null; trust: 'inherit' | 'allow' | 'deny' }>(`projects/${encodeURIComponent(project)}/pi/resources`)
      .then((result) => { if (live) { setInventory(result.inventory); setTrust(result.trust); setLoaded(true); } })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project, round]);
  const matches = (item: Resource) => [item.kind, item.name, item.path, item.status, item.scope].some((field) => field?.toLowerCase().includes(filter.toLowerCase()));
  return <section className="c-controls" aria-label="Pi project resources">
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={saving} onChange={setOwn} data={(projects ?? []).map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    {project && loaded && <Field label="Project resource trust"><Choice label="Project resource trust" value={trust} disabled={saving} onChange={(value) => {
      const decision = value as 'inherit' | 'allow' | 'deny';
      setSaving(true); setError(null);
      void request(`projects/${encodeURIComponent(project)}/pi/trust`, { decision }).then(() => setTrust(decision))
        .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))).finally(() => setSaving(false));
    }} data={[{ value: 'inherit', label: 'Pi default' }, { value: 'allow', label: 'Allow project resources' }, { value: 'deny', label: 'Deny project resources' }]} /></Field>}
    {project && <Actions>
      <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Refresh resources</Button>
      <Button variant="default" type="button" onClick={() => { void request<{ cache: Cache | null }>(`projects/${encodeURIComponent(project)}/pi/cache`).then((result) => { if (currentProject.current === project) setCache(result.cache); }).catch((problem: unknown) => { if (currentProject.current === project) setError(problem instanceof Error ? problem.message : String(problem)); }); }}>Inspect cache activity</Button>
    </Actions>}
    {cache === null && <p className="c-meta">Pi has not reported cache activity for this project.</p>}
    {cache && <section aria-label="Pi cache activity"><p>{cache.provider ?? 'Provider not reported'}{cache.model ? ` · ${cache.model}` : ''}{cache.status?.state ? ` · ${cache.status.state}` : ''}{cache.status?.decision ? ` · ${cache.status.decision}` : ''}{cache.status?.reason ? ` · ${cache.status.reason}` : ''}</p>
      {cache.activity ? <p className="c-meta">{cache.activity.requests} requests · {cache.activity.completed} completed · {cache.activity.unconfirmed} unconfirmed · {cache.activity.with_cache_reads} with cache reads · {cache.activity.without_cache_reads} without cache reads · {cache.activity.usage.cacheRead} cached input tokens · {cache.activity.usage.cacheWrite} cache write tokens</p> : <p className="c-meta">Activity counts are not reported.</p>}
    </section>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {project && !loaded && !error && <p className="c-meta">Reading Pi resources…</p>}
    {loaded && !inventory && <p className="c-meta">Pi has not reported a resource inventory for this project yet. Start a Pi session in the project and check again.</p>}
    {inventory && <>
      <p className="c-meta">{inventory.provider ?? 'Provider not reported'}{inventory.model ? ` · ${inventory.model}` : ''}{inventory.observed_at ? ` · Observed ${when(inventory.observed_at * 1000)}` : ' · Observation time not reported'}</p>
      <Field label="Filter resources"><Text label="Filter resources" type="search" value={filter} onChange={setFilter} /></Field>
      <Sub>Loaded and discovered</Sub>
      {inventory.resources.filter(matches).length === 0 && <p className="c-meta">No matching resources reported.</p>}
      <ul className="c-res-list">{inventory.resources.filter(matches).map((item, index) => <li key={`${item.path ?? item.name}:${index}`}>
        <b>{item.name ?? item.kind}</b> · {item.kind} · <span>{item.status}</span>{item.scope && <> · {item.scope}</>}
        {item.path && <div className="c-res-path" data-tip={item.path} aria-label={item.path}>{shortPath(item.path)}</div>}
        {item.path && item.status === 'loaded' && (item.kind === 'skill' || item.kind === 'prompt') && <Button variant="default" type="button" onClick={() => { void request<{ path: string; content: string; truncated: boolean }>(`projects/${encodeURIComponent(project)}/pi/resources/preview`, { kind: item.kind, path: item.path }).then((result) => { if (currentProject.current === project) setPreview(result); }).catch((problem: unknown) => { if (currentProject.current === project) setError(problem instanceof Error ? problem.message : String(problem)); }); }}>Preview</Button>}
        {item.description && <p className="c-meta">{item.description}</p>}
      </li>)}</ul>
      {preview && <section aria-label="Resource preview"><h3>{preview.path}</h3><div className="c-diff-text"><ReactMarkdown remarkPlugins={[remarkGfm]}>{preview.content}</ReactMarkdown></div>{preview.truncated && <p className="c-meta">Preview truncated.</p>}<Button variant="default" type="button" onClick={() => setPreview(null)}>Close preview</Button></section>}
      {inventory.diagnostics.length > 0 && <><Sub>Diagnostics</Sub><ul>{inventory.diagnostics.map((item, index) => <li key={index}>{item.status} · {item.path ?? item.name ?? item.kind} {item.description}</li>)}</ul></>}
      {inventory.truncated && <p className="c-meta">Pi reported a truncated inventory.</p>}
      <Sub>Active tools</Sub><p>{inventory.active_tools.join(', ') || 'No active tools reported.'}</p>
    </>}
  </section>;
}

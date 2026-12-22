'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Sub, Text, when } from './settings-parts';
import { boundedSettingsRead } from './settings-read';

type Resource = { kind: string; name?: string | null; path?: string | null; scope?: string | null; status: string; description?: string | null; selected_path?: string | null };
type Inventory = { resources: Resource[]; diagnostics: Resource[]; active_tools: string[]; truncated: boolean; provider?: string | null; model?: string | null; observed_at?: number | null };
type Cache = { model?: string | null; provider?: string | null; status?: { state?: string; decision?: string; reason?: string } | null; activity?: { requests: number; completed: number; unconfirmed: number; with_cache_reads: number; without_cache_reads: number; usage: { input: number; output: number; cacheRead: number; cacheWrite: number } } | null };
type Project = { id: string; name: string; archived?: boolean };
type TrustOperation = { pending: boolean; error?: string; saved?: boolean };
const operations = new Map<string, TrustOperation>();
const listeners = new Set<() => void>();
function setOperation(project: string, value: TrustOperation) { operations.set(project, value); listeners.forEach((listener) => listener()); }
function dismissOperation(project: string) { operations.delete(project); listeners.forEach((listener) => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function resetResourceTrustForTests() { operations.clear(); listeners.forEach((listener) => listener()); }
function useTrustOperation(project: string) {
  const snapshot = useCallback(() => operations.get(project) ?? null, [project]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

/** The last two parts of a path (folder/file); the full path stays in the row's title. */
const shortPath = (path: string) => path.split('/').filter(Boolean).slice(-2).join('/');

export function PiResources({ project: given }: { project?: string } = {}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsRound, setProjectsRound] = useState(0);
  const [own, setOwn] = useState('');
  const project = given ?? own;
  const currentProject = useRef(project);
  const projectEpoch = useRef(0);
  const previewRequest = useRef(0);
  const cacheRequest = useRef(0);
  if (currentProject.current !== project) projectEpoch.current++;
  currentProject.current = project;
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const loaded = !!project && loadedFor === project;
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [round, setRound] = useState(0);
  const [trust, setTrust] = useState<'inherit' | 'allow' | 'deny'>('inherit');
  const operation = useTrustOperation(project);
  const lastReadOperation = useRef<TrustOperation | null>(null);
  const saving = !!operation?.pending;
  const [preview, setPreview] = useState<{ path: string; content: string; truncated: boolean } | null>(null);
  const [previewLoading, setPreviewLoading] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<{ path: string; message: string } | null>(null);
  const [cache, setCache] = useState<Cache | null | undefined>(undefined);
  const [cacheFor, setCacheFor] = useState<string | null>(null);
  const [cacheLoading, setCacheLoading] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  useEffect(() => { setError(null); }, [project]);
  useEffect(() => {
    cacheRequest.current++;
    setCache(undefined); setCacheFor(null); setCacheError(null); setCacheLoading(false);
  }, [project]);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    setProjects(null); setProjectsError(null);
    void boundedSettingsRead<{ projects: Project[] }>('state').then((result) => { if (live) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setProjectsError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given, projectsRound]);
  useEffect(() => {
    if (!project) { previewRequest.current++; cacheRequest.current++; setInventory(null); setLoadedFor(null); setPreviewLoading(null); setCacheLoading(false); setCacheError(null); return; }
    if (saving) return;
    let live = true;
    const savedOperation = operations.get(project) ?? null;
    const afterTrustSave = !!savedOperation?.saved && savedOperation !== lastReadOperation.current;
    lastReadOperation.current = savedOperation;
    previewRequest.current++;
    setLoadedFor(null); setError(null); setInventory(null); setPreview(null); setPreviewError(null); setPreviewLoading(null);
    void boundedSettingsRead<{ inventory: Inventory | null; trust: 'inherit' | 'allow' | 'deny' }>(`projects/${encodeURIComponent(project)}/pi/resources`)
      .then((result) => { if (live) { setInventory(result.inventory); setTrust(result.trust); setLoadedFor(project); } })
      .catch((problem: unknown) => { if (live) { const reason = problem instanceof Error ? problem.message : String(problem); setError(afterTrustSave ? `Trust was saved, but resources could not refresh: ${reason}. Use Refresh resources to check the current setup.` : reason); } });
    return () => { live = false; };
  }, [project, round, saving]);
  const matches = (item: Resource) => [item.kind, item.name, item.path, item.status, item.scope].some((field) => field?.toLowerCase().includes(filter.toLowerCase()));
  return <section className="c-controls" aria-label="Pi project resources">
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={saving} onChange={setOwn} data={(projects ?? []).map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    {given === undefined && !projects && !projectsError && <p role="status" className="c-meta">Loading projects…</p>}
    {given === undefined && projectsError && <><p role="alert" className="c-meta">Could not load projects: {projectsError}</p><Button variant="default" type="button" onClick={() => setProjectsRound((value) => value + 1)}>Retry loading projects</Button></>}
    {project && loaded && <><Field label="Project resource trust" hint="Changes apply when a new Pi session starts. Pi launch settings may also disable project resources."><Choice label="Project resource trust" value={trust} disabled={saving} onChange={(value) => {
      const decision = value as 'inherit' | 'allow' | 'deny';
      if (operations.get(project)?.pending) return;
      setOperation(project, { pending: true }); setError(null);
      void request(`projects/${encodeURIComponent(project)}/pi/trust`, { decision })
        .then(() => setOperation(project, { pending: false, saved: true }))
        .catch((problem: unknown) => setOperation(project, { pending: false, error: problem instanceof Error ? problem.message : String(problem) }));
    }} data={[{ value: 'inherit', label: 'Pi default' }, { value: 'allow', label: 'Allow project resources' }, { value: 'deny', label: 'Deny project resources' }]} /></Field></>}
    {(saving || operation?.saved) && <p role="status" className="c-meta">{saving ? 'Saving project resource trust…' : 'Project resource trust saved.'}</p>}
    {operation?.error && <><p role="alert" className="c-meta">{operation.error} — Check the current trust setting before trying again.</p><Button variant="default" type="button" onClick={() => dismissOperation(project)}>Dismiss trust error</Button></>}
    {project && <Actions>
      <Button variant="default" type="button" disabled={saving} onClick={() => setRound((value) => value + 1)}>Refresh resources</Button>
      <Button variant="default" type="button" onClick={() => { const epoch = projectEpoch.current, sequence = ++cacheRequest.current; setCacheError(null); setCache(undefined); setCacheFor(null); setCacheLoading(true); void boundedSettingsRead<{ cache: Cache | null }>(`projects/${encodeURIComponent(project)}/pi/cache`).then((result) => { if (projectEpoch.current === epoch && cacheRequest.current === sequence) { setCache(result.cache); setCacheFor(project); } }).catch((problem: unknown) => { if (projectEpoch.current === epoch && cacheRequest.current === sequence) setCacheError(problem instanceof Error ? problem.message : String(problem)); }).finally(() => { if (projectEpoch.current === epoch && cacheRequest.current === sequence) setCacheLoading(false); }); }}>Inspect cache activity</Button>
    </Actions>}
    {cacheLoading && <p role="status" className="c-meta">Reading cache activity…</p>}
    {cacheError && <p role="alert" className="c-meta">Could not inspect cache activity: {cacheError}</p>}
    {project && cacheFor === project && cache === null && <p className="c-meta">Pi has not reported cache activity for this project.</p>}
    {project && cacheFor === project && cache && <section aria-label="Pi cache activity"><p>{cache.provider ?? 'Provider not reported'}{cache.model ? ` · ${cache.model}` : ''}{cache.status?.state ? ` · ${cache.status.state}` : ''}{cache.status?.decision ? ` · ${cache.status.decision}` : ''}{cache.status?.reason ? ` · ${cache.status.reason}` : ''}</p>
      {cache.activity ? <p className="c-meta">{cache.activity.requests} requests · {cache.activity.completed} completed · {cache.activity.unconfirmed} unconfirmed · {cache.activity.with_cache_reads} with cache reads · {cache.activity.without_cache_reads} without cache reads · {cache.activity.usage.cacheRead} cached input tokens · {cache.activity.usage.cacheWrite} cache write tokens</p> : <p className="c-meta">Activity counts are not reported.</p>}
    </section>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {project && !loaded && !error && !saving && <p className="c-meta">Reading Pi resources…</p>}
    {loaded && !inventory && <p className="c-meta">Pi has not reported a resource inventory for this project yet. Start a Pi session in the project and check again.</p>}
    {loaded && inventory && <>
      <p className="c-meta">{inventory.provider ?? 'Provider not reported'}{inventory.model ? ` · ${inventory.model}` : ''}{inventory.observed_at ? ` · Observed ${when(inventory.observed_at * 1000)}` : ' · Observation time not reported'}</p>
      <Field label="Filter resources"><Text label="Filter resources" type="search" value={filter} onChange={setFilter} /></Field>
      <Sub>Loaded and discovered</Sub>
      {inventory.resources.filter(matches).length === 0 && <p className="c-meta">No matching resources reported.</p>}
      <ul className="c-res-list">{inventory.resources.filter(matches).map((item, index) => <li key={`${item.path ?? item.name}:${index}`}>
        <b>{item.name ?? item.kind}</b> · {item.kind} · <span>{item.status}</span>{item.scope && <> · {item.scope}</>}
        {item.path && <div className="c-res-path" data-tip={item.path} aria-label={item.path}>{shortPath(item.path)}</div>}
        {item.path && item.status === 'loaded' && (item.kind === 'skill' || item.kind === 'prompt') && <Button variant="default" type="button" onClick={() => { const epoch = projectEpoch.current, sequence = ++previewRequest.current; setPreviewError(null); setPreview(null); setPreviewLoading(item.path!); void boundedSettingsRead<{ path: string; content: string; truncated: boolean }>(`projects/${encodeURIComponent(project)}/pi/resources/preview`, { kind: item.kind, path: item.path }).then((result) => { if (projectEpoch.current === epoch && previewRequest.current === sequence) setPreview(result); }).catch((problem: unknown) => { if (projectEpoch.current === epoch && previewRequest.current === sequence) setPreviewError({ path: item.path!, message: problem instanceof Error ? problem.message : String(problem) }); }).finally(() => { if (projectEpoch.current === epoch && previewRequest.current === sequence) setPreviewLoading(null); }); }}>Preview</Button>}
        {item.path && previewLoading === item.path && <span role="status" className="c-meta"> Reading preview…</span>}
        {item.path && previewError?.path === item.path && <p role="alert" className="c-meta">Could not load preview: {previewError.message}</p>}
        {item.description && <p className="c-meta">{item.description}</p>}
      </li>)}</ul>
      {preview && <section aria-label="Resource preview"><h3>{preview.path}</h3><div className="c-diff-text"><ReactMarkdown remarkPlugins={[remarkGfm]}>{preview.content}</ReactMarkdown></div>{preview.truncated && <p className="c-meta">Preview truncated.</p>}<Button variant="default" type="button" onClick={() => { previewRequest.current++; setPreview(null); }}>Close preview</Button></section>}
      {inventory.diagnostics.length > 0 && <><Sub>Diagnostics</Sub><ul>{inventory.diagnostics.map((item, index) => <li key={index}>{item.status} · {item.path ?? item.name ?? item.kind} {item.description}</li>)}</ul></>}
      {inventory.truncated && <p className="c-meta">Pi reported a truncated inventory.</p>}
      <Sub>Active tools</Sub><p>{inventory.active_tools.join(', ') || 'No active tools reported.'}</p>
    </>}
  </section>;
}

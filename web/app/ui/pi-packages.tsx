'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, Text } from './settings-parts';

type Project = { id: string; name: string; archived?: boolean };
type Package = { source: string; scope: string; status: string; version?: string; installed_path?: string; pinned?: boolean; can_change_version?: boolean; rollback?: string };
type Reply = { packages: Package[]; message?: string };

export function PiPackages({ project: given }: { project?: string } = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [own, setOwn] = useState('');
  const project = given ?? own;
  const [packages, setPackages] = useState<Package[] | null>(null);
  const [source, setSource] = useState('');
  const [target, setTarget] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    void request<{ projects: Project[] }>('state').then((result) => { if (live) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given]);
  useEffect(() => {
    if (!project) { setPackages(null); return; }
    let live = true;
    setPackages(null); setError(null); setMessage(null);
    void request<Reply>(`projects/${encodeURIComponent(project)}/pi/packages`, { action: 'list' })
      .then((reply) => { if (live) setPackages(reply.packages); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project]);
  const act = async (body: { action: string } & Record<string, unknown>) => {
    if (!project || busy) return;
    setBusy(true); setError(null); setMessage(null);
    try { const reply = await request<Reply>(`projects/${encodeURIComponent(project)}/pi/packages`, body); setPackages(reply.packages); setMessage(reply.message ?? null); if (body.action === 'install') setSource(''); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); setRemoving(null); }
  };
  return <section className="c-controls" aria-label="Pi packages">
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={busy} onChange={setOwn} data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    {error && <p role="alert" className="c-meta">{error}</p>}{message && <p role="status" className="c-meta">{message}</p>}
    {project && !packages && !error && <p className="c-meta">Reading packages…</p>}
    {packages?.length === 0 && <p className="c-meta">No packages reported.</p>}
    {packages?.map((item) => <section key={`${item.scope}:${item.source}`} aria-label={item.source}>
      <p><b>{item.source}</b> · {item.scope} · {item.status}{item.version ? ` · ${item.version}` : ''}{item.pinned ? ' · pinned' : ''}</p>
      {item.installed_path && <p className="c-meta"><code>{item.installed_path}</code></p>}
      {item.scope === 'project' && <Actions>
        <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'set_enabled', source: item.source, enabled: item.status === 'disabled' })}>{item.status === 'disabled' ? 'Enable' : 'Disable'} {item.source}</Button>
        <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'update', source: item.source })}>Update</Button>
        {item.rollback && <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'rollback', source: item.source })}>Roll back</Button>}
        <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving(item.source)}>Remove</Button>
      </Actions>}
      {item.scope === 'project' && item.can_change_version && <div className="c-sinline"><Text label={`New version source for ${item.source}`} placeholder="Pinned package source" value={target[item.source] ?? ''} onChange={(v) => setTarget((current) => ({ ...current, [item.source]: v }))} />
        <Button variant="default" type="button" disabled={busy || !target[item.source]?.trim()} onClick={() => void act({ action: 'change_version', source: item.source, target: target[item.source] })}>Change version</Button></div>}
    </section>)}
    {project && <Field label="Install a package"><div className="c-sinline"><Text label="Package source" placeholder="npm:package or git URL" value={source} onChange={setSource} />
      <Button variant="default" type="button" disabled={busy || !source.trim()} onClick={() => void act({ action: 'install', source })}>Install</Button></div></Field>}
    {removing && <div role="dialog" aria-modal="true" aria-label="Remove Pi package"><p>Remove {removing} from this project?</p>
      <Actions><Button variant="default" type="button" onClick={() => setRemoving(null)}>Cancel</Button>
      <Danger disabled={busy} onClick={() => void act({ action: 'remove', source: removing })}>Remove package</Danger></Actions></div>}
  </section>;
}

'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, Text } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Project = { id: string; name: string; archived?: boolean };
type Package = { source: string; scope: string; status: string; version?: string; installed_path?: string; pinned?: boolean; can_change_version?: boolean; rollback?: string };
type Reply = { packages: Package[]; message?: string };
type Operation = { pending: boolean; description: string; reply?: Reply; error?: string };
const operations = new Map<string, Operation>();
const listeners = new Set<() => void>();
function setOperation(project: string, operation: Operation) {
  operations.set(project, operation);
  listeners.forEach((listener) => listener());
}
function dismissOperation(project: string) {
  operations.delete(project);
  listeners.forEach((listener) => listener());
}
function useOperation(project: string) {
  const subscribe = useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const snapshot = useCallback(() => operations.get(project) ?? null, [project]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
function useOtherPendingProject(project: string) {
  const subscribe = useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const snapshot = useCallback(() => [...operations].find(([id, operation]) => id !== project && operation.pending)?.[0] ?? '', [project]);
  return useSyncExternalStore(subscribe, snapshot, () => '');
}

export function PiPackages({ project: given, projectNames = [] }: { project?: string; projectNames?: Project[] } = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(given === undefined);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsRound, setProjectsRound] = useState(0);
  const [own, setOwn] = useState('');
  const project = given ?? own;
  const operation = useOperation(project);
  const otherPending = useOtherPendingProject(project);
  const otherProjectName = [...projectNames, ...projects].find((item) => item.id === otherPending)?.name ?? otherPending;
  const [packageList, setPackageList] = useState<{ project: string; round: number; operation: Operation | null; packages: Package[] } | null>(null);
  const [draft, setDraft] = useSetupDraft('pi-package-drafts');
  const sourceKey = JSON.stringify([project, 'install']);
  const source = draft[sourceKey] ?? '';
  const targetKey = (source: string) => JSON.stringify([project, 'version', source]);
  const setField = (key: string, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));
  const [round, setRound] = useState(0);
  const packages = packageList && packageList.project === project && packageList.round === round && packageList.operation === operation ? packageList.packages : null;
  const [removing, setRemoving] = useState<{ project: string; source: string } | null>(null);
  const busy = !!operation?.pending;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    setProjectsLoading(true); setProjectsError(null);
    void boundedSettingsRead<{ projects: Project[] }>('state').then((result) => { if (live) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setProjectsError(problem instanceof Error ? problem.message : String(problem)); })
      .finally(() => { if (live) setProjectsLoading(false); });
    return () => { live = false; };
  }, [given, projectsRound]);
  useEffect(() => {
    if (!project) { setPackageList(null); return; }
    let live = true;
    setPackageList(null); setError(null); setRemoving(null);
    if (operation?.pending) return () => { live = false; };
    void boundedSettingsRead<Reply>(`projects/${encodeURIComponent(project)}/pi/packages`, { action: 'list' })
      .then((reply) => { if (live) setPackageList({ project, round, operation, packages: reply.packages }); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project, round, operation]);
  const act = async (body: { action: string } & Record<string, unknown>) => {
    if (!project || operations.get(project)?.pending) return;
    const description = ({ install: 'Installing', remove: 'Removing', set_enabled: body.enabled ? 'Enabling' : 'Disabling', update: 'Updating', rollback: 'Rolling back', change_version: 'Changing version of' } as Record<string, string>)[body.action] ?? 'Updating';
    const label = `${description} ${String(body.source ?? 'package')}`;
    setOperation(project, { pending: true, description: label });
    setError(null); setRemoving(null);
    try {
      const reply = await request<Reply>(`projects/${encodeURIComponent(project)}/pi/packages`, body);
      if (body.action === 'install') setDraft((previous) => clearSubmittedDraft(previous, draft, [sourceKey]));
      setOperation(project, { pending: false, description: label, reply });
    }
    catch (problem) {
      const reason = problem instanceof Error ? problem.message : String(problem);
      setOperation(project, { pending: false, description: label, error: reason });
    }
  };
  return <section className="c-controls" aria-label="Pi packages">
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={busy} onChange={setOwn} data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    {given === undefined && projectsLoading && <p role="status" className="c-meta">Loading projects…</p>}
    {given === undefined && projectsError && <><p role="alert" className="c-meta">Could not load projects: {projectsError}</p><Button variant="default" type="button" onClick={() => setProjectsRound((value) => value + 1)}>Retry loading projects</Button></>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {project && otherPending && <p role="status" className="c-meta">A package action in {otherProjectName} is running. Pi handles one package request at a time, so this project may need to wait.</p>}
    {operation && <p role={operation.error ? 'alert' : 'status'} className="c-meta">{operation.pending ? `${operation.description}…` : operation.error ? `${operation.description} failed: ${operation.error} Check the package list before retrying; files may have changed.` : operation.reply?.message ?? `${operation.description} finished.`}</p>}
    {operation && !operation.pending && <Button variant="default" type="button" onClick={() => dismissOperation(project)}>Dismiss package result</Button>}
    {project && <Actions><Button variant="default" type="button" disabled={busy} onClick={() => setRound((value) => value + 1)}>Refresh packages</Button></Actions>}
    {project && !packages && !error && !busy && <p className="c-meta">Reading packages…</p>}
    {packages?.length === 0 && <p className="c-meta">No packages reported.</p>}
    {packages?.map((item) => <section key={`${item.scope}:${item.source}`} aria-label={item.source}>
      <p><b>{item.source}</b> · {item.scope} · {item.status}{item.version ? ` · ${item.version}` : ''}{item.pinned ? ' · pinned' : ''}</p>
      {item.installed_path && <p className="c-meta"><code>{item.installed_path}</code></p>}
      {item.scope === 'project' && <Actions>
        <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'set_enabled', source: item.source, enabled: item.status === 'disabled' })}>{item.status === 'disabled' ? 'Enable' : 'Disable'} {item.source}</Button>
        <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'update', source: item.source })}>Update</Button>
        {item.rollback && <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'rollback', source: item.source })}>Roll back</Button>}
        <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving({ project, source: item.source })}>Remove</Button>
      </Actions>}
      {item.scope === 'project' && item.can_change_version && <div className="c-sinline"><Text label={`New version source for ${item.source}`} placeholder="Pinned package source" value={draft[targetKey(item.source)] ?? ''} disabled={busy} onChange={(v) => setField(targetKey(item.source), v)} />
        <Button variant="default" type="button" disabled={busy || !draft[targetKey(item.source)]?.trim()} onClick={() => void act({ action: 'change_version', source: item.source, target: draft[targetKey(item.source)] })}>Change version</Button></div>}
    </section>)}
    {project && <Field label="Install a package"><div className="c-sinline"><Text label="Package source" placeholder="npm:package or git URL" value={source} disabled={busy} onChange={(value) => setField(sourceKey, value)} />
      <Button variant="default" type="button" disabled={busy || !packages || !source.trim()} onClick={() => void act({ action: 'install', source })}>Install</Button></div></Field>}
    {removing?.project === project && <div role="dialog" aria-modal="true" aria-label="Remove Pi package"><p>Remove {removing.source} from this project?</p>
      <Actions><Button variant="default" type="button" onClick={() => setRemoving(null)}>Cancel</Button>
      <Danger disabled={busy || !packages} onClick={() => void act({ action: 'remove', source: removing.source })}>Remove package</Danger></Actions></div>}
  </section>;
}

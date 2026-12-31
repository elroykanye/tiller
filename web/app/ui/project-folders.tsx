'use client';
// Folders outside the project root that Pi may use (Elroy, 15 Dec: Pi said it had no access in barme, whose root was an
// empty "workspace" with the code in "repo" beside it). The engine already keeps these grants and hands them to Pi:
// POST /api/projects/{id} {action:'root_access', path, read, edit, command} (crates/server/src/project_roots.rs update).
// Read off removes the folder grant, and edits or commands need Read. Pi's separate file-reading policy can still allow
// individual files outside granted folders, subject to the run profile and protected locations.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@mantine/core';
import { request, type Project } from '../../lib/runner';
import { Actions, Field, Text, Toggle } from './settings-parts';
import { useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Grant = { path: string; read: boolean; edit: boolean; command: boolean };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const parentOf = (path: string) => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
type FolderOperation = { pending: boolean; message?: string; error?: string; stale?: boolean };
const operations = new Map<string, FolderOperation>();
const operationListeners = new Set<() => void>();
function setOperation(project: string, value: FolderOperation) { operations.set(project, value); operationListeners.forEach((listener) => listener()); }
function subscribe(listener: () => void) { operationListeners.add(listener); return () => { operationListeners.delete(listener); }; }
export function resetFolderOperationsForTests() { operations.clear(); operationListeners.forEach((listener) => listener()); }

export function ProjectFolders({ project }: { project: string }) {
  const [current, setCurrent] = useState<Project | null>(null);
  const selected = useRef({ project, epoch: 0 });
  if (selected.current.project !== project) selected.current = { project, epoch: selected.current.epoch + 1 };
  const [draft, setDraft] = useSetupDraft('project-folder-drafts');
  const typedKey = JSON.stringify([project, 'typed']);
  const pathsKey = JSON.stringify([project, 'paths']);
  const typed = draft[typedKey] ?? '';
  const drafts: string[] = draft[pathsKey] ? JSON.parse(draft[pathsKey]) as string[] : [];
  const setTyped = (value: string) => setDraft((old) => ({ ...old, [typedKey]: value }));
  const setDrafts = (update: (paths: string[]) => string[]) => setDraft((old) => ({ ...old, [pathsKey]: JSON.stringify(update(old[pathsKey] ? JSON.parse(old[pathsKey]) as string[] : [])) }));
  const [busy, setBusy] = useState<string | null>(null);
  const snapshot = useCallback(() => operations.get(project) ?? null, [project]);
  const operation = useSyncExternalStore(subscribe, snapshot, () => null);
  const wasPending = useRef(operation?.pending ?? false);
  const ownsOperation = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const readSequence = useRef(0);
  const read = useCallback(async () => {
    const epoch = selected.current.epoch;
    const sequence = ++readSequence.current;
    let state: { projects: Project[] };
    try { state = await boundedSettingsRead<{ projects: Project[] }>('state'); }
    catch (error) { if (sequence !== readSequence.current || selected.current.epoch !== epoch) return; throw error; }
    if (sequence !== readSequence.current || selected.current.epoch !== epoch || selected.current.project !== project) return;
    const found = state.projects.find((p) => p.id === project);
    if (!found) throw new Error('This project is no longer available.');
    if (selected.current.epoch === epoch && selected.current.project === project) {
      setCurrent(found); setStale(false);
      const prior = operations.get(project);
      if (prior?.stale && !prior.pending) setOperation(project, { pending: false, message: 'Folder access checked.' });
    }
  }, [project]);
  useEffect(() => {
    const epoch = selected.current.epoch;
    setProblem(null); setStale(false); setRefreshing(false);
    void read().catch((e: unknown) => { if (selected.current.epoch === epoch) setProblem(message(e)); });
  }, [read]);
  useEffect(() => {
    if (wasPending.current && !operation?.pending && !ownsOperation.current) {
      const epoch = selected.current.epoch;
      setRefreshing(true);
      void read().catch((e: unknown) => { if (selected.current.epoch === epoch) { setStale(true); setProblem(`Could not refresh folder access: ${message(e)}`); } }).finally(() => { if (selected.current.epoch === epoch) setRefreshing(false); });
    }
    if (!operation?.pending) ownsOperation.current = false;
    wasPending.current = operation?.pending ?? false;
  }, [operation?.pending, read]);
  const retryRead = () => {
    if (refreshing) return;
    const epoch = selected.current.epoch;
    setRefreshing(true); setProblem(null);
    void read().catch((e: unknown) => { if (selected.current.epoch === epoch) setProblem(message(e)); })
      .finally(() => { if (selected.current.epoch === epoch) setRefreshing(false); });
  };
  if (!current || current.id !== project) return <div><p className="c-meta" role={problem ? 'alert' : undefined}>{problem ?? 'Reading the project…'}</p>
    {problem && <Button variant="default" type="button" disabled={refreshing} onClick={retryRead}>Retry folder access</Button>}</div>;
  const saved: Grant[] = (current.extra_roots ?? []).map((g) => ({ path: g.path, read: g.read, edit: g.edit, command: g.command }));
  const rows: Grant[] = [...saved, ...drafts.filter((d) => !saved.some((g) => g.path === d)).map((path) => ({ path, read: false, edit: false, command: false }))];
  const add = (path: string) => { const clean = path.trim(); if (clean) setDrafts((list) => (list.includes(clean) ? list : [...list, clean])); };
  const choose = async () => {
    const epoch = selected.current.epoch;
    setBusy('picker'); setProblem(null);
    try {
      const picked = await request<{ path?: string }>('desktop/pick-folder', {}, { 'x-tiller-desktop': 'pick-folder' });
      if (picked.path && selected.current.epoch === epoch) add(picked.path);
    } catch (e) { if (selected.current.epoch === epoch) setProblem(`The folder picker is not available here: ${message(e)} Type the path instead.`); }
    finally { setBusy(null); }
  };
  const change = async (grant: Grant, next: Partial<Grant>) => {
    if (operations.get(project)?.pending) return;
    const value = { ...grant, ...next };
    if (!value.read) { value.edit = false; value.command = false; }
    const epoch = selected.current.epoch;
    ownsOperation.current = true;
    setBusy(grant.path); setProblem(null); setOperation(project, { pending: true, message: 'Updating folder access…' });
    try {
      await request(`projects/${encodeURIComponent(project)}`, { action: 'root_access', path: value.path, read: value.read, edit: value.edit, command: value.command });
      if (selected.current.epoch !== epoch) { setDrafts((list) => list.filter((d) => d !== value.path)); setOperation(project, { pending: false, message: 'Folder access updated.' }); return; }
      try { await read(); setDrafts((list) => list.filter((d) => d !== value.path)); setOperation(project, { pending: false, message: 'Folder access updated.' }); }
      catch (e) { setOperation(project, { pending: false, stale: true, error: `Folder access was updated, but the list could not refresh: ${message(e)}` }); }
    } catch (e) {
      const reason = message(e);
      if (selected.current.epoch !== epoch) {
        setOperation(project, { pending: false, stale: true, error: `Could not confirm the folder access change: ${reason}. Check current access before retrying.` });
      } else {
        try {
          await read();
          if (selected.current.epoch !== epoch) setOperation(project, { pending: false, stale: true, error: `Could not confirm the folder access change: ${reason}. Check current access before retrying.` });
          else setOperation(project, { pending: false, error: `Could not confirm the folder access change: ${reason}. Current access is shown below; check it before retrying.` });
        } catch (checkError) {
          setOperation(project, { pending: false, stale: true, error: `Could not confirm the folder access change: ${reason}. Current access could not be checked: ${message(checkError)}. Refresh before retrying.` });
        }
      }
    } finally { setBusy(null); }
  };
  return <section className="c-controls" aria-label="Project folders">
    <p className="c-meta">Pi works in {current.root}. The switches grant additional folder access. Pi may already be able to read individual files or list directories outside the project, depending on the run&apos;s permissions; protected locations remain blocked.
      {rows.length === 0 && <> If the code sits beside the project folder, choose it from {parentOf(current.root)}.</>}</p>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    {refreshing && <p className="c-meta" role="status">Checking folder access…</p>}
    {operation?.message && <p className="c-meta" role="status">{operation.message}</p>}
    {operation?.error && <p className="c-meta" role="alert">{operation.error}</p>}
    {(stale || operation?.stale) && <Actions><Button variant="default" type="button" disabled={busy !== null || operation?.pending || refreshing} onClick={retryRead}>Refresh folder access</Button></Actions>}
    {rows.map((g) => {
      const off = busy !== null || !!operation?.pending || refreshing || stale || !!operation?.stale;
      return <div key={g.path} role="group" aria-label={g.path} className="c-sgroup">
        <b>{g.path}</b>
        {!g.read && <p className="c-meta">No folder access has been granted here. Turn on Read before granting edits or commands.</p>}
        {!g.read && <Button variant="default" type="button" disabled={off} onClick={() => setDrafts((paths) => paths.filter((path) => path !== g.path))}>Remove folder draft</Button>}
        <Field label="Read"><Toggle label={`Read ${g.path}`} checked={g.read} disabled={off} onChange={(on) => void change(g, { read: on })} /></Field>
        <Field label="Edit files"><Toggle label={`Edit files in ${g.path}`} checked={g.edit} disabled={off || !g.read} onChange={(on) => void change(g, { edit: on })} /></Field>
        <Field label="Run commands"><Toggle label={`Run commands in ${g.path}`} checked={g.command} disabled={off || !g.read} onChange={(on) => void change(g, { command: on })} /></Field>
      </div>;
    })}
    <Actions><Button variant="default" type="button" disabled={busy !== null || !!operation?.pending || refreshing || stale || !!operation?.stale} onClick={() => void choose()}>Choose a folder</Button></Actions>
    <Field label="Folder path" hint="Or type the folder's full path.">
      <Text label="Folder path" value={typed} placeholder="Choose or enter a folder" disabled={busy !== null || !!operation?.pending || refreshing || stale || !!operation?.stale} onChange={setTyped} />
    </Field>
    <Actions><Button variant="default" type="button" disabled={busy !== null || !!operation?.pending || refreshing || stale || !!operation?.stale || !typed.trim().startsWith('/')} onClick={() => { add(typed); setTyped(''); }}>Add folder</Button></Actions>
  </section>;
}

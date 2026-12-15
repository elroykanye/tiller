'use client';
// Folders outside the project root that Pi may use (Elroy, 15 Dec: Pi said it had no access in barme, whose root was an
// empty "workspace" with the code in "repo" beside it). The engine already keeps these grants and hands them to Pi:
// POST /api/projects/{id} {action:'root_access', path, read, edit, command} (crates/server/src/project_roots.rs update).
// Read off removes the grant, and edits or commands need Read, so a newly chosen folder starts with every switch off
// and Pi gets nothing until you turn Read on.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { request, type Project } from '../../lib/runner';
import { Actions, Field, Text, Toggle } from './settings-parts';

type Grant = { path: string; read: boolean; edit: boolean; command: boolean };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const parentOf = (path: string) => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';

export function ProjectFolders({ project }: { project: string }) {
  const [current, setCurrent] = useState<Project | null>(null);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useCallback(async () => {
    const state = await request<{ projects: Project[] }>('state');
    setCurrent(state.projects.find((p) => p.id === project) ?? null);
  }, [project]);
  useEffect(() => { setDrafts([]); void read().catch((e: unknown) => setProblem(message(e))); }, [read]);
  if (!current) return <p className="c-meta" role={problem ? 'alert' : undefined}>{problem ?? 'Reading the project…'}</p>;
  const saved: Grant[] = (current.extra_roots ?? []).map((g) => ({ path: g.path, read: g.read, edit: g.edit, command: g.command }));
  const rows: Grant[] = [...saved, ...drafts.filter((d) => !saved.some((g) => g.path === d)).map((path) => ({ path, read: false, edit: false, command: false }))];
  const add = (path: string) => { const clean = path.trim(); if (clean) setDrafts((list) => (list.includes(clean) ? list : [...list, clean])); };
  const choose = async () => {
    setProblem(null);
    try {
      const picked = await request<{ path?: string }>('desktop/pick-folder', {}, { 'x-tiller-desktop': 'pick-folder' });
      if (picked.path) add(picked.path);
    } catch (e) { setProblem(`The folder picker is not available here: ${message(e)} Type the path instead.`); }
  };
  const change = async (grant: Grant, next: Partial<Grant>) => {
    const value = { ...grant, ...next };
    if (!value.read) { value.edit = false; value.command = false; }
    setBusy(grant.path); setProblem(null);
    try {
      await request(`projects/${encodeURIComponent(project)}`, { action: 'root_access', path: value.path, read: value.read, edit: value.edit, command: value.command });
      if (!value.read) setDrafts((list) => list.filter((d) => d !== value.path));
      await read();
    } catch (e) { setProblem(message(e)); } finally { setBusy(null); }
  };
  return <section className="c-controls" aria-label="Project folders">
    <p className="c-meta">Pi works in {current.root}. It can also use the folders below, each only as far as its switches allow.
      {rows.length === 0 && <> If the code sits beside the project folder, choose it from {parentOf(current.root)}.</>}</p>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    {rows.map((g) => {
      const off = busy !== null;
      return <div key={g.path} role="group" aria-label={g.path} className="c-sgroup">
        <b>{g.path}</b>
        {!g.read && <p className="c-meta">Pi cannot use this folder yet. Turn on Read to give it access.</p>}
        <Field label="Read"><Toggle label={`Read ${g.path}`} checked={g.read} disabled={off} onChange={(on) => void change(g, { read: on })} /></Field>
        <Field label="Edit files"><Toggle label={`Edit files in ${g.path}`} checked={g.edit} disabled={off || !g.read} onChange={(on) => void change(g, { edit: on })} /></Field>
        <Field label="Run commands"><Toggle label={`Run commands in ${g.path}`} checked={g.command} disabled={off || !g.read} onChange={(on) => void change(g, { command: on })} /></Field>
      </div>;
    })}
    <Actions><Button variant="default" type="button" onClick={() => void choose()}>Choose a folder</Button></Actions>
    <Field label="Folder path" hint="Or type the folder's full path.">
      <Text label="Folder path" value={typed} placeholder="/home/you/code" onChange={setTyped} />
    </Field>
    <Actions><Button variant="default" type="button" disabled={!typed.trim().startsWith('/')} onClick={() => { add(typed); setTyped(''); }}>Add folder</Button></Actions>
  </section>;
}

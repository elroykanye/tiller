'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { request, type Project } from '../../lib/runner';
import { isNativeDesktop } from '../../lib/desktop-origin';
import { Button } from '@mantine/core';
import { Actions } from './settings-parts';
import { counted } from './words';

type Preview = { token: string; projects: number; chats: number; runs: number; fileName?: string };
function checkedPreview(value: Preview): Preview {
  if (!value || typeof value.token !== 'string' || !value.token || ![value.projects, value.chats, value.runs].every((count) => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error('Tiller did not return a valid backup preview. Choose the backup again.');
  }
  return value;
}

type BackupState = { preview: Preview | null; busy: string | null; error: string | null; result: string | null };
const initialState: BackupState = { preview: null, busy: null, error: null, result: null };
let backupState = initialState;
const listeners = new Set<() => void>();
function updateBackup(change: Partial<BackupState>) {
  backupState = { ...backupState, ...change };
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
// This state lives only in memory and survives leaving Settings during an operation.
export function resetBackupSettingsForTests() { backupState = initialState; listeners.forEach((listener) => listener()); }

export function BackupSettings() {
  const [native, setNative] = useState(false);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [folders, setFolders] = useState<Record<string, string>>({});
  const [links, setLinks] = useState<Record<string, string>>({});
  useEffect(() => setNative(isNativeDesktop()), []);
  const { preview, busy, error, result } = useSyncExternalStore(subscribe, () => backupState, () => initialState);
  const setPreview = (value: Preview | null) => updateBackup({ preview: value });
  const setResult = (value: string | null) => updateBackup({ result: value });
  const run = async (label: string, action: () => Promise<void>) => {
    if (backupState.busy) return;
    updateBackup({ busy: label, error: null, result: null });
    try { await action(); } catch (problem) { updateBackup({ error: problem instanceof Error ? problem.message : String(problem) }); }
    finally { updateBackup({ busy: null }); }
  };
  const choose = (file: File | undefined) => {
    if (!file) return;
    void run('Reading backup…', async () => {
      setPreview(null);
      const response = await fetch('/api/workspace/backup/preview', { method: 'POST', body: file });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Could not read the backup.');
      setPreview({ ...checkedPreview(payload as Preview), fileName: file.name });
    });
  };
  const chooseNative = () => { void run('Choosing backup…', async () => {
    try {
      const payload = await request<Preview & { cancelled?: boolean }>('desktop/import-workspace', {}, { 'x-tiller-desktop': 'import-workspace' });
      if (!payload.cancelled) setPreview(checkedPreview(payload));
      else setResult(backupState.preview ? 'No different backup selected. The previous preview is still available.' : 'No backup selected.');
    } catch (problem) {
      setPreview(null);
      throw problem;
    }
  }); };
  const exportBackup = () => void run('Exporting backup…', async () => {
    if (native) {
      const response = await request<{ saved: boolean }>('desktop/export-workspace', {}, { 'x-tiller-desktop': 'export-workspace' });
      setResult(response.saved ? 'Backup saved.' : 'Backup export cancelled.');
      return;
    }
    const response = await fetch('/api/workspace/backup');
    if (!response.ok) throw new Error('Could not export the workspace backup.');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'tiller-workspace.json'; anchor.click();
    URL.revokeObjectURL(url);
    setResult('Backup download started.');
  });
  const confirm = () => void run('Importing backup…', async () => {
    if (!preview) return;
    let response: { imported: boolean; unlocated: number };
    try {
      response = await request('workspace/backup/confirm', { token: preview.token });
      if (response.imported !== true || !Number.isSafeInteger(response.unlocated) || response.unlocated < 0) throw new Error('Tiller did not return a confirmed import result.');
    }
    catch (problem) { throw new Error(`${problem instanceof Error ? problem.message : String(problem)} If the response was interrupted, retry this preview; before choosing the backup again, check your chats and runs to avoid duplicates.`); }
    setPreview(null);
    setProjects(null);
    setResult(response.unlocated === 0 ? 'Import finished. All project folders are already known.' : `Import finished. ${response.unlocated} project ${response.unlocated === 1 ? 'folder needs' : 'folders need'} to be located. Choose Find imported projects below.`);
  });
  const findProjects = () => void run('Finding imported projects…', async () => {
    const state = await request<{ projects: Project[] }>('state');
    if (!Array.isArray(state.projects)) throw new Error('Could not read imported projects.');
    setProjects(state.projects);
  });
  const browseProject = (id: string) => void run('Choosing project folder…', async () => {
    const picked = await request<{ path?: string }>('desktop/pick-folder', {}, { 'x-tiller-desktop': 'pick-folder' });
    if (picked.path) setFolders((current) => ({ ...current, [id]: picked.path! }));
  });
  const reconnect = (id: string, action: { action: 'relocate'; path: string } | { action: 'link_backup'; project_id: string }) => void run('Connecting project…', async () => {
    const response = await request<{ projects: Project[] }>(`projects/${encodeURIComponent(id)}`, action);
    if (!Array.isArray(response.projects)) throw new Error('The project response was incomplete. Find imported projects again to check its status.');
    setProjects(response.projects);
    window.dispatchEvent(new Event('tiller:projects-changed'));
    setResult('Project connected. Its imported chats and runs are available in that project.');
  });
  return <section aria-label="Workspace backup">
    <p className="c-meta">Includes project records, chat messages and run history. Project folders must exist on this computer or be located after import.</p>
    <p className="c-meta">A backup does not include project files, extra folder access, image attachments, Pi session history, notebooks, teams, workspace settings, credentials, connectors, schedules, or background task output.</p>
    {/* The title and what the file holds are the page's own header (sweep c5363ff S3); the two buttons sit apart (S6). */}
    <Actions>
      <Button variant="default" type="button" disabled={!!busy} onClick={exportBackup}>Export backup</Button>
      {native
        ? <Button variant="default" type="button" disabled={!!busy} onClick={chooseNative}>Choose backup</Button>
        : <label className="c-sfile">Import a backup…<input className="c-sfile-input" type="file" aria-label="Choose a Tiller backup" accept="application/json,.json" disabled={!!busy} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) choose(file); }} /></label>}
    </Actions>
    {preview && <div>{preview.fileName && <p style={{ overflowWrap: 'anywhere' }}>Selected backup: <b>{preview.fileName}</b></p>}<p>{counted(preview.projects, 'project')}, {counted(preview.chats, 'chat')}, {counted(preview.runs, 'run')} ready to import.</p>
      <p className="c-meta">Import adds new copies of chats and runs; importing the same backup again creates more copies. Existing projects with matching folders are reused. Other projects must be located before use.</p>
      <Actions><Button variant="filled" type="button" disabled={!!busy} onClick={confirm}>Import backup</Button>
      <Button variant="default" type="button" disabled={!!busy} onClick={() => setPreview(null)}>Cancel</Button></Actions></div>}
    <div>
      <h3>Imported projects</h3>
      <p className="c-meta">Connect imported history to its project folder, or to a project already open in Tiller.</p>
      <Button variant="default" type="button" disabled={!!busy} onClick={findProjects}>Find imported projects</Button>
      {projects && !projects.some((project) => project.backup_folder != null) && <p className="c-meta">No imported projects need a folder.</p>}
      {projects?.filter((project) => project.backup_folder != null).map((project) => <section key={project.id} aria-label={`Connect ${project.name}`}>
        <h4>{project.name}</h4>
        <p className="c-meta">Original folder: {project.backup_folder || 'not recorded'}</p>
        <label className="c-fld">Project folder<input className="c-field" value={folders[project.id] ?? ''} onChange={(event) => setFolders((current) => ({ ...current, [project.id]: event.target.value }))} placeholder="Choose or enter a folder" /></label>
        <Actions>{native && <Button variant="default" type="button" disabled={!!busy} onClick={() => browseProject(project.id)}>Browse</Button>}
          <Button variant="default" type="button" disabled={!!busy || !folders[project.id]?.trim()} onClick={() => reconnect(project.id, { action: 'relocate', path: folders[project.id].trim() })}>Connect folder</Button></Actions>
        {projects.some((item) => !item.archived && item.backup_folder == null) && <><label className="c-fld">Or connect to an existing project<select className="c-field" value={links[project.id] ?? ''} onChange={(event) => setLinks((current) => ({ ...current, [project.id]: event.target.value }))}><option value="">Choose a project</option>{projects.filter((item) => !item.archived && item.backup_folder == null).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.root}</option>)}</select></label>
          <Button variant="default" type="button" disabled={!!busy || !links[project.id]} onClick={() => reconnect(project.id, { action: 'link_backup', project_id: links[project.id] })}>Connect history</Button></>}
      </section>)}
    </div>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert" className="c-meta">{error}</p>}{result && <p role="status" className="c-meta">{result}</p>}
  </section>;
}

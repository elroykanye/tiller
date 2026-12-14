'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, FilePlus, Folder, FolderOpen, FolderPlus, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Entry = { path: string; kind: 'directory' | 'file' };
type Statuses = Record<string, string>;
function FolderContents({ project, folder, onOpen, onSelect, statuses }: { project: string; folder: string; onOpen: (path: string) => void; onSelect: (entry: Entry) => void; statuses: Statuses }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [shown, setShown] = useState(100);
  useEffect(() => {
    let active = true;
    setEntries(null); setError(null); setShown(100);
    void request<{ entries: Entry[] }>(`projects/${encodeURIComponent(project)}/tree?${new URLSearchParams({ path: folder })}`)
      .then((value) => { if (active) setEntries(value.entries); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [project, folder, round]);
  if (error) return <div><p role="alert" className="c-meta">{error}</p><Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Retry folder</Button></div>;
  if (!entries) return <p className="c-meta">Reading folder…</p>;
  if (!entries.length) return <p className="c-meta">Empty folder.</p>;
  return <ul className="c-palette-list" style={{ marginBlock: 0 }} aria-label={folder ? `Files in ${folder}` : 'Project files'}>
    {entries.slice(0, shown).map((entry) => {
      const name = entry.path.split('/').at(-1) ?? entry.path;
      const open = expanded.includes(entry.path);
      return <li key={entry.path}>
        <button className="c-task" type="button" aria-expanded={entry.kind === 'directory' ? open : undefined} onClick={() => {
          onSelect(entry);
          if (entry.kind === 'file') onOpen(entry.path);
          else setExpanded((current) => open ? current.filter((item) => item !== entry.path) : [...current, entry.path]);
        }}>
          {entry.kind === 'directory' ? <>{open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}{open ? <FolderOpen size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}</> : <File size={15} aria-hidden="true" />}
          <span>{name}</span>{statuses[entry.path] && <span className={statuses[entry.path] === 'deleted' || statuses[entry.path] === 'conflict' ? 'c-failed' : statuses[entry.path] === 'modified' ? 'c-status-needs' : 'c-add'} aria-label={`Git status: ${statuses[entry.path]}`} data-tip={GIT_WORDS[statuses[entry.path]] ?? statuses[entry.path]}>{statuses[entry.path] === 'untracked' ? 'U' : statuses[entry.path] === 'added' ? 'A' : statuses[entry.path] === 'conflict' ? '!' : statuses[entry.path] === 'deleted' ? 'D' : 'M'}</span>}
        </button>
        {entry.kind === 'directory' && open && <FolderContents project={project} folder={entry.path} onOpen={onOpen} onSelect={onSelect} statuses={statuses} />}
      </li>;
    })}
    {entries.length > shown && <li><Button variant="default" type="button" onClick={() => setShown((count) => count + 100)}>Show more ({entries.length - shown} remaining)</Button> <Button variant="default" type="button" onClick={() => setShown(entries.length)}>Show all</Button></li>}
  </ul>;
}
/** What each Git letter means, on hover (sweep T11 replaced a standing line over the tree with these). */
const GIT_WORDS: Record<string, string> = {
  modified: 'Changed since the last commit', added: 'Added, not yet committed', untracked: 'New file Git does not track yet',
  deleted: 'Deleted since the last commit', conflict: 'Has a merge conflict',
};

export function FileTree({ project, onOpen, beforeRename, statuses = {}, onChanged, readOnly = false }: { project: string; onOpen: (path: string) => void; beforeRename?: (source: string) => string | null; statuses?: Statuses; onChanged?: () => void; readOnly?: boolean }) {
  const [round, setRound] = useState(0);
  const [selected, setSelected] = useState<Entry | null>(null);
  const [action, setAction] = useState<'create_file' | 'create_directory' | 'rename' | 'delete' | null>(null);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setSelected(null); setAction(null); setPath(''); setError(null); }, [project]);
  const begin = (kind: 'create_file' | 'create_directory' | 'rename' | 'delete') => {
    setError(null); setAction(kind);
    setPath(kind === 'rename' || kind === 'delete' ? selected?.path ?? '' : selected?.kind === 'directory' ? `${selected.path}/` : '');
  };
  const submit = async () => {
    if (!action || !path.trim() || busy) return;
    if ((action === 'rename' || action === 'delete') && selected && beforeRename) {
      const problem = beforeRename(selected.path);
      if (problem) { setError(problem); return; }
    }
    const body = action === 'rename' ? { action, source: selected?.path, destination: path } : { action, path };
    setBusy(true); setError(null);
    try { await request(`projects/${encodeURIComponent(project)}/tree`, body); if (action === 'create_file') onOpen(path); setAction(null); setSelected(null); setRound((value) => value + 1); onChanged?.(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); if (action === 'delete') { setRound((value) => value + 1); onChanged?.(); } }
    finally { setBusy(false); }
  };
  const label = action === 'create_file' ? 'File path' : action === 'create_directory' ? 'Folder path' : action === 'delete' ? 'Confirm deletion' : 'New path';
  return <section className="c-file-tree" aria-label="File tree">
    {/* One row of named 28px icon buttons (run 5 frame 181: five worded buttons wrapped to two rows at 900px). */}
    <div className="c-crow c-file-acts" role="toolbar" aria-label="File actions">
      <button className="c-ib" type="button" aria-label="Refresh files" data-tip="Refresh files" onClick={() => { setRound((value) => value + 1); onChanged?.(); }}><RefreshCw size={14} aria-hidden="true" /></button>
      {!readOnly && <><button className="c-ib" type="button" aria-label="New file" data-tip="New file" onClick={() => begin('create_file')}><FilePlus size={14} aria-hidden="true" /></button>
      <button className="c-ib" type="button" aria-label="New folder" data-tip="New folder" onClick={() => begin('create_directory')}><FolderPlus size={14} aria-hidden="true" /></button>
      <button className="c-ib" type="button" aria-label="Rename" data-tip={selected ? 'Rename' : 'Rename: pick a file or folder first'} disabled={!selected} onClick={() => begin('rename')}><Pencil size={14} aria-hidden="true" /></button>
      <button className="c-ib" type="button" aria-label="Delete" data-tip={selected ? 'Delete' : 'Delete: pick a file or folder first'} disabled={!selected} onClick={() => begin('delete')}><Trash2 size={14} aria-hidden="true" /></button></>}
    </div>
    {selected && <p className="c-meta">Selected: {selected.path}</p>}
    {action && <div role="group" aria-label={label}>
      {action === 'delete' ? <p>Permanently delete {path}{selected?.kind === 'directory' ? ' and everything inside it' : ''}?</p> : <label>{label} <input className="c-field" value={path} disabled={busy} onChange={(event) => setPath(event.target.value)} /></label>}
      <Button variant="default" type="button" disabled={busy || !path.trim()} onClick={() => void submit()}>{action === 'create_file' ? 'Create file' : action === 'create_directory' ? 'Create folder' : action === 'delete' ? 'Delete permanently' : 'Rename item'}</Button>
      <Button variant="default" type="button" autoFocus={action === 'delete'} disabled={busy} onClick={() => setAction(null)}>Cancel</Button>
    </div>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    <FolderContents key={`${project}:${round}`} project={project} folder="" onOpen={onOpen} onSelect={setSelected} statuses={statuses} />
  </section>;
}

/** Git indicators describe the whole working tree, not a task's authorship. */
export function ProjectFileTree({ project, onOpen, beforeRename, readOnly = false }: { project: string; onOpen: (path: string) => void; beforeRename?: (source: string) => string | null; readOnly?: boolean }) {
  const [statuses, setStatuses] = useState<Statuses>({});
  const [unavailable, setUnavailable] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setStatuses({}); setUnavailable(false);
    void request<{ entries: Statuses }>(`projects/${encodeURIComponent(project)}/tree-status`)
      .then((result) => { if (active) setStatuses(result.entries); })
      .catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [project, revision]);
  return <>{unavailable && <p className="c-meta">Git status is unavailable for this project.</p>}
    <FileTree project={project} onOpen={onOpen} beforeRename={beforeRename} readOnly={readOnly} statuses={statuses} onChanged={() => setRevision((value) => value + 1)} />
  </>;
}

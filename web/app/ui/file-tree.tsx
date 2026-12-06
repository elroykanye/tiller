'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from 'lucide-react';
import { request } from '../../lib/runner';

type Entry = { path: string; kind: 'directory' | 'file' };
function FolderContents({ project, folder, onOpen, onSelect }: { project: string; folder: string; onOpen: (path: string) => void; onSelect: (entry: Entry) => void }) {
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
  if (error) return <div><p role="alert" className="c-meta">{error}</p><button className="c-btn" type="button" onClick={() => setRound((value) => value + 1)}>Retry folder</button></div>;
  if (!entries) return <p className="c-meta">Reading folder…</p>;
  if (!entries.length) return <p className="c-meta">Empty folder.</p>;
  return <ul className="c-palette-list" aria-label={folder ? `Files in ${folder}` : 'Project files'}>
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
          <span>{name}</span>
        </button>
        {entry.kind === 'directory' && open && <FolderContents project={project} folder={entry.path} onOpen={onOpen} onSelect={onSelect} />}
      </li>;
    })}
    {entries.length > shown && <li><button className="c-btn" type="button" onClick={() => setShown((count) => count + 100)}>Show more ({entries.length - shown} remaining)</button> <button className="c-btn" type="button" onClick={() => setShown(entries.length)}>Show all</button></li>}
  </ul>;
}
export function FileTree({ project, onOpen, beforeRename }: { project: string; onOpen: (path: string) => void; beforeRename?: (source: string) => string | null }) {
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
    try { await request(`projects/${encodeURIComponent(project)}/tree`, body); setAction(null); setSelected(null); setRound((value) => value + 1); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); if (action === 'delete') setRound((value) => value + 1); }
    finally { setBusy(false); }
  };
  const label = action === 'create_file' ? 'File path' : action === 'create_directory' ? 'Folder path' : action === 'delete' ? 'Confirm deletion' : 'New path';
  return <section className="c-file-tree" aria-label="File tree">
    <div className="c-crow" style={{ flexWrap: 'wrap' }}>
      <button className="c-btn" type="button" onClick={() => setRound((value) => value + 1)}>Refresh files</button>
      <button className="c-btn" type="button" onClick={() => begin('create_file')}>New file</button>
      <button className="c-btn" type="button" onClick={() => begin('create_directory')}>New folder</button>
      <button className="c-btn" type="button" disabled={!selected} onClick={() => begin('rename')}>Rename</button>
      <button className="c-btn" type="button" disabled={!selected} onClick={() => begin('delete')}>Delete</button>
    </div>
    {selected && <p className="c-meta">Selected: {selected.path}</p>}
    {action && <div role="group" aria-label={label}>
      {action === 'delete' ? <p>Permanently delete {path}{selected?.kind === 'directory' ? ' and everything inside it' : ''}?</p> : <label>{label} <input className="c-field" value={path} disabled={busy} onChange={(event) => setPath(event.target.value)} /></label>}
      <button className="c-btn" type="button" disabled={busy || !path.trim()} onClick={() => void submit()}>{action === 'create_file' ? 'Create file' : action === 'create_directory' ? 'Create folder' : action === 'delete' ? 'Delete permanently' : 'Rename item'}</button>
      <button className="c-btn" type="button" disabled={busy} onClick={() => setAction(null)}>Cancel</button>
    </div>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    <FolderContents key={`${project}:${round}`} project={project} folder="" onOpen={onOpen} onSelect={setSelected} />
  </section>;
}

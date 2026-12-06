'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, Folder, FolderOpen } from 'lucide-react';
import { request } from '../../lib/runner';

type Entry = { path: string; kind: 'directory' | 'file' };
function FolderContents({ project, folder, onOpen }: { project: string; folder: string; onOpen: (path: string) => void }) {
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
          if (entry.kind === 'file') onOpen(entry.path);
          else setExpanded((current) => open ? current.filter((item) => item !== entry.path) : [...current, entry.path]);
        }}>
          {entry.kind === 'directory' ? <>{open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}{open ? <FolderOpen size={15} aria-hidden="true" /> : <Folder size={15} aria-hidden="true" />}</> : <File size={15} aria-hidden="true" />}
          <span>{name}</span>
        </button>
        {entry.kind === 'directory' && open && <FolderContents project={project} folder={entry.path} onOpen={onOpen} />}
      </li>;
    })}
    {entries.length > shown && <li><button className="c-btn" type="button" onClick={() => setShown((count) => count + 100)}>Show more ({entries.length - shown} remaining)</button> <button className="c-btn" type="button" onClick={() => setShown(entries.length)}>Show all</button></li>}
  </ul>;
}
export function FileTree({ project, onOpen }: { project: string; onOpen: (path: string) => void }) {
  const [round, setRound] = useState(0);
  return <section className="c-file-tree" aria-label="File tree">
    <button className="c-btn" type="button" onClick={() => setRound((value) => value + 1)}>Refresh files</button>
    <FolderContents key={`${project}:${round}`} project={project} folder="" onOpen={onOpen} />
  </section>;
}

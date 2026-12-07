'use client';
// The side panels that read the engine: the project's files with a file view and search in file contents. The terminal
// is a real shell (interactive-terminal.tsx). The accounts teams use are in Settings, Connectors (connectors.tsx).
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { ArrowLeft } from 'lucide-react';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const Problem = ({ text }: { text: string }) => <p className="c-meta" role="alert">{text}</p>;

/** The project's files, narrowed by a filter; picking one shows its text. */
export function FilesPanel({ project, open = null }: { project: string; open?: string | null }) {
  const [paths, setPaths] = useState<string[] | null>(null);
  const [filter, setFilter] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [file, setFile] = useState<{ path: string; text?: string; problem?: string } | null>(null);

  useEffect(() => {
    let live = true;
    request<{ paths: string[] }>(`projects/${project}/files`)
      .then((r) => { if (live) setPaths(r.paths); })
      .catch((e: unknown) => { if (live) setProblem(message(e)); });
    return () => { live = false; };
  }, [project]);

  const show = useCallback((path: string) => {
    setFile({ path });
    request<{ text: string }>(`projects/${project}/files?${new URLSearchParams({ path })}`)
      .then((r) => setFile((f) => (f?.path === path ? { path, text: r.text } : f)))
      .catch((e: unknown) => setFile((f) => (f?.path === path ? { path, problem: message(e) } : f)));
  }, [project]);
  useEffect(() => { if (open) show(open); }, [open, show]);

  if (file) {
    return (
      <section aria-label={file.path}>
        <Button variant="subtle" size="compact-sm" w="auto" style={{ alignSelf: 'flex-start' }} leftSection={<ArrowLeft size={14} aria-hidden="true" />} onClick={() => setFile(null)}>Back to files</Button>
        <p className="c-label"><code>{file.path}</code></p>
        {file.problem ? <Problem text={file.problem} />
          : file.text === undefined ? <p className="c-meta">Reading…</p>
            : <div className="c-diff"><div className="c-diff-text">{file.text}</div></div>}
      </section>
    );
  }
  const shown = (paths ?? []).filter((p) => p.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <>
      <input type="search" className="c-field" aria-label="Filter files" placeholder="Filter files" value={filter} onChange={(e) => setFilter(e.target.value)} />
      {problem ? <Problem text={problem} /> : !paths ? <p className="c-meta">Reading the project’s files…</p> : (
        <>
          <ul className="c-palette-list" aria-label="Project files">
            {shown.slice(0, 500).map((p) => (
              <li key={p}><button type="button" className="c-task" onClick={() => show(p)}><code>{p}</code></button></li>
            ))}
          </ul>
          {shown.length === 0 && <p className="c-meta">{filter ? 'No matching files.' : 'No files to show.'}</p>}
          {shown.length > 500 && <p className="c-meta">Showing 500 of {shown.length}. Narrow the filter to see the rest.</p>}
        </>
      )}
    </>
  );
}

type Hit = { path: string; line: number; excerpt: string };

/** Search in file contents, with an optional path filter (for example ext:ts); a hit opens the file. */
export function SearchPanel({ project, onOpen }: { project: string; onOpen: (path: string, line: number) => void }) {
  const [query, setQuery] = useState('');
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ hits: Hit[]; limited: boolean; incomplete?: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim() || busy) return;
    setBusy(true); setProblem(null); setResult(null);
    try { setResult(await request(`projects/${project}/search?${new URLSearchParams({ query, path })}`)); }
    catch (failure) { setProblem(message(failure)); }
    finally { setBusy(false); }
  };
  return (
    <>
      <form onSubmit={(e) => void search(e)}>
        <input type="search" className="c-field" aria-label="Search file contents" placeholder="Text to find" value={query} maxLength={256} onChange={(e) => setQuery(e.target.value)} />
        <div className="c-crow">
          <input className="c-field" aria-label="Filter paths" placeholder="Filter paths, such as ext:ts" value={path} maxLength={256} onChange={(e) => setPath(e.target.value)} />
          <Button variant="default" type="submit" disabled={busy || !query.trim()}>{busy ? 'Searching…' : 'Search'}</Button>
        </div>
      </form>
      {problem && <Problem text={problem} />}
      {result && result.hits.length === 0 && <p className="c-meta">{result.incomplete ? 'No matches in the files searched.' : 'No matches.'}</p>}
      {result && result.hits.length > 0 && (
        <ul className="c-palette-list" aria-label="Matches">
          {result.hits.map((h) => (
            <li key={`${h.path}:${h.line}`}>
              <button type="button" className="c-task" onClick={() => onOpen(h.path, h.line)}>
                <span className="c-task-title"><code>{h.path}:{h.line}</code></span>
                <span className="c-meta">{h.excerpt}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {result?.limited && <p className="c-meta">Showing the first 200 matches. Narrow the search to see the rest.</p>}
      {result?.incomplete && <p className="c-meta">Some files or folders were not searched. Results may be incomplete.</p>}
    </>
  );
}

type Line = { command: string; output?: string; success?: boolean; problem?: string };

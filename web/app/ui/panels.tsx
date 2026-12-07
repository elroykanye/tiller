'use client';
// The side panels that read the engine: the project's files with a file view, search in file contents, one-shot
// terminal commands in the project folder, and the integrations teams use (GitHub, Slack, Jira, Gmail).
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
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
          <button type="submit" className="c-btn" disabled={busy || !query.trim()}>{busy ? 'Searching…' : 'Search'}</button>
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

/** One command at a time in the project folder (25 seconds at most), with its output kept below. */
export function TerminalPanel({ project }: { project: string }) {
  const [command, setCommand] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { log.current?.scrollTo?.({ top: log.current.scrollHeight }); }, [lines]);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text || busy) return;
    setCommand(''); setBusy(true);
    setLines((l) => [...l, { command: text }]);
    const done = (patch: Partial<Line>) => setLines((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, ...patch } : x)));
    try { done(await request<{ success: boolean; output: string }>(`projects/${project}/terminal`, { command: text })); }
    catch (failure) { done({ problem: message(failure) }); }
    finally { setBusy(false); }
  };
  return (
    <>
      <p className="c-meta">Each command runs on its own in the project folder, for up to 25 seconds.</p>
      <div ref={log} className="c-diff" role="log" aria-label="Terminal output">
        {lines.map((l, i) => (
          <div key={i} className="c-diff-text">
            {`$ ${l.command}\n`}{l.output ?? ''}
            {l.problem && <span role="alert">{l.problem}</span>}
            {l.success === false && <span className="c-meta">{'\n'}Exited with an error</span>}
            {l.output === undefined && !l.problem && <span className="c-meta">Running…</span>}
          </div>
        ))}
      </div>
      <form className="c-crow" onSubmit={(e) => void run(e)}>
        <input className="c-field" aria-label="Command" placeholder="git status" autoComplete="off" value={command} maxLength={1024} onChange={(e) => setCommand(e.target.value)} />
        <button type="submit" className="c-btn" disabled={busy || !command.trim()}>Run</button>
      </form>
    </>
  );
}

type Tool = 'github' | 'slack' | 'jira' | 'gmail';
type Status = { available: boolean; connected: boolean; pending: boolean; url?: string | null; error?: string | null };
const TOOLS: [Tool, string][] = [['github', 'GitHub'], ['slack', 'Slack'], ['jira', 'Jira'], ['gmail', 'Gmail']];

/** The accounts teams use. Connecting opens the provider's sign-in; the panel follows it until it connects. */
export function IntegrationsPanel() {
  const [status, setStatus] = useState<Partial<Record<Tool, Status>> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useCallback(() => request<Partial<Record<Tool, Status>>>('integrations')
    .then((s) => { setStatus(s); setProblem(null); })
    .catch((e: unknown) => setProblem(message(e))), []);
  useEffect(() => { void read(); }, [read]);
  const waiting = TOOLS.some(([t]) => status?.[t]?.pending);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void read(), 1500);
    return () => clearInterval(timer);
  }, [waiting, read]);
  const act = async (tool: Tool, action: 'start' | 'disconnect' | 'cancel') => {
    try {
      const { status: next } = await request<{ status: Status }>(`integrations/${tool}`, { action });
      setStatus((s) => ({ ...s, [tool]: next }));
      if (action === 'start' && next.url && window.location.protocol === 'tiller:') {
        await request('desktop/open-sign-in', { url: next.url }, { 'x-tiller-desktop': 'open-sign-in' });
      }
    } catch (e) { setProblem(message(e)); }
  };
  if (!status) return problem ? <Problem text={problem} /> : <p className="c-meta">Reading the integrations…</p>;
  return (
    <>
      {TOOLS.map(([tool, name]) => {
        const s = status[tool];
        return (
          <div key={tool} role="group" aria-label={name} className="c-palette-item">
            <span><b>{name}</b>{s?.error && <span className="c-meta"> · {s.error}</span>}</span>
            {!s?.available ? <span className="c-meta">Not available in this build</span>
              : s.connected ? <span className="c-crow">Connected <button type="button" className="c-btn" onClick={() => void act(tool, 'disconnect')}>Disconnect {name}</button></span>
                : s.pending ? <button type="button" className="c-btn" onClick={() => void act(tool, 'cancel')}>Cancel</button>
                  : <button type="button" className="c-btn" onClick={() => void act(tool, 'start')}>Connect {name}</button>}
          </div>
        );
      })}
      {TOOLS.map(([tool, name]) => status[tool]?.pending && status[tool]?.url && (
        <p key={tool} className="c-meta"><a href={status[tool]!.url!} target="_blank" rel="noreferrer">Continue connecting {name} in your browser</a></p>
      ))}
      {problem && <Problem text={problem} />}
    </>
  );
}

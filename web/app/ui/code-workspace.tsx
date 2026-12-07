'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { CodeEditor } from './code-editor';
import { ProjectFileTree } from './file-tree';
import { ArrowLeft, X } from 'lucide-react';
import { Button } from '@mantine/core';

type Tab = { path: string; dirty: boolean };

/** Holds open editors in the DOM so switching files preserves unsaved text. */
type Props = { project: string; initialPath?: string | null; initialLine?: number | null; navigationKey?: number; onOpenFilesChange?: (project: string, paths: string[]) => void; onSelection?: (action: string, path: string, text: string, fromLine: number, toLine: number) => void;
  /** Shown when Code opened with no task selected: a way back, at the left end of the tab row. */
  onBack?: () => void };
export function CodeWorkspace(props: Props) {
  const [projects, setProjects] = useState([props.project]);
  useEffect(() => setProjects((current) => current.includes(props.project) ? current : [...current, props.project]), [props.project]);
  return <>{projects.map((project) => <div key={project} hidden={project !== props.project}>
    <CodeProjectWorkspace project={project} initialPath={project === props.project ? props.initialPath : null} initialLine={project === props.project ? props.initialLine : null} navigationKey={props.navigationKey} onOpenFilesChange={props.onOpenFilesChange} onSelection={props.onSelection} onBack={props.onBack} activeProject={project === props.project} />
  </div>)}</>;
}

function CodeProjectWorkspace({ project, initialPath, initialLine, navigationKey, onOpenFilesChange, onSelection, onBack, activeProject }: Props & { activeProject: boolean }) {
  const quickOpen = useRef<HTMLInputElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [limited, setLimited] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [searching, setSearching] = useState(false);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const openFilesChange = useRef(onOpenFilesChange);
  openFilesChange.current = onOpenFilesChange;
  useEffect(() => { if (activeProject) openFilesChange.current?.(project, tabs.map((tab) => tab.path)); }, [project, tabs, activeProject]);
  const [active, setActive] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeProject) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p' && quickOpen.current && !quickOpen.current.closest('[hidden]')) {
        event.preventDefault();
        quickOpen.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeProject]);

  useEffect(() => {
    const query = filter.trim();
    setPaths([]); setLimited(false); setIncomplete(false); setError(null);
    if (!query) { setSearching(false); return; }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      void request<{ paths: string[]; limited: boolean; incomplete?: boolean }>(`projects/${encodeURIComponent(project)}/find-files?${new URLSearchParams({ query })}`, undefined, undefined, controller.signal)
        .then((result) => { if (!controller.signal.aborted) { setPaths(result.paths); setLimited(result.limited); setIncomplete(Boolean(result.incomplete)); } })
        .catch((problem: unknown) => { if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : String(problem)); })
        .finally(() => { if (!controller.signal.aborted) setSearching(false); });
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [project, filter]);

  useEffect(() => {
    if (!initialPath) return;
    setTabs((current) => current.some((tab) => tab.path === initialPath) ? current : [...current, { path: initialPath, dirty: false }]);
    setActive(initialPath);
  }, [project, initialPath, navigationKey]);

  const open = (path: string) => {
    setTabs((current) => current.some((tab) => tab.path === path) ? current : [...current, { path, dirty: false }]);
    setActive(path);
  };
  const close = (path: string) => {
    const remaining = tabs.filter((tab) => tab.path !== path);
    setTabs(remaining);
    if (active === path) setActive(remaining.at(-1)?.path ?? null);
    setClosing(null);
  };

  const beforeRename = (source: string) => tabs.some((tab) => tab.path === source || tab.path.startsWith(`${source}/`)) ? 'Close open files in this item before changing it. Save or discard any changes first.' : null;
  const name = (path: string) => path.split('/').pop() || path;

  // The open file's tab is scrolled into the strip, so the file you are reading is never a tab out of sight (frame 162-900).
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    [...(tabStrip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].find((t) => t.getAttribute('aria-label') === active)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);
  return <section aria-label="Code workspace" className="c-code">
    {/* prototype .etabs: one row of open files on the surface, the active one raised; finding a file sits at its end. */}
    <div className="c-etabs">
      {onBack && <div className="c-etabs-back"><Button variant="subtle" size="compact-sm" w="auto" style={{ alignSelf: 'flex-start' }} leftSection={<ArrowLeft size={14} aria-hidden="true" />} onClick={onBack}>Back</Button></div>}
      <div ref={tabStrip} role="tablist" aria-label="Open files" className="c-etabs-list">
        {tabs.map((tab) => <span key={tab.path} className="c-etab" data-active={active === tab.path ? 'true' : 'false'}>
          <button type="button" role="tab" aria-selected={active === tab.path} aria-label={tab.path} data-tip={tab.path} onClick={() => setActive(tab.path)}>
            {name(tab.path)}{tab.dirty && <span className="c-etab-dot" aria-hidden="true" />}
          </button>
          <button type="button" className="c-etab-x" aria-label={`Close ${tab.path}`} onClick={() => tab.dirty ? setClosing(tab.path) : close(tab.path)}><X size={12} aria-hidden="true" /></button>
        </span>)}
      </div>
      <div className="c-etabs-tools">
        <input ref={quickOpen} className="c-field c-etabs-find" type="search" aria-label="Find a file to open" placeholder="Find a file  ·  Ctrl P" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {tabs.length > 0 && <details className="c-code-browse" open={browsing} onToggle={(event) => setBrowsing((event.currentTarget as HTMLDetailsElement).open)}>
          <summary className="c-code-browse-btn">Browse folders</summary>
          <div className="c-code-pop"><ProjectFileTree project={project} onOpen={(path) => { open(path); setBrowsing(false); }} beforeRename={beforeRename} /></div>
        </details>}
      </div>
    </div>
    {(error || searching || filter) && <div className="c-code-results">
      {error && <p role="alert" className="c-meta">{error}</p>}
      {searching && <p className="c-meta">Searching file names…</p>}
      {filter && limited && <p className="c-meta">Search reached its limit. Refine the name or browse folders for more files.</p>}
      {filter && incomplete && <p className="c-meta">Some folders could not be searched. Browse the tree to inspect them.</p>}
      {filter && <ul className="c-palette-list" aria-label="Matching files">
        {paths.map((path) => <li key={path}>
          <button type="button" className="c-task" onClick={() => { open(path); setFilter(''); }}>{path}</button>
        </li>)}
      </ul>}
    </div>}
    {/* With no file open the tree is the way in, so it is shown open; once a file is open it folds under Browse folders. */}
    {tabs.length === 0 && <div className="c-code-pad">
      <ProjectFileTree project={project} onOpen={(path) => { open(path); setBrowsing(false); }} beforeRename={beforeRename} />
      <p className="c-empty">Find a file to open in the editor.</p>
    </div>}
    {tabs.map((tab) => <div key={tab.path} className="c-code-editor" hidden={active !== tab.path}>
      <CodeEditor project={project} path={tab.path} initialLine={initialPath === tab.path ? initialLine : null} navigationKey={initialPath === tab.path ? navigationKey : undefined} onSelection={onSelection} onDirtyChange={(dirty) => setTabs((current) => current.map((item) => item.path === tab.path ? { ...item, dirty } : item))} />
    </div>)}
    {closing && <div role="dialog" aria-modal="true" aria-label="Discard unsaved changes" className="c-code-confirm">
      <p>Discard unsaved changes to {closing}?</p>
      <Button variant="default" type="button" autoFocus onClick={() => setClosing(null)}>Keep editing</Button>
      <Button variant="default" type="button" onClick={() => close(closing)}>Discard changes</Button>
    </div>}
  </section>;
}

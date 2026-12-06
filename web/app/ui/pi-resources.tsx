'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';

type Resource = { kind: string; name?: string | null; path?: string | null; scope?: string | null; status: string; description?: string | null; selected_path?: string | null };
type Inventory = { resources: Resource[]; diagnostics: Resource[]; active_tools: string[]; truncated: boolean; provider?: string | null; model?: string | null; observed_at?: number | null };
type Project = { id: string; name: string; archived?: boolean };

export function PiResources() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [project, setProject] = useState('');
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void request<{ projects: Project[] }>('state').then((result) => { if (live) setProjects(result.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!project) { setInventory(null); setLoaded(false); return; }
    let live = true;
    setLoaded(false); setError(null); setInventory(null);
    void request<{ inventory: Inventory | null }>(`projects/${encodeURIComponent(project)}/pi/resources`)
      .then((result) => { if (live) { setInventory(result.inventory); setLoaded(true); } })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project, round]);
  const matches = (item: Resource) => [item.kind, item.name, item.path, item.status, item.scope].some((field) => field?.toLowerCase().includes(filter.toLowerCase()));
  return <section aria-label="Pi project resources">
    <label className="c-field-row">Project <select className="c-field" aria-label="Project" value={project} onChange={(event) => setProject(event.target.value)}>
      <option value="">Choose project</option>{projects?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {project && <button type="button" className="c-btn" onClick={() => setRound((value) => value + 1)}>Refresh resources</button>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {project && !loaded && !error && <p className="c-meta">Reading Pi resources…</p>}
    {loaded && !inventory && <p className="c-meta">Pi has not reported a resource inventory for this project yet. Start a Pi session in the project and check again.</p>}
    {inventory && <>
      <p className="c-meta">{inventory.provider ?? 'Provider not reported'}{inventory.model ? ` · ${inventory.model}` : ''}{inventory.observed_at ? ` · Observed ${new Date(inventory.observed_at * 1000).toLocaleString()}` : ' · Observation time not reported'}</p>
      <label>Filter resources <input className="c-field" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
      <h3 className="c-group-label">Loaded and discovered</h3>
      {inventory.resources.filter(matches).length === 0 && <p className="c-meta">No matching resources reported.</p>}
      <ul>{inventory.resources.filter(matches).map((item, index) => <li key={`${item.path ?? item.name}:${index}`}>
        <b>{item.name ?? item.kind}</b> · {item.kind} · <span>{item.status}</span>{item.scope && <> · {item.scope}</>}
        {item.path && <div><code>{item.path}</code></div>}{item.description && <p className="c-meta">{item.description}</p>}
      </li>)}</ul>
      {inventory.diagnostics.length > 0 && <><h3 className="c-group-label">Diagnostics</h3><ul>{inventory.diagnostics.map((item, index) => <li key={index}>{item.status} · {item.path ?? item.name ?? item.kind} {item.description}</li>)}</ul></>}
      {inventory.truncated && <p className="c-meta">Pi reported a truncated inventory.</p>}
      <h3 className="c-group-label">Active tools</h3><p>{inventory.active_tools.join(', ') || 'No active tools reported.'}</p>
    </>}
  </section>;
}

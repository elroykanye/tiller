'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Project = { id: string; name: string; archived?: boolean };
type Field = { key: string; label: string; kind: 'number' | 'boolean' | 'transport' };
const fields: Field[] = [
  { key: 'compaction.reserveTokens', label: 'Reserved compaction tokens', kind: 'number' },
  { key: 'compaction.keepRecentTokens', label: 'Recent compaction tokens', kind: 'number' },
  { key: 'compaction.enabled', label: 'Automatic compaction', kind: 'boolean' },
  { key: 'retry.enabled', label: 'Automatic retry', kind: 'boolean' },
  { key: 'retry.maxRetries', label: 'Maximum retries', kind: 'number' },
  { key: 'retry.baseDelayMs', label: 'Retry base delay (ms)', kind: 'number' },
  { key: 'retry.maxAgentDelayMs', label: 'Maximum retry delay (ms)', kind: 'number' },
  { key: 'retry.provider.maxRetries', label: 'Provider retry limit', kind: 'number' },
  { key: 'retry.provider.timeoutMs', label: 'Provider timeout (ms)', kind: 'number' },
  { key: 'retry.provider.maxRetryDelayMs', label: 'Provider maximum delay (ms)', kind: 'number' },
  { key: 'transport', label: 'Transport', kind: 'transport' },
  { key: 'httpIdleTimeoutMs', label: 'HTTP idle timeout (ms)', kind: 'number' },
  { key: 'websocketConnectTimeoutMs', label: 'WebSocket connection timeout (ms)', kind: 'number' },
];
export function PiProjectOptions() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState('');
  const [key, setKey] = useState(fields[0].key);
  const [value, setValue] = useState('');
  const [modelInput, setModelInput] = useState('');
  const [model, setModel] = useState('');
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const field = fields.find((item) => item.key === key)!;
  useEffect(() => {
    let live = true;
    void request<{ projects: Project[] }>('state').then((data) => { if (live) setProjects(data.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!project) { setVersion(null); return; }
    let live = true;
    setVersion(null); setError(null); setSaved(false);
    void request<{ value: unknown; version: string }>(`projects/${encodeURIComponent(project)}/pi/setting`, { key, ...(model && key.startsWith('compaction.') && key !== 'compaction.enabled' ? { model } : {}) })
      .then((data) => { if (live) { setVersion(data.version); setValue(data.value == null ? '' : String(data.value)); } })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project, key, model]);
  const save = async (reset = false) => {
    if (!project || !version || busy) return;
    const next = reset || value === '' ? null : field.kind === 'number' ? Number(value) : field.kind === 'boolean' ? value === 'true' : value;
    setBusy(true); setError(null); setSaved(false);
    try {
      const result = await request<{ value: unknown; version: string }>(`projects/${encodeURIComponent(project)}/pi/setting`, { key, version, value: next, ...(model && key.startsWith('compaction.') && key !== 'compaction.enabled' ? { model } : {}) });
      setVersion(result.version); setValue(result.value == null ? '' : String(result.value)); setSaved(true);
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  return <section className="c-controls" aria-label="Pi project overrides">
    <p className="c-meta">Overrides are stored in the project's Pi settings. An empty value inherits Pi's other settings.</p>
    <label className="c-field-row">Project <select className="c-field" aria-label="Project" disabled={busy} value={project} onChange={(event) => setProject(event.target.value)}><option value="">Choose project</option>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <label className="c-field-row">Setting <select className="c-field" aria-label="Setting" disabled={busy} value={key} onChange={(event) => setKey(event.target.value)}>{fields.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
    {key.startsWith('compaction.') && key !== 'compaction.enabled' && <div className="c-field-row"><label>Model (optional) <input className="c-field" aria-label="Model override" placeholder="provider/model" value={modelInput} disabled={busy} onChange={(event) => setModelInput(event.target.value)} /></label>
      <Button variant="default" type="button" disabled={busy || (modelInput !== '' && !/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:/-]+$/.test(modelInput))} onClick={() => setModel(modelInput)}>Open model setting</Button></div>}
    {model && key.startsWith('compaction.') && key !== 'compaction.enabled' && <p className="c-meta">Model override: {model}</p>}
    {project && !version && !error && <p className="c-meta">Reading the project setting…</p>}
    {version && <>
      <label className="c-field-row">Value {field.kind === 'number'
        ? <input className="c-field" aria-label="Value" type="number" min="0" disabled={busy} placeholder="Inherit" value={value} onChange={(event) => { setValue(event.target.value); setSaved(false); }} />
        : <select className="c-field" aria-label="Value" disabled={busy} value={value} onChange={(event) => { setValue(event.target.value); setSaved(false); }}><option value="">Inherit</option>{(field.kind === 'boolean' ? ['true', 'false'] : ['auto', 'sse', 'websocket', 'websocket-cached']).map((item) => <option key={item} value={item}>{item}</option>)}</select>}
      </label>
      <Button variant="default" type="button" disabled={busy} onClick={() => void save()}>Save project override</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => void save(true)}>Reset override</Button>
    </>}
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Project setting saved.</p>}
  </section>;
}

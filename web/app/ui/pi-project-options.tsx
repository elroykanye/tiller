'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Num, Text } from './settings-parts';

type Project = { id: string; name: string; archived?: boolean };
type Setting = { key: string; label: string; kind: 'number' | 'boolean' | 'transport'; unit?: string };
const fields: Setting[] = [
  { key: 'compaction.reserveTokens', label: 'Reserved compaction tokens', kind: 'number' },
  { key: 'compaction.keepRecentTokens', label: 'Recent compaction tokens', kind: 'number' },
  { key: 'compaction.enabled', label: 'Automatic compaction', kind: 'boolean' },
  { key: 'retry.enabled', label: 'Automatic retry', kind: 'boolean' },
  { key: 'retry.maxRetries', label: 'Maximum retries', kind: 'number' },
  { key: 'retry.baseDelayMs', label: 'Retry base delay', kind: 'number', unit: 'ms' },
  { key: 'retry.maxAgentDelayMs', label: 'Maximum retry delay', kind: 'number', unit: 'ms' },
  { key: 'retry.provider.maxRetries', label: 'Provider retry limit', kind: 'number' },
  { key: 'retry.provider.timeoutMs', label: 'Provider timeout', kind: 'number', unit: 'ms' },
  { key: 'retry.provider.maxRetryDelayMs', label: 'Provider maximum delay', kind: 'number', unit: 'ms' },
  { key: 'transport', label: 'Transport', kind: 'transport' },
  { key: 'httpIdleTimeoutMs', label: 'HTTP idle timeout', kind: 'number', unit: 'ms' },
  { key: 'websocketConnectTimeoutMs', label: 'WebSocket connection timeout', kind: 'number', unit: 'ms' },
];
/** Overrides for one project. Inside Settings the project is chosen in the page header and passed in; alone, the page
 *  offers its own choice. */
export function PiProjectOptions({ project: given }: { project?: string } = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [own, setOwn] = useState('');
  const project = given ?? own;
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
    if (given !== undefined) return;
    let live = true;
    void request<{ projects: Project[] }>('state').then((data) => { if (live) setProjects(data.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given]);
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
  const compactionModel = key.startsWith('compaction.') && key !== 'compaction.enabled';
  return <section className="c-controls" aria-label="Pi project overrides">
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={busy} onChange={setOwn} data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    <Field label="Setting"><Choice label="Setting" value={key} disabled={busy} onChange={setKey} data={fields.map((item) => ({ value: item.key, label: item.label }))} /></Field>
    {compactionModel && <Field label="For one model" hint="Optional. Leave empty for every model.">
      <div className="c-sinline"><Text label="Model override" placeholder="provider/model" value={modelInput} disabled={busy} onChange={setModelInput} />
        <Button variant="default" type="button" disabled={busy || (modelInput !== '' && !/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:/-]+$/.test(modelInput))} onClick={() => setModel(modelInput)}>Open model setting</Button></div>
    </Field>}
    {model && compactionModel && <p className="c-meta">Model override: {model}</p>}
    {project && !version && !error && <p className="c-meta">Reading the project setting…</p>}
    {version && <>
      <Field label="Value">{field.kind === 'number'
        ? <Num label="Value" value={value === '' ? undefined : Number(value)} min={0} unit={field.unit} disabled={busy} placeholder="Inherit" onChange={(v) => { setValue(v === undefined ? '' : String(v)); setSaved(false); }} />
        : <Choice label="Value" value={value || '__inherit__'} disabled={busy} onChange={(v) => { setValue(v === '__inherit__' ? '' : v); setSaved(false); }}
          data={[{ value: '__inherit__', label: 'Inherit' }, ...(field.kind === 'boolean' ? [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }]
            : [{ value: 'auto', label: 'Automatic' }, { value: 'sse', label: 'Server-sent events' }, { value: 'websocket', label: 'WebSocket' }, { value: 'websocket-cached', label: 'Cached WebSocket' }])]} />}
      </Field>
      <Actions>
        <Button variant="filled" type="button" disabled={busy} onClick={() => void save()}>Save project override</Button>
        <Button variant="default" type="button" disabled={busy} onClick={() => void save(true)}>Reset override</Button>
      </Actions>
    </>}
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Project setting saved.</p>}
  </section>;
}

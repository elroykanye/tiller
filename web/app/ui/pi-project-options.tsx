'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Num, Text } from './settings-parts';
import { validCompactionModel } from './pi-model-id';
import { useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Project = { id: string; name: string; archived?: boolean };
type Setting = { key: string; label: string; kind: 'number' | 'boolean' | 'transport'; unit?: string };
type Draft = { value: string; version: string };
// These values are kept only in this window's memory, and only until saved or discarded.
const drafts = new Map<string, Draft>();
type SaveOperation = { pending: boolean; message?: string; error?: string };
const operations = new Map<string, SaveOperation>();
const listeners = new Set<() => void>();
function setOperation(id: string, operation: SaveOperation) { operations.set(id, operation); listeners.forEach((listener) => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function resetProjectOptionOperationsForTests() { operations.clear(); listeners.forEach((listener) => listener()); }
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
export function PiProjectOptions({ project: given, onProjectResources }: { project?: string; onProjectResources?: () => void } = {}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(given === undefined);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsRound, setProjectsRound] = useState(0);
  const [own, setOwn] = useState('');
  const project = given ?? own;
  const [navigation, setNavigation] = useSetupDraft('pi-project-override-navigation');
  const navigationKey = (name: string) => JSON.stringify([project, name]);
  const storedKey = navigation[navigationKey('setting')];
  const key = fields.find((item) => item.key === storedKey)?.key ?? fields[0].key;
  const modelInput = navigation[navigationKey('modelInput')] ?? '';
  const model = navigation[navigationKey('model')] ?? '';
  const setNavigationField = (name: string, value: string) => setNavigation((current) => ({ ...current, [navigationKey(name)]: value }));
  const setKey = (value: string) => setNavigationField('setting', value);
  const setModelInput = (value: string) => setNavigationField('modelInput', value);
  const setModel = (value: string) => setNavigationField('model', value);
  const [value, setValue] = useState('');
  const [version, setVersion] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ id: string; value: string; version: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = fields.find((item) => item.key === key)!;
  const selectedModel = model && key.startsWith('compaction.') && key !== 'compaction.enabled' ? model : '';
  const id = JSON.stringify([project, key, selectedModel]);
  const snapshot = useCallback(() => operations.get(id) ?? null, [id]);
  const operation = useSyncExternalStore(subscribe, snapshot, () => null);
  const saving = busy || !!operation?.pending;
  const wasPending = useRef(operation?.pending ?? false);
  const ownsOperation = useRef(false);
  const currentId = useRef(id);
  currentId.current = id;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    setProjectsLoading(true); setProjectsError(null);
    void boundedSettingsRead<{ projects: Project[] }>('state').then((data) => { if (live) setProjects(data.projects.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setProjectsError(problem instanceof Error ? problem.message : String(problem)); })
      .finally(() => { if (live) setProjectsLoading(false); });
    return () => { live = false; };
  }, [given, projectsRound]);
  useEffect(() => {
    if (!project) { setVersion(null); setLoaded(null); return; }
    let live = true;
    setVersion(null); setLoaded(null); setError(null);
    void boundedSettingsRead<{ value: unknown; version: string }>(`projects/${encodeURIComponent(project)}/pi/setting`, { key, ...(selectedModel ? { model: selectedModel } : {}) })
      .then((data) => { if (live) {
        const actual = data.value == null ? '' : String(data.value);
        const draft = drafts.get(id);
        setLoaded({ id, value: actual, version: data.version });
        setVersion(draft?.version ?? data.version);
        setValue(draft?.value ?? actual);
      } })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); })
      .finally(() => { if (live) setRefreshing(false); });
    return () => { live = false; };
  }, [project, key, selectedModel, id, refresh]);
  useEffect(() => {
    if (wasPending.current && !operation?.pending && !ownsOperation.current) { setRefreshing(true); setRefresh((value) => value + 1); }
    if (!operation?.pending) ownsOperation.current = false;
    wasPending.current = operation?.pending ?? false;
  }, [operation?.pending, id]);
  const ready = loaded?.id === id && version !== null && !refreshing;
  const draft = ready ? drafts.get(id) : undefined;
  const stale = !!draft && !!loaded && draft.version !== loaded.version;
  const limit = key.startsWith('compaction.') ? 1_000_000 : key.endsWith('maxRetries') ? 12 : 3_600_000;
  const invalidNumber = field.kind === 'number' && value !== '' && (!Number.isSafeInteger(Number(value)) || Number(value) < 0 || Number(value) > limit);
  const invalidModel = modelInput !== '' && !validCompactionModel(modelInput);
  const projectDrafts = [...drafts.keys()].flatMap((item) => {
    const [draftProject, draftKey, draftModel] = JSON.parse(item) as [string, string, string];
    const setting = fields.find((field) => field.key === draftKey);
    return draftProject === project && setting ? [{ id: item, setting, model: draftModel }] : [];
  });
  const changeValue = (next: string) => {
    if (!ready || !loaded || !version) return;
    setValue(next);
    if (operation && !operation.pending) setOperation(id, { pending: false });
    if (next === loaded.value && version === loaded.version) drafts.delete(id);
    else drafts.set(id, { value: next, version });
  };
  const save = async (reset = false) => {
    if (!project || !version || !ready || stale || saving || operations.get(id)?.pending || (key.startsWith('compaction.') && key !== 'compaction.enabled' && (modelInput !== model || invalidModel))) return;
    const next = reset || value === '' ? null : field.kind === 'number' ? Number(value) : field.kind === 'boolean' ? value === 'true' : value;
    const savingDraft = drafts.get(id);
    ownsOperation.current = true;
    setBusy(true); setError(null); setOperation(id, { pending: true, message: 'Saving project setting…' });
    try {
      const result = await request<{ value: unknown; version: string }>(`projects/${encodeURIComponent(project)}/pi/setting`, { key, version, value: next, ...(selectedModel ? { model: selectedModel } : {}) });
      if (drafts.get(id) === savingDraft) drafts.delete(id);
      if (mounted.current && currentId.current === id) {
        const actual = result.value == null ? '' : String(result.value);
        setVersion(result.version); setValue(actual); setLoaded({ id, value: actual, version: result.version });
      }
      setOperation(id, { pending: false, message: 'Project setting saved.' });
    } catch (problem) { setOperation(id, { pending: false, error: problem instanceof Error ? problem.message : String(problem) }); }
    finally { if (mounted.current) setBusy(false); }
  };
  const compactionModel = key.startsWith('compaction.') && key !== 'compaction.enabled';
  const unappliedModel = compactionModel && modelInput !== model;
  return <section className="c-controls" aria-label="Pi project overrides">
    <p className="c-meta">Project settings take precedence over Tiller-wide defaults for the same field. For compaction, Pi checks model-specific settings before general settings. Running sessions may need to be reopened to pick up changes.</p>
    <p className="c-meta">Pi uses project settings only when the project is trusted. Check Project resources to review trust for this project.</p>
    {onProjectResources && <Actions><Button variant="default" type="button" onClick={onProjectResources}>Review project trust</Button></Actions>}
    {given === undefined && <Field label="Project"><Choice label="Project" value={project} placeholder="Choose a project" disabled={busy} onChange={setOwn} data={projects.map((item) => ({ value: item.id, label: item.name }))} /></Field>}
    {given === undefined && projectsLoading && <p role="status" className="c-meta">Loading projects…</p>}
    {given === undefined && projectsError && <><p role="alert" className="c-meta">Could not load projects: {projectsError}</p><Button variant="default" type="button" onClick={() => setProjectsRound((value) => value + 1)}>Retry loading projects</Button></>}
    {projectDrafts.length > 0 && <div><p className="c-meta">Unsaved project overrides:</p><Actions>{projectDrafts.map((item) => <Button key={item.id} variant="default" type="button" disabled={busy} onClick={() => setNavigation((current) => ({ ...current, [navigationKey('setting')]: item.setting.key, [navigationKey('model')]: item.model, [navigationKey('modelInput')]: item.model }))}>{`Edit ${item.setting.label}${item.model ? ` · ${item.model}` : ''}`}</Button>)}</Actions></div>}
    <Field label="Setting"><Choice label="Setting" value={key} disabled={busy} onChange={setKey} data={fields.map((item) => ({ value: item.key, label: item.label }))} /></Field>
    {compactionModel && <Field label="For one model" hint="Optional. Leave empty for every model.">
      <div className="c-sinline"><Text label="Model override" placeholder="provider/model" value={modelInput} disabled={busy} onChange={setModelInput} />
        <Button variant="default" type="button" disabled={busy || invalidModel} onClick={() => setModel(modelInput)}>Open model setting</Button></div>
    </Field>}
    {compactionModel && invalidModel && <p className="c-meta" role="alert">Use a provider/model ID of at most 200 bytes.</p>}
    {unappliedModel && !invalidModel && <p className="c-meta">Select Open model setting to apply this model choice before saving or resetting.</p>}
    {model && compactionModel && <p className="c-meta">Model override: {model}</p>}
    {project && !ready && !error && <p className="c-meta">Reading the project setting…</p>}
    {ready && <>
      <Field label="Value">{field.kind === 'number'
        ? <Num label="Value" value={value === '' ? undefined : Number(value)} min={0} unit={field.unit} disabled={saving} placeholder="Inherit" onChange={(v) => changeValue(v === undefined ? '' : String(v))} />
        : <Choice label="Value" value={value || '__inherit__'} disabled={saving} onChange={(v) => changeValue(v === '__inherit__' ? '' : v)}
          data={[{ value: '__inherit__', label: 'Inherit' }, ...(field.kind === 'boolean' ? [{ value: 'true', label: 'On' }, { value: 'false', label: 'Off' }]
            : [{ value: 'auto', label: 'Automatic' }, { value: 'sse', label: 'Server-sent events' }, { value: 'websocket', label: 'WebSocket' }, { value: 'websocket-cached', label: 'Cached WebSocket' }])]} />}
      </Field>
      {invalidNumber && <p className="c-meta" role="alert">Enter a whole number from 0 to {limit.toLocaleString()}.</p>}
      {draft && <p className="c-meta">Unsaved changes stay here while Tiller is open.</p>}
      {stale && <p role="alert" className="c-meta">Project settings changed since this draft. The current value is {loaded?.value || 'Inherit'}. Review your draft before applying it to the current settings.</p>}
      <Actions>
        <Button variant="filled" type="button" disabled={saving || stale || invalidNumber || unappliedModel || (compactionModel && invalidModel)} onClick={() => void save()}>Save project override</Button>
        <Button variant="default" type="button" disabled={saving || stale || unappliedModel || (compactionModel && invalidModel)} onClick={() => void save(true)}>Reset override</Button>
        {draft && <Button variant="default" type="button" disabled={saving} onClick={() => { drafts.delete(id); setValue(loaded!.value); setVersion(loaded!.version); setError(null); }}>Discard unsaved change</Button>}
        {draft && !stale && <Button variant="default" type="button" disabled={saving} onClick={() => { if (operation?.error) setOperation(id, { pending: false }); setRefreshing(true); setRefresh((n) => n + 1); }}>Check current value</Button>}
        {stale && <Button variant="default" type="button" disabled={saving} onClick={() => { drafts.set(id, { value, version: loaded!.version }); setVersion(loaded!.version); setError(null); }}>Use draft with current settings</Button>}
      </Actions>
    </>}
    {(error || operation?.error) && <><p role="alert" className="c-meta">{error ?? operation?.error}</p><Actions><Button variant="default" type="button" disabled={saving || refreshing} onClick={() => { if (operation?.error) setOperation(id, { pending: false }); setRefreshing(true); setRefresh((n) => n + 1); }}>Reload project setting</Button></Actions></>}{operation?.message && <p role="status" className="c-meta">{operation.message}</p>}
  </section>;
}

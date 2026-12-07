'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type RuntimeOptions = {
  compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number; modelOverrides?: Record<string, { reserveTokens?: number; keepRecentTokens?: number }> };
  retry?: { enabled?: boolean; maxRetries?: number; baseDelayMs?: number; maxAgentDelayMs?: number; provider?: { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs?: number } };
  cacheWarming?: 'off' | 'streaming' | 'idle';
  transport?: string;
  httpIdleTimeoutMs?: number;
  websocketConnectTimeoutMs?: number;
};
type RuntimeResponse = { supported: boolean; overrides: RuntimeOptions };

/** Edits Pi's saved overrides while preserving settings not displayed by this panel. */
export function PiRuntimeSettings() {
  const [value, setValue] = useState<RuntimeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState('');
  useEffect(() => {
    let active = true;
    void request<RuntimeResponse>('settings/pi/runtime').then((data) => { if (active) setValue(data); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, []);
  const update = (next: RuntimeOptions) => { setSaved(false); setValue((current) => current && { ...current, overrides: next }); };
  const submit = async () => {
    if (!value || busy) return;
    setBusy(true); setError(null); setSaved(false);
    try { setValue(await request<RuntimeResponse>('settings/pi/runtime', value.overrides)); setSaved(true); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  if (!value) return <p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading Pi runtime settings…'}</p>;
  if (!value.supported) return <p className="c-meta">Bundled Pi is required to change runtime settings.</p>;
  const options = value.overrides;
  const booleanValue = (v: boolean | undefined) => v === undefined ? 'default' : String(v);
  const booleanOption = (v: string) => v === 'default' ? undefined : v === 'true';
  const numberOption = (v: string) => v === '' ? undefined : Number(v);
  return <section className="c-controls" aria-label="Pi runtime settings">
    <h2 className="c-group-label">Compaction and retries</h2>
    <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0 }}>
    <label className="c-field-row">Automatic compaction <select className="c-field" aria-label="Automatic compaction" value={booleanValue(options.compaction?.enabled)} onChange={(e) => update({ ...options, compaction: { ...options.compaction, enabled: booleanOption(e.target.value) } })}>
      <option value="default">Pi default</option><option value="true">On</option><option value="false">Off</option>
    </select></label>
    <label className="c-field-row">Reserved tokens <input className="c-field" aria-label="Reserved tokens" type="number" min="0" max="1000000" placeholder="Pi default" value={options.compaction?.reserveTokens ?? ''} onChange={(e) => update({ ...options, compaction: { ...options.compaction, reserveTokens: numberOption(e.target.value) } })} /></label>
    <label className="c-field-row">Recent tokens to keep <input className="c-field" aria-label="Recent tokens to keep" type="number" min="0" max="1000000" placeholder="Pi default" value={options.compaction?.keepRecentTokens ?? ''} onChange={(e) => update({ ...options, compaction: { ...options.compaction, keepRecentTokens: numberOption(e.target.value) } })} /></label>
    <h3 className="c-group-label">Per-model compaction</h3>
    {Object.entries(options.compaction?.modelOverrides ?? {}).map(([name, budget]) => <div key={name}>
      <b>{name}</b>
      <label className="c-field-row">Reserved tokens <input className="c-field" aria-label={`Reserved tokens for ${name}`} type="number" min="0" max="1000000" placeholder="Pi default" value={budget.reserveTokens ?? ''} onChange={(event) => update({ ...options, compaction: { ...options.compaction, modelOverrides: { ...options.compaction?.modelOverrides, [name]: { ...budget, reserveTokens: numberOption(event.target.value) } } } })} /></label>
      <label className="c-field-row">Recent tokens to keep <input className="c-field" aria-label={`Recent tokens for ${name}`} type="number" min="0" max="1000000" placeholder="Pi default" value={budget.keepRecentTokens ?? ''} onChange={(event) => update({ ...options, compaction: { ...options.compaction, modelOverrides: { ...options.compaction?.modelOverrides, [name]: { ...budget, keepRecentTokens: numberOption(event.target.value) } } } })} /></label>
      <Button variant="default" type="button" onClick={() => { const overrides = { ...options.compaction?.modelOverrides }; delete overrides[name]; update({ ...options, compaction: { ...options.compaction, modelOverrides: overrides } }); }}>Remove {name}</Button>
    </div>)}
    <div className="c-field-row"><input className="c-field" aria-label="Provider and model" placeholder="provider/model" value={model} onChange={(event) => setModel(event.target.value)} />
      <Button variant="default" type="button" disabled={!/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:/-]+$/.test(model)} onClick={() => { update({ ...options, compaction: { ...options.compaction, modelOverrides: { ...options.compaction?.modelOverrides, [model]: options.compaction?.modelOverrides?.[model] ?? {} } } }); setModel(''); }}>Add model</Button>
    </div>
    <label className="c-field-row">Automatic retry <select className="c-field" aria-label="Automatic retry" value={booleanValue(options.retry?.enabled)} onChange={(e) => update({ ...options, retry: { ...options.retry, enabled: booleanOption(e.target.value) } })}>
      <option value="default">Pi default</option><option value="true">On</option><option value="false">Off</option>
    </select></label>
    <label className="c-field-row">Maximum retries <input className="c-field" aria-label="Maximum retries" type="number" min="0" max="12" placeholder="Pi default" value={options.retry?.maxRetries ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, maxRetries: numberOption(e.target.value) } })} /></label>
    <label className="c-field-row">Retry base delay (ms) <input className="c-field" aria-label="Retry base delay" type="number" min="0" max="3600000" placeholder="Pi default" value={options.retry?.baseDelayMs ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, baseDelayMs: numberOption(e.target.value) } })} /></label>
    <label className="c-field-row">Maximum retry delay (ms) <input className="c-field" aria-label="Maximum retry delay" type="number" min="0" max="3600000" placeholder="Pi default" value={options.retry?.maxAgentDelayMs ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, maxAgentDelayMs: numberOption(e.target.value) } })} /></label>
    <label className="c-field-row">Provider retry limit <input className="c-field" aria-label="Provider retry limit" type="number" min="0" max="12" placeholder="Pi default" value={options.retry?.provider?.maxRetries ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, provider: { ...options.retry?.provider, maxRetries: numberOption(e.target.value) } } })} /></label>
    <label className="c-field-row">Provider timeout (ms) <input className="c-field" aria-label="Provider timeout" type="number" min="0" max="3600000" placeholder="Pi default" value={options.retry?.provider?.timeoutMs ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, provider: { ...options.retry?.provider, timeoutMs: numberOption(e.target.value) } } })} /></label>
    <label className="c-field-row">Provider maximum delay (ms) <input className="c-field" aria-label="Provider maximum delay" type="number" min="0" max="3600000" placeholder="Pi default" value={options.retry?.provider?.maxRetryDelayMs ?? ''} onChange={(e) => update({ ...options, retry: { ...options.retry, provider: { ...options.retry?.provider, maxRetryDelayMs: numberOption(e.target.value) } } })} /></label>
    <label className="c-field-row">Cache warming <select className="c-field" aria-label="Cache warming" value={options.cacheWarming ?? 'default'} onChange={(e) => update({ ...options, cacheWarming: e.target.value === 'default' ? undefined : e.target.value as RuntimeOptions['cacheWarming'] })}>
      <option value="default">Pi default</option><option value="off">Off</option><option value="streaming">During runs</option><option value="idle">While idle</option>
    </select></label>
    <h3 className="c-group-label">Connection</h3>
    <label className="c-field-row">Transport <select className="c-field" aria-label="Transport" value={options.transport ?? 'default'} onChange={(event) => update({ ...options, transport: event.target.value === 'default' ? undefined : event.target.value })}>
      <option value="default">Pi default</option><option value="auto">Automatic</option><option value="sse">Server-sent events</option><option value="websocket">WebSocket</option><option value="websocket-cached">Cached WebSocket</option>
    </select></label>
    <label className="c-field-row">HTTP idle timeout (ms) <input className="c-field" type="number" min="0" max="3600000" placeholder="Pi default" value={options.httpIdleTimeoutMs ?? ''} onChange={(event) => update({ ...options, httpIdleTimeoutMs: numberOption(event.target.value) })} /></label>
    <label className="c-field-row">WebSocket timeout (ms) <input className="c-field" type="number" min="0" max="3600000" placeholder="Pi default" value={options.websocketConnectTimeoutMs ?? ''} onChange={(event) => update({ ...options, websocketConnectTimeoutMs: numberOption(event.target.value) })} /></label>
    </fieldset>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {saved && <p role="status" className="c-meta">Pi runtime settings saved.</p>}
    <Button variant="default" type="button" disabled={busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Save Pi runtime settings'}</Button>
  </section>;
}

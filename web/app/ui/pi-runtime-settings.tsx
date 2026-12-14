'use client';
// Compaction and retries: label left, control right on every row; numbers in themed fields with the unit beside the
// value instead of "(ms)" in the label; on/off and modes in themed selects (sweep c5363ff S3 to S5, S12).
import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Num, Sub, Text } from './settings-parts';

type RuntimeOptions = {
  compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number; modelOverrides?: Record<string, { reserveTokens?: number; keepRecentTokens?: number }> };
  retry?: { enabled?: boolean; maxRetries?: number; baseDelayMs?: number; maxAgentDelayMs?: number; provider?: { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs?: number } };
  cacheWarming?: 'off' | 'streaming' | 'idle';
  transport?: string;
  httpIdleTimeoutMs?: number;
  websocketConnectTimeoutMs?: number;
};
type RuntimeResponse = { supported: boolean; overrides: RuntimeOptions };
const ON_OFF = [{ value: 'default', label: 'Pi default' }, { value: 'true', label: 'On' }, { value: 'false', label: 'Off' }];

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
  const o = value.overrides;
  const on = (v: boolean | undefined) => v === undefined ? 'default' : String(v);
  const onValue = (v: string) => v === 'default' ? undefined : v === 'true';
  const num = (label: string, current: number | undefined, set: (v: number | undefined) => void, max: number, unit?: string) =>
    <Field label={label}><Num label={label} value={current} onChange={set} min={0} max={max} placeholder="Pi default" unit={unit} disabled={busy} /></Field>;
  const compaction = (patch: Partial<NonNullable<RuntimeOptions['compaction']>>) => update({ ...o, compaction: { ...o.compaction, ...patch } });
  const retry = (patch: Partial<NonNullable<RuntimeOptions['retry']>>) => update({ ...o, retry: { ...o.retry, ...patch } });
  const provider = (patch: Partial<NonNullable<NonNullable<RuntimeOptions['retry']>['provider']>>) => retry({ provider: { ...o.retry?.provider, ...patch } });
  const budget = (name: string, patch: { reserveTokens?: number; keepRecentTokens?: number }) =>
    compaction({ modelOverrides: { ...o.compaction?.modelOverrides, [name]: { ...o.compaction?.modelOverrides?.[name], ...patch } } });
  return <section className="c-controls" aria-label="Pi runtime settings">
    <Sub>Compaction</Sub>
    <Field label="Automatic compaction"><Choice label="Automatic compaction" value={on(o.compaction?.enabled)} data={ON_OFF} disabled={busy} onChange={(v) => compaction({ enabled: onValue(v) })} /></Field>
    {num('Reserved tokens', o.compaction?.reserveTokens, (v) => compaction({ reserveTokens: v }), 1_000_000, 'tokens')}
    {num('Recent tokens to keep', o.compaction?.keepRecentTokens, (v) => compaction({ keepRecentTokens: v }), 1_000_000, 'tokens')}
    <Sub>Per-model compaction</Sub>
    {Object.entries(o.compaction?.modelOverrides ?? {}).map(([name, b]) => <div key={name} role="group" aria-label={name} className="c-sgroup">
      <b>{name}</b>
      <Field label="Reserved tokens"><Num label={`Reserved tokens for ${name}`} value={b.reserveTokens} onChange={(v) => budget(name, { reserveTokens: v })} min={0} max={1_000_000} placeholder="Pi default" unit="tokens" disabled={busy} /></Field>
      <Field label="Recent tokens to keep"><Num label={`Recent tokens for ${name}`} value={b.keepRecentTokens} onChange={(v) => budget(name, { keepRecentTokens: v })} min={0} max={1_000_000} placeholder="Pi default" unit="tokens" disabled={busy} /></Field>
      <Actions><Button variant="default" type="button" disabled={busy} onClick={() => { const rest = { ...o.compaction?.modelOverrides }; delete rest[name]; compaction({ modelOverrides: rest }); }}>Remove {name}</Button></Actions>
    </div>)}
    <Field label="Add a model">
      <div className="c-sinline"><Text label="Provider and model" placeholder="provider/model" value={model} disabled={busy} onChange={setModel} />
        <Button variant="default" type="button" disabled={busy || !/^[a-zA-Z0-9_.:-]+\/[a-zA-Z0-9_.:/-]+$/.test(model)} onClick={() => { budget(model, {}); setModel(''); }}>Add model</Button></div>
    </Field>
    <Sub>Retries</Sub>
    <Field label="Automatic retry"><Choice label="Automatic retry" value={on(o.retry?.enabled)} data={ON_OFF} disabled={busy} onChange={(v) => retry({ enabled: onValue(v) })} /></Field>
    {num('Maximum retries', o.retry?.maxRetries, (v) => retry({ maxRetries: v }), 12)}
    {num('Retry base delay', o.retry?.baseDelayMs, (v) => retry({ baseDelayMs: v }), 3_600_000, 'ms')}
    {num('Maximum retry delay', o.retry?.maxAgentDelayMs, (v) => retry({ maxAgentDelayMs: v }), 3_600_000, 'ms')}
    {num('Provider retry limit', o.retry?.provider?.maxRetries, (v) => provider({ maxRetries: v }), 12)}
    {num('Provider timeout', o.retry?.provider?.timeoutMs, (v) => provider({ timeoutMs: v }), 3_600_000, 'ms')}
    {num('Provider maximum delay', o.retry?.provider?.maxRetryDelayMs, (v) => provider({ maxRetryDelayMs: v }), 3_600_000, 'ms')}
    <Field label="Cache warming"><Choice label="Cache warming" value={o.cacheWarming ?? 'default'} disabled={busy} onChange={(v) => update({ ...o, cacheWarming: v === 'default' ? undefined : v as RuntimeOptions['cacheWarming'] })}
      data={[{ value: 'default', label: 'Pi default' }, { value: 'off', label: 'Off' }, { value: 'streaming', label: 'During runs' }, { value: 'idle', label: 'While idle' }]} /></Field>
    <Sub>Connection</Sub>
    <Field label="Transport"><Choice label="Transport" value={o.transport ?? 'default'} disabled={busy} onChange={(v) => update({ ...o, transport: v === 'default' ? undefined : v })}
      data={[{ value: 'default', label: 'Pi default' }, { value: 'auto', label: 'Automatic' }, { value: 'sse', label: 'Server-sent events' }, { value: 'websocket', label: 'WebSocket' }, { value: 'websocket-cached', label: 'Cached WebSocket' }]} /></Field>
    {num('HTTP idle timeout', o.httpIdleTimeoutMs, (v) => update({ ...o, httpIdleTimeoutMs: v }), 3_600_000, 'ms')}
    {num('WebSocket timeout', o.websocketConnectTimeoutMs, (v) => update({ ...o, websocketConnectTimeoutMs: v }), 3_600_000, 'ms')}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {saved && <p role="status" className="c-meta">Pi runtime settings saved.</p>}
    <Actions><Button variant="filled" type="button" disabled={busy} onClick={() => void submit()}>{busy ? 'Saving…' : 'Save Pi runtime settings'}</Button></Actions>
  </section>;
}

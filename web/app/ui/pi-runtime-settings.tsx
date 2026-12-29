'use client';
// Compaction and retries: label left, control right on every row; numbers in themed fields with the unit beside the
// value instead of "(ms)" in the label; on/off and modes in themed selects (sweep c5363ff S3 to S5, S12).
import { useEffect, useState } from 'react';
import { boundedSettingsRead } from './settings-read';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, Num, Sub, Text } from './settings-parts';
import { usePiRuntimeDraft } from './pi-runtime-draft';
import { PiDraftNotice, PiDraftStatus } from './pi-draft-notice';
import { validCompactionModel } from './pi-model-id';
import { useSetupDraft } from './setup-draft';
import { useTrackedSettingsSave } from './tracked-settings-save';

type RuntimeOptions = {
  compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number; modelOverrides?: Record<string, { reserveTokens?: number; keepRecentTokens?: number }> };
  retry?: { enabled?: boolean; maxRetries?: number; baseDelayMs?: number; maxAgentDelayMs?: number; provider?: { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs?: number } };
  cacheWarming?: 'off' | 'streaming' | 'idle';
  transport?: string;
  httpIdleTimeoutMs?: number;
  websocketConnectTimeoutMs?: number;
};
type RuntimeResponse = { supported: boolean; overrides: RuntimeOptions };
type CompactionObservation = { last_run_turn?: { observed_at_ms: number; settings?: { compaction_enabled?: boolean | null } | null } | null };
const ON_OFF = [{ value: 'default', label: 'Use Pi settings' }, { value: 'true', label: 'On' }, { value: 'false', label: 'Off' }];

/** Edits Pi's saved overrides while preserving settings not displayed by this panel. */
export function PiRuntimeSettings({ onProjectOverrides, onDiagnostics }: { onProjectOverrides?: () => void; onDiagnostics?: () => void } = {}) {
  const draft = usePiRuntimeDraft();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [observation, setObservation] = useState<CompactionObservation | null>(null);
  const [modelDraft, setModelDraft] = useSetupDraft('runtime-model-input');
  const model = modelDraft.value ?? '';
  const modelPending = model.length > 0;
  const setModel = (value: string) => setModelDraft({ value });
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const tracked = useTrackedSettingsSave('pi-runtime', () => { setRefreshing(true); setRound((value) => value + 1); });
  const busy = tracked.operation.pending || refreshing || checking || refreshFailed;
  const load = draft.load;
  useEffect(() => {
    let active = true;
    void boundedSettingsRead<CompactionObservation>('settings/pi/diagnostics').then((value) => { if (active) setObservation(value); }).catch(() => { if (active) setObservation(null); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setError(null);
    void boundedSettingsRead<RuntimeResponse>('settings/pi/runtime').then((data) => { if (active) { load(data.overrides); setSupported(data.supported); setRefreshFailed(false); } })
      .catch((problem: unknown) => { if (active) { setError(problem instanceof Error ? problem.message : String(problem)); if (refreshing || checking) setRefreshFailed(true); } })
      .finally(() => { if (active) { setRefreshing(false); setChecking(false); } });
    return () => { active = false; };
  }, [load, round]);
  const update = (path: string[], next: unknown) => { tracked.clear(); setError(null); draft.change(path, next); };
  const submit = async () => {
    if (!draft.value || !draft.dirty || draft.conflicts.length || busy || modelPending) return;
    setError(null); await tracked.run(draft.save);
  };
  if (!draft.value || supported === null) return <div>{busy && <p role="status" className="c-meta">Saving Pi runtime settings…</p>}<p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading Pi runtime settings…'}</p>
    {error && <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Retry Pi runtime settings</Button>}</div>;
  if (!supported) return <p className="c-meta">Bundled Pi is required to change runtime settings.</p>;
  const o = draft.value as RuntimeOptions;
  const within = (value: number | undefined, max: number) => value === undefined || (Number.isSafeInteger(value) && value >= 0 && value <= max);
  const invalid = ![o.compaction?.reserveTokens, o.compaction?.keepRecentTokens, ...Object.values(o.compaction?.modelOverrides ?? {}).flatMap((value) => [value.reserveTokens, value.keepRecentTokens])].every((value) => within(value, 1_000_000))
    || ![o.retry?.maxRetries, o.retry?.provider?.maxRetries].every((value) => within(value, 12))
    || ![o.retry?.baseDelayMs, o.retry?.maxAgentDelayMs, o.retry?.provider?.timeoutMs, o.retry?.provider?.maxRetryDelayMs, o.httpIdleTimeoutMs, o.websocketConnectTimeoutMs].every((value) => within(value, 3_600_000));
  const on = (v: boolean | undefined) => v === undefined ? 'default' : String(v);
  const onValue = (v: string) => v === 'default' ? undefined : v === 'true';
  const num = (label: string, current: number | undefined, set: (v: number | undefined) => void, max: number, unit?: string) =>
    <Field label={label}><Num label={label} value={current} onChange={set} min={0} max={max} placeholder="Use Pi settings" unit={unit} disabled={busy} /></Field>;
  return <section className="c-controls" aria-label="Pi runtime settings">
    <PiDraftStatus dirty={draft.dirty || modelPending} conflicts={draft.conflicts} />
    <p className="c-meta">These are Tiller-wide defaults. Project settings take precedence. An empty field or “Use Pi settings” lets Pi use its own user settings before its built-in default. Running sessions may need to be reopened to pick up changes.</p>
    {(onProjectOverrides || onDiagnostics) && <Actions>{onProjectOverrides && <Button variant="default" type="button" onClick={onProjectOverrides}>Open project overrides</Button>}{onDiagnostics && <Button variant="default" type="button" onClick={onDiagnostics}>View settings observed on the last run</Button>}</Actions>}
    <Sub>Compaction</Sub>
    <p className="c-meta">Compaction summarizes older context with a model request and can use additional tokens. New compaction usage is included in Tiller's team budget; older compactions may be missing.</p>
    <p className="c-meta">Automatic compaction is on by default unless you or a project turn it off. {typeof observation?.last_run_turn?.settings?.compaction_enabled === 'boolean' ? `Last observed on ${new Date(observation.last_run_turn.observed_at_ms).toLocaleString()}: ${observation.last_run_turn.settings.compaction_enabled ? 'On' : 'Off'}. This reflects that run, not necessarily the current project.` : 'No observed run status is available yet.'}</p>
    <Field label="Automatic compaction"><Choice label="Automatic compaction" value={on(o.compaction?.enabled)} data={ON_OFF} disabled={busy} onChange={(v) => update(['compaction', 'enabled'], onValue(v))} /></Field>
    {num('Reserved tokens', o.compaction?.reserveTokens, (v) => update(['compaction', 'reserveTokens'], v), 1_000_000, 'tokens')}
    {num('Recent tokens to keep', o.compaction?.keepRecentTokens, (v) => update(['compaction', 'keepRecentTokens'], v), 1_000_000, 'tokens')}
    <Sub>Per-model compaction</Sub>
    <p className="c-meta">An empty model field uses Pi’s other settings for that model, then its general compaction setting. Model-specific settings take precedence over general settings.</p>
    {Object.entries(o.compaction?.modelOverrides ?? {}).map(([name, b]) => <div key={name} role="group" aria-label={name} className="c-sgroup">
      <b>{name}</b>
      <Field label="Reserved tokens"><Num label={`Reserved tokens for ${name}`} value={b.reserveTokens} onChange={(v) => update(['compaction', 'modelOverrides', name, 'reserveTokens'], v)} min={0} max={1_000_000} placeholder="Inherit" unit="tokens" disabled={busy} /></Field>
      <Field label="Recent tokens to keep"><Num label={`Recent tokens for ${name}`} value={b.keepRecentTokens} onChange={(v) => update(['compaction', 'modelOverrides', name, 'keepRecentTokens'], v)} min={0} max={1_000_000} placeholder="Inherit" unit="tokens" disabled={busy} /></Field>
      <Actions><Button variant="default" type="button" disabled={busy} onClick={() => update(['compaction', 'modelOverrides', name], undefined)}>Remove {name}</Button></Actions>
    </div>)}
    <Field label="Add a model">
      <div className="c-sinline"><Text label="Provider and model" placeholder="provider/model" value={model} disabled={busy} onChange={(value) => { tracked.clear(); setModel(value); }} />
        <Button variant="default" type="button" disabled={busy || !validCompactionModel(model) || (Object.keys(o.compaction?.modelOverrides ?? {}).length >= 64 && !Object.hasOwn(o.compaction?.modelOverrides ?? {}, model))} onClick={() => { update(['compaction', 'modelOverrides', model], o.compaction?.modelOverrides?.[model] ?? {}); setModel(''); }}>Add model</Button></div>
    </Field>
    {model && !validCompactionModel(model) && <p role="alert" className="c-meta">Use a provider/model ID of at most 200 bytes.</p>}
    {modelPending && <p className="c-meta">Select Add model or clear this field before saving runtime settings.</p>}
    {Object.keys(o.compaction?.modelOverrides ?? {}).length >= 64 && <p className="c-meta">Pi supports up to 64 model-specific compaction settings.</p>}
    <Sub>Retries</Sub>
    <Field label="Automatic retry"><Choice label="Automatic retry" value={on(o.retry?.enabled)} data={ON_OFF} disabled={busy} onChange={(v) => update(['retry', 'enabled'], onValue(v))} /></Field>
    {num('Maximum retries', o.retry?.maxRetries, (v) => update(['retry', 'maxRetries'], v), 12)}
    {num('Retry base delay', o.retry?.baseDelayMs, (v) => update(['retry', 'baseDelayMs'], v), 3_600_000, 'ms')}
    {num('Maximum retry delay', o.retry?.maxAgentDelayMs, (v) => update(['retry', 'maxAgentDelayMs'], v), 3_600_000, 'ms')}
    {num('Provider retry limit', o.retry?.provider?.maxRetries, (v) => update(['retry', 'provider', 'maxRetries'], v), 12)}
    {num('Provider timeout', o.retry?.provider?.timeoutMs, (v) => update(['retry', 'provider', 'timeoutMs'], v), 3_600_000, 'ms')}
    {num('Provider maximum delay', o.retry?.provider?.maxRetryDelayMs, (v) => update(['retry', 'provider', 'maxRetryDelayMs'], v), 3_600_000, 'ms')}
    <Field label="Cache warming" hint="Keeps cached context available using extra provider requests. This is a global setting; Pi does not read it from project settings. New usage counts toward the team budget, and new team warming requests stop at the limit. Provider charges and limits may apply."><Choice label="Cache warming" value={o.cacheWarming ?? 'default'} disabled={busy} onChange={(v) => update(['cacheWarming'], v === 'default' ? undefined : v)}
      data={[{ value: 'default', label: 'Use Pi settings' }, { value: 'off', label: 'Off' }, { value: 'streaming', label: 'During runs' }, { value: 'idle', label: 'While idle' }]} /></Field>
    <Sub>Connection</Sub>
    <Field label="Transport"><Choice label="Transport" value={o.transport ?? 'default'} disabled={busy} onChange={(v) => update(['transport'], v === 'default' ? undefined : v)}
      data={[{ value: 'default', label: 'Use Pi settings' }, { value: 'auto', label: 'Automatic' }, { value: 'sse', label: 'Server-sent events' }, { value: 'websocket', label: 'WebSocket' }, { value: 'websocket-cached', label: 'Cached WebSocket' }]} /></Field>
    {num('HTTP idle timeout', o.httpIdleTimeoutMs, (v) => update(['httpIdleTimeoutMs'], v), 3_600_000, 'ms')}
    {num('WebSocket timeout', o.websocketConnectTimeoutMs, (v) => update(['websocketConnectTimeoutMs'], v), 3_600_000, 'ms')}
    {invalid && <p role="alert" className="c-meta">Use whole numbers from 0 to 1,000,000 tokens, 12 retries, or 3,600,000 milliseconds, depending on the field.</p>}
    {(error || tracked.operation.error) && <p role="alert" className="c-meta">{refreshFailed ? `${tracked.operation.error ? `The save returned an error: ${tracked.operation.error}. ` : tracked.operation.outcome === 'saved' ? 'The save was accepted. ' : ''}Current Pi runtime settings could not be checked: ${error}. Retry before changing them.` : error ?? tracked.operation.error}</p>}
    {refreshFailed && <Button variant="default" type="button" onClick={() => { setRefreshing(true); setRound((value) => value + 1); }}>Retry Pi runtime settings</Button>}
    {tracked.operation.pending ? <p role="status" className="c-meta">Saving Pi runtime settings…</p> : refreshing || checking ? <p role="status" className="c-meta">Refreshing Pi runtime settings…</p> : tracked.operation.outcome === 'saved' && <p role="status" className="c-meta">Pi runtime settings saved.</p>}
    <PiDraftNotice dirty={draft.dirty || modelPending} conflicts={draft.conflicts} busy={busy} onDiscard={() => { tracked.clear(); draft.discard(); setModel(''); setError(null); }} onRebase={() => { tracked.clear(); draft.rebase(); }} onCheck={() => { tracked.clear(); setError(null); setChecking(true); setRound((value) => value + 1); }} />
    <Actions><Button variant="filled" type="button" disabled={busy || invalid || modelPending || !draft.dirty || draft.conflicts.length > 0} onClick={() => void submit()}>{tracked.operation.pending ? 'Saving…' : 'Save Pi runtime settings'}</Button></Actions>
  </section>;
}

'use client';

import { useEffect, useState } from 'react';
import { boundedSettingsRead } from './settings-read';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, LongText, Text, providerName } from './settings-parts';
import { usePiSettingsDraft } from './pi-settings-draft';
import { PiDraftNotice, PiDraftStatus } from './pi-draft-notice';
import { useTrackedSettingsSave } from './tracked-settings-save';

type Settings = Record<string, string | number | boolean | null>;
type Response = { settings: Settings; defaults: Settings };
const prompts = [
  ['system_prompt', 'System instructions'], ['manager_prompt', 'Manager instructions'],
  ['lane_prompt', 'Lane instructions'], ['reviewer_prompt', 'Reviewer instructions'],
  ['router_prompt', 'Routing instructions'], ['handoff_prompt', 'Handover instructions'], ['run_guidance', 'Run guidance'],
] as const;

export function HarnessSettings() {
  const draft = usePiSettingsDraft('harness', 'settings/harness/patch');
  const settings = draft.value as Settings | null;
  const [defaults, setDefaults] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const tracked = useTrackedSettingsSave('harness', () => { setRefreshing(true); setRound((value) => value + 1); });
  const busy = tracked.operation.pending || refreshing || checking || refreshFailed;
  const load = draft.load;
  useEffect(() => {
    let active = true;
    setError(null);
    void boundedSettingsRead<Response>('settings/harness').then((value) => { if (active) { load(value.settings); setDefaults(value.defaults); setRefreshFailed(false); } })
      .catch((problem: unknown) => { if (active) { setError(problem instanceof Error ? problem.message : String(problem)); if (refreshing || checking) setRefreshFailed(true); } })
      .finally(() => { if (active) { setRefreshing(false); setChecking(false); } });
    return () => { active = false; };
  }, [load, round]);
  const change = (key: string, value: string | number | boolean) => { tracked.clear(); setError(null); draft.change([key], value); };
  const numValid = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  const invalidNumber = !!settings && (!numValid(settings.question_limit ?? 16, 1, 32) || !numValid(settings.reply_timeout_seconds ?? 300, 10, 900));
  const promptBytes = (text: string) => new TextEncoder().encode(text).length;
  const required = new Set(['system_prompt', 'reviewer_prompt', 'router_prompt', 'handoff_prompt']);
  const invalidPrompt = !!settings && prompts.some(([key]) => key in settings && (promptBytes(String(settings[key] ?? '')) > 12_000 || String(settings[key] ?? '').includes('\0') || (required.has(key) && !String(settings[key] ?? '').trim())));
  const save = async () => {
    if (!settings || busy || !draft.dirty || draft.conflicts.length || invalidNumber || invalidPrompt) return;
    setError(null); await tracked.run(draft.save);
  };
  if (!settings || !defaults) return <div>{busy && <p role="status" className="c-meta">Saving harness settings…</p>}<p className="c-meta" role={error ? 'alert' : undefined}>{error ? `Could not load harness settings: ${error}` : 'Reading harness settings…'}</p>
    {error && <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Retry harness settings</Button>}</div>;
  return <section className="c-controls" aria-label="Harness settings">
    <PiDraftStatus dirty={draft.dirty} conflicts={draft.conflicts} />
    <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0 }}>
      <Field label="Routing mode"><Choice label="Routing mode" value={String(settings.routing_mode ?? 'conversation')} disabled={busy} onChange={(v) => change('routing_mode', v)}
        data={[{ value: 'conversation', label: 'Conversation' }, { value: 'separate', label: 'Separate router' }, { value: 'manual', label: 'Manual' }]} /></Field>
      <Field label="Routing provider" hint="ChatGPT or Claude only. Other providers cannot route yet."><Choice label="Routing provider" value={String(settings.routing_provider ?? 'GPT')} disabled={busy} onChange={(v) => change('routing_provider', v)}
        data={(['GPT', 'Claude'] as const).map((p) => ({ value: p, label: providerName(p) }))} /></Field>
      <Field label="Questions per turn" hint="How many other chats this chat can consult in one turn (1–32)."><Text label="Questions per turn" type="number" value={String(settings.question_limit ?? 16)} onChange={(v) => change('question_limit', v === '' ? '' : Number(v))} /></Field>
      <Field label="Wait for a chat reply" hint="Seconds to wait before showing the reply on the exchange card (10–900)."><Text label="Wait for a chat reply" type="number" value={String(settings.reply_timeout_seconds ?? 300)} onChange={(v) => change('reply_timeout_seconds', v === '' ? '' : Number(v))} /></Field>
      {invalidNumber && <p role="alert" className="c-meta">Enter 1–32 questions and a wait of 10–900 seconds.</p>}
      {prompts.map(([key, label]) => <Field key={key} label={label} wide>
        <LongText label={label} value={String(settings[key] ?? '')} maxLength={12000} disabled={busy} onChange={(v) => change(key, v)} />
        <p className="c-meta">{promptBytes(String(settings[key] ?? '')).toLocaleString()} / 12,000 bytes{required.has(key) ? ' · required' : ''}</p>
        <Actions><Button variant="subtle" size="compact-sm" type="button" onClick={() => change(key, String(defaults[key] ?? ''))}>Reset {label}</Button></Actions>
      </Field>)}
      {invalidPrompt && <p role="alert" className="c-meta">Required instructions cannot be blank. Each must be valid text of at most 12,000 bytes.</p>}
    </fieldset>
    {(error || tracked.operation.error) && <p role="alert" className="c-meta">{refreshFailed ? `${tracked.operation.error ? `The save returned an error: ${tracked.operation.error}. ` : tracked.operation.outcome === 'saved' ? 'The save was accepted. ' : ''}Current harness settings could not be checked: ${error}. Retry before changing them.` : error ?? tracked.operation.error}</p>}
    {refreshFailed && <Button variant="default" type="button" onClick={() => { setRefreshing(true); setRound((value) => value + 1); }}>Retry harness settings</Button>}
    {tracked.operation.pending ? <p role="status" className="c-meta">Saving harness settings…</p> : refreshing || checking ? <p role="status" className="c-meta">Refreshing harness settings…</p> : tracked.operation.outcome === 'saved' && <p role="status" className="c-meta">Harness settings saved.</p>}
    <PiDraftNotice dirty={draft.dirty} conflicts={draft.conflicts} busy={busy} onDiscard={() => { tracked.clear(); draft.discard(); setError(null); }} onRebase={() => { tracked.clear(); draft.rebase(); }} onCheck={() => { tracked.clear(); setError(null); setChecking(true); setRound((value) => value + 1); }} />
    <Actions><Button variant="filled" type="button" disabled={busy || !draft.dirty || draft.conflicts.length > 0 || invalidNumber || invalidPrompt} onClick={() => void save()}>Save harness settings</Button></Actions>
  </section>;
}

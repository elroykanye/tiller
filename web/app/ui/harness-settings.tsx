'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Field, LongText, providerName } from './settings-parts';

type Settings = Record<string, string | number | boolean | null>;
type Response = { settings: Settings; defaults: Settings };
const prompts = [
  ['system_prompt', 'System instructions'], ['manager_prompt', 'Manager instructions'],
  ['lane_prompt', 'Lane instructions'], ['reviewer_prompt', 'Reviewer instructions'],
  ['router_prompt', 'Routing instructions'], ['handoff_prompt', 'Handover instructions'], ['run_guidance', 'Run guidance'],
] as const;

export function HarnessSettings() {
  const [data, setData] = useState<Response | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void request<Response>('settings/harness').then((value) => { if (active) setData(value); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, []);
  const change = (key: string, value: string | boolean) => { setSaved(false); setData((current) => current && { ...current, settings: { ...current.settings, [key]: value } }); };
  const save = async () => {
    if (!data || busy) return;
    setBusy(true); setSaved(false); setError(null);
    try { await request('settings/harness', data.settings); setSaved(true); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  if (!data) return <p className="c-meta" role={error ? 'alert' : undefined}>{error ?? 'Reading harness settings…'}</p>;
  return <section className="c-controls" aria-label="Harness settings">
    <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0 }}>
      <Field label="Routing mode"><Choice label="Routing mode" value={String(data.settings.routing_mode ?? 'conversation')} disabled={busy} onChange={(v) => change('routing_mode', v)}
        data={[{ value: 'conversation', label: 'Conversation' }, { value: 'separate', label: 'Separate router' }, { value: 'manual', label: 'Manual' }]} /></Field>
      <Field label="Routing provider" hint="ChatGPT or Claude only. Other providers cannot route yet."><Choice label="Routing provider" value={String(data.settings.routing_provider ?? 'GPT')} disabled={busy} onChange={(v) => change('routing_provider', v)}
        data={(['GPT', 'Claude'] as const).map((p) => ({ value: p, label: providerName(p) }))} /></Field>
      {prompts.map(([key, label]) => <Field key={key} label={label} wide>
        <LongText label={label} value={String(data.settings[key] ?? '')} maxLength={12000} disabled={busy} onChange={(v) => change(key, v)} />
        <Actions><Button variant="subtle" size="compact-sm" type="button" onClick={() => change(key, String(data.defaults[key] ?? ''))}>Reset {label}</Button></Actions>
      </Field>)}
    </fieldset>
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Harness settings saved.</p>}
    <Actions><Button variant="filled" type="button" disabled={busy} onClick={() => void save()}>Save harness settings</Button></Actions>
  </section>;
}

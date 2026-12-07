'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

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
    <p className="c-meta">These settings apply to Tiller-managed workflows. Pi sessions discover their project instructions through Pi.</p>
    <fieldset disabled={busy} style={{ border: 0, margin: 0, padding: 0 }}>
      <label className="c-field-row">Routing mode <select className="c-field" value={String(data.settings.routing_mode ?? 'conversation')} onChange={(event) => change('routing_mode', event.target.value)}>
        <option value="conversation">Conversation</option><option value="separate">Separate router</option><option value="manual">Manual</option>
      </select></label>
      <label className="c-field-row">Routing provider <select className="c-field" value={String(data.settings.routing_provider ?? 'GPT')} onChange={(event) => change('routing_provider', event.target.value)}>
        <option value="GPT">GPT</option><option value="Claude">Claude</option>
      </select></label>
      {prompts.map(([key, label]) => <div key={key}>
        <label>{label}<textarea className="c-field" value={String(data.settings[key] ?? '')} maxLength={12000} onChange={(event) => change(key, event.target.value)} /></label>
        <Button variant="default" type="button" onClick={() => change(key, String(data.defaults[key] ?? ''))}>Reset {label}</Button>
      </div>)}
    </fieldset>
    {error && <p role="alert" className="c-meta">{error}</p>}{saved && <p role="status" className="c-meta">Harness settings saved.</p>}
    <Button variant="default" type="button" disabled={busy} onClick={() => void save()}>Save harness settings</Button>
  </section>;
}

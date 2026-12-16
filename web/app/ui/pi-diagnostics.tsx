'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Field, providerName, when } from './settings-parts';

type Diagnostics = { tiller_version: string; tiller_commit?: string | null; pi_version: string | null; bundled_runtime: boolean; parked_pi_workers: number; subscriptions: { gpt: boolean; claude: boolean }; last_run_turn: { observed_at_ms: number; settings?: Record<string, string | number | boolean | null> | null } | null };

export function PiDiagnostics() {
  const [data, setData] = useState<Diagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let active = true;
    setError(null);
    void request<Diagnostics>('settings/pi/diagnostics').then((value) => { if (active) setData(value); })
      .catch((problem: unknown) => { if (active) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { active = false; };
  }, [round]);
  const exportReport = async () => {
    setError(null);
    try {
      if (window.location.protocol === 'tiller:') {
        await request('desktop/export-pi-diagnostics', {}, { 'x-tiller-desktop': 'export-pi-diagnostics' });
      } else {
        const response = await fetch('/api/settings/pi/diagnostics');
        if (!response.ok) throw new Error('Could not export Pi diagnostics.');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a'); link.href = url; link.download = 'tiller-pi-diagnostics.json'; link.click(); URL.revokeObjectURL(url);
      }
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
  };
  // One row per fact, label left (sweep c5363ff S4); the date in the person's locale (S12); the two buttons as a group with
  // a gap, at the end (S6).
  return <section aria-label="Pi diagnostics">
    {error && <p className="c-meta" role="alert">{error}</p>}
    {!data && !error && <p className="c-meta">Reading diagnostics…</p>}
    {data && <>
      <Field label="Tiller">{data.tiller_version}{data.tiller_commit ? ` · commit ${data.tiller_commit}` : ''}</Field>
      <Field label="Bundled Pi">{data.pi_version ?? 'Version not reported'}</Field>
      <Field label="Bundled runtime">{data.bundled_runtime ? 'Available' : 'Unavailable'}</Field>
      <Field label={providerName('GPT')}>{data.subscriptions.gpt ? 'ChatGPT ready' : 'ChatGPT needs sign-in'}</Field>
      <Field label={providerName('Claude')}>{data.subscriptions.claude ? 'Claude ready' : 'Claude needs sign-in'}</Field>
      <Field label="Parked Pi workers">{data.parked_pi_workers}</Field>
      <Field label="Last run">{data.last_run_turn ? when(data.last_run_turn.observed_at_ms) : 'No run settings recorded yet.'}</Field>
      {data.last_run_turn?.settings && <details className="c-sdetails"><summary>Settings observed on the last run</summary><dl>{Object.entries(data.last_run_turn.settings).map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{value === null ? 'Not reported' : String(value)}</dd></div>)}</dl></details>}
      <Actions>
        <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Refresh diagnostics</Button>
        <Button variant="default" type="button" onClick={() => void exportReport()}>Export diagnostics</Button>
      </Actions>
    </>}
  </section>;
}

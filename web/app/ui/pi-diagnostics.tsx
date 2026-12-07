'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Diagnostics = { tiller_version: string; pi_version: string | null; bundled_runtime: boolean; parked_pi_workers: number; subscriptions: { gpt: boolean; claude: boolean }; last_run_turn: { observed_at_ms: number; settings?: Record<string, string | number | boolean | null> | null } | null };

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
  return <section aria-label="Pi diagnostics">
    {error && <p className="c-meta" role="alert">{error}</p>}
    {!data && !error && <p className="c-meta">Reading diagnostics…</p>}
    {data && <>
      <p>Tiller <b>{data.tiller_version}</b></p><p>Bundled Pi <b>{data.pi_version ?? 'Version not reported'}</b></p>
      <p>{data.bundled_runtime ? 'Bundled runtime available' : 'Bundled runtime unavailable'}</p>
      <p>{data.subscriptions.gpt ? 'ChatGPT ready' : 'ChatGPT needs sign-in'}</p>
      <p>{data.subscriptions.claude ? 'Claude ready' : 'Claude needs sign-in'}</p>
      <p>{data.parked_pi_workers} parked Pi workers</p>
      <p className="c-meta">{data.last_run_turn ? `Last recorded run settings ${new Date(data.last_run_turn.observed_at_ms).toLocaleString()}` : 'No run settings recorded yet.'}</p>
      {data.last_run_turn?.settings && <details><summary>Settings observed on the last run</summary><dl>{Object.entries(data.last_run_turn.settings).map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{value === null ? 'Not reported' : String(value)}</dd></div>)}</dl></details>}
      <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Refresh diagnostics</Button>
      <Button variant="default" type="button" onClick={() => void exportReport()}>Export diagnostics</Button>
    </>}
  </section>;
}

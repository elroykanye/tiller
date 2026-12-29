'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { isNativeDesktop } from '../../lib/desktop-origin';
import { Button } from '@mantine/core';
import { Actions, Field, providerName, when } from './settings-parts';
import { boundedSettingsRead } from './settings-read';

type Diagnostics = { tiller_version: string; tiller_commit?: string | null; pi_version: string | null; bundled_runtime: boolean; parked_pi_workers: number; subscriptions: { gpt: boolean; claude: boolean }; last_run_turn: { observed_at_ms: number; settings?: Record<string, string | number | boolean | null> | null } | null };
type ExportState = { pending: boolean; notice: string | null; error: string | null };
const initialExport: ExportState = { pending: false, notice: null, error: null };
let exportState = initialExport;
const exportListeners = new Set<() => void>();
function setExportState(value: ExportState) { exportState = value; exportListeners.forEach((listener) => listener()); }
function subscribeExport(listener: () => void) { exportListeners.add(listener); return () => { exportListeners.delete(listener); }; }
export function resetDiagnosticsExportForTests() { setExportState(initialExport); }

export function PiDiagnostics() {
  const [data, setData] = useState<Diagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [loading, setLoading] = useState(true);
  const exportStatus = useSyncExternalStore(subscribeExport, () => exportState, () => initialExport);
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    let active = true;
    setError(null); setLoading(true);
    void boundedSettingsRead<Diagnostics>('settings/pi/diagnostics').then((value) => { if (active) { setData(value); setOutdated(false); } })
      .catch((problem: unknown) => { if (active) { setError(problem instanceof Error ? problem.message : String(problem)); setOutdated(true); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [round]);
  const exportReport = async () => {
    if (exportState.pending) return;
    setExportState({ pending: true, notice: null, error: null });
    try {
      if (isNativeDesktop()) {
        const result = await request<{ saved: boolean }>('desktop/export-pi-diagnostics', {}, { 'x-tiller-desktop': 'export-pi-diagnostics' });
        setExportState({ pending: false, notice: result.saved ? 'Diagnostics saved.' : 'Diagnostics export cancelled.', error: null });
      } else {
        const response = await fetch('/api/settings/pi/diagnostics');
        if (!response.ok) throw new Error('Could not export Pi diagnostics.');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a'); link.href = url; link.download = 'tiller-pi-diagnostics.json'; link.click(); URL.revokeObjectURL(url);
        setExportState({ pending: false, notice: 'Diagnostics download started.', error: null });
      }
    } catch (problem) { setExportState({ pending: false, notice: null, error: problem instanceof Error ? problem.message : String(problem) }); }
  };
  // One row per fact, label left (sweep c5363ff S4); the date in the person's locale (S12); the two buttons as a group with
  // a gap, at the end (S6).
  return <section aria-label="Pi diagnostics">
    {error && <p className="c-meta" role="alert">{error}</p>}
    {exportStatus.error && <p className="c-meta" role="alert">{exportStatus.error}</p>}
    {exportStatus.pending && <p className="c-meta" role="status">Exporting diagnostics…</p>}
    {exportStatus.notice && <p className="c-meta" role="status">{exportStatus.notice}</p>}
    {loading && <p className="c-meta">{data ? 'Refreshing diagnostics…' : 'Reading diagnostics…'}</p>}
    {data && outdated && <p className="c-meta">The displayed diagnostics may be out of date.</p>}
    {data && <>
      <Field label="Tiller">{data.tiller_version}{data.tiller_commit ? ` · commit ${data.tiller_commit}` : ''}</Field>
      <Field label="Bundled Pi">{data.pi_version ?? 'Version not reported'}</Field>
      <Field label="Bundled runtime">{data.bundled_runtime ? 'Available' : 'Unavailable'}</Field>
      <Field label={providerName('GPT')}>{data.subscriptions.gpt ? 'ChatGPT ready' : 'ChatGPT needs sign-in'}</Field>
      <Field label={providerName('Claude')}>{data.subscriptions.claude ? 'Claude ready' : 'Claude needs sign-in'}</Field>
      <Field label="Parked Pi workers">{data.parked_pi_workers}</Field>
      <Field label="Last run">{data.last_run_turn ? when(data.last_run_turn.observed_at_ms) : 'No run settings recorded yet.'}</Field>
      {data.last_run_turn?.settings && <details className="c-sdetails"><summary>Settings observed on the last run</summary><dl>{Object.entries(data.last_run_turn.settings).map(([name, value]) => <div key={name}><dt>{name.replaceAll('_', ' ')}</dt><dd>{value === null ? 'Not reported' : String(value)}</dd></div>)}</dl></details>}
    </>}
    <Actions>
      <Button variant="default" type="button" disabled={loading || exportStatus.pending} onClick={() => setRound((value) => value + 1)}>Refresh diagnostics</Button>
      <Button variant="default" type="button" disabled={loading || exportStatus.pending} onClick={() => void exportReport()}>Export diagnostics</Button>
    </Actions>
  </section>;
}

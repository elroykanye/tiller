'use client';

import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';

type Policy = { halted: boolean; desktop_alerts: boolean; quiet: [string, string] | null; from: number | null; until: number | null; reason: string };
type Board = { policy: Policy; held: string | null; last_stop: unknown };
export function WorkspaceOperations() {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [minutes, setMinutes] = useState('60');
  const [reason, setReason] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const read = useCallback(async () => { const value = await request<Board>('operations'); setBoard(value); setStart(value.policy.quiet?.[0] ?? ''); setEnd(value.policy.quiet?.[1] ?? ''); }, []);
  useEffect(() => { void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))); }, [read]);
  const act = async (body: object) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await request('operations', body); await read(); setConfirm(false); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  if (!board) return <p role={error ? 'alert' : undefined} className="c-meta">{error ?? 'Reading workspace operations…'}</p>;
  return <section className="c-controls" aria-label="Workspace operations">
    {error && <p role="alert" className="c-meta">{error}</p>}
    <p>{board.held ?? 'Dispatch is available.'}</p>
    {board.policy.halted ? <button className="c-btn" type="button" disabled={busy} onClick={() => void act({ action: 'resume' })}>Resume dispatch</button>
      : <button className="c-btn" type="button" disabled={busy} onClick={() => setConfirm(true)}>Stop all</button>}
    {confirm && <div role="dialog" aria-modal="true" aria-label="Stop all"><p>Stop all active work and halt new dispatch?</p>
      <button className="c-btn" type="button" onClick={() => setConfirm(false)}>Cancel</button>
      <button className="c-btn" type="button" disabled={busy} onClick={() => void act({ action: 'stop_all' })}>Confirm stop all</button></div>}
    {board.last_stop != null && <details><summary>Last stop receipt</summary><pre className="c-diff-text">{JSON.stringify(board.last_stop, null, 2)}</pre></details>}
    <h3 className="c-group-label">Freeze window</h3>
    {board.policy.until && <p className="c-meta">Until {new Date(board.policy.until).toLocaleString()} · {board.policy.reason}</p>}
    <label className="c-field-row">Minutes <input className="c-field" type="number" min="1" max="10080" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
    <label>Reason <input className="c-field" value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} /></label>
    <button className="c-btn" type="button" disabled={busy || !reason.trim() || Number(minutes) < 1 || Number(minutes) > 10080} onClick={() => void act({ action: 'freeze', minutes: Number(minutes), reason, start_ms: null })}>Freeze now</button>
    {board.policy.until && <button className="c-btn" type="button" disabled={busy} onClick={() => void act({ action: 'lift' })}>Lift freeze</button>}
    <h3 className="c-group-label">Quiet hours (UTC)</h3>
    <label>Start <input className="c-field" type="time" value={start} onChange={(event) => setStart(event.target.value)} /></label>
    <label>End <input className="c-field" type="time" value={end} onChange={(event) => setEnd(event.target.value)} /></label>
    <button className="c-btn" type="button" disabled={busy || !start || !end || start === end} onClick={() => void act({ action: 'quiet', hours: [start, end] })}>Save quiet hours</button>
    {board.policy.quiet && <button className="c-btn" type="button" disabled={busy} onClick={() => void act({ action: 'quiet', hours: null })}>Clear quiet hours</button>}
    <label className="c-field-row">Desktop notifications <input type="checkbox" checked={board.policy.desktop_alerts} disabled={busy} onChange={(event) => void act({ action: 'desktop_alerts', enabled: event.target.checked })} /></label>
  </section>;
}

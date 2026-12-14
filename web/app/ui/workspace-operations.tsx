'use client';
// Operations, in plain words (sweep c5363ff S4, S5, S15): stop everything (a red button, confirmed), pause new work for a
// while, quiet hours chosen from times in the person's locale instead of a stretched native 12-hour field, and desktop
// notifications as a switch on its row.
import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, HALF_HOURS, Num, Sub, Text, Toggle, when } from './settings-parts';

type Policy = { halted: boolean; desktop_alerts: boolean; quiet: [string, string] | null; from: number | null; until: number | null; reason: string };
type Board = { policy: Policy; held: string | null; last_stop: unknown };
export function WorkspaceOperations() {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [minutes, setMinutes] = useState<number | undefined>(60);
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
  const okMinutes = minutes !== undefined && minutes >= 1 && minutes <= 10080;
  return <section className="c-controls" aria-label="Workspace operations">
    {error && <p role="alert" className="c-meta">{error}</p>}
    <Sub>Stop everything</Sub>
    <Field label="New work" hint={board.policy.halted ? 'Nothing new starts until you resume.' : 'Stop all ends every running turn and starts nothing new.'}>
      <span className="c-sstatus">{board.held ?? (board.policy.halted ? 'Stopped' : 'Can start')}</span>
    </Field>
    <Actions>{board.policy.halted
      ? <Button variant="filled" type="button" disabled={busy} onClick={() => void act({ action: 'resume' })}>Resume dispatch</Button>
      : <Danger disabled={busy} onClick={() => setConfirm(true)}>Stop all</Danger>}</Actions>
    {confirm && <div role="dialog" aria-modal="true" aria-label="Stop all" className="c-sconfirm"><p>Stop all active work and start nothing new until you resume?</p>
      <Actions><Button variant="default" type="button" onClick={() => setConfirm(false)}>Cancel</Button>
      <Danger disabled={busy} onClick={() => void act({ action: 'stop_all' })}>Confirm stop all</Danger></Actions></div>}
    {board.last_stop != null && <details><summary>What the last stop did</summary><pre className="c-diff-text">{JSON.stringify(board.last_stop, null, 2)}</pre></details>}
    <Sub>Pause new work for a while</Sub>
    {board.policy.until && <p className="c-meta">Paused until {when(board.policy.until)} · {board.policy.reason}</p>}
    <Field label="For"><Num label="Minutes" value={minutes} min={1} max={10080} unit="min" onChange={setMinutes} /></Field>
    <Field label="Reason"><Text label="Reason" value={reason} maxLength={500} onChange={setReason} placeholder="Shown to the teams while paused" /></Field>
    <Actions>
      <Button variant="default" type="button" disabled={busy || !reason.trim() || !okMinutes} onClick={() => void act({ action: 'freeze', minutes, reason, start_ms: null })}>Pause now</Button>
      {board.policy.until && <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'lift' })}>End the pause</Button>}
    </Actions>
    <Sub>Quiet hours</Sub>
    <Field label="From" hint="UTC"><Choice label="Start" value={start} placeholder="Choose a time" data={HALF_HOURS} onChange={setStart} /></Field>
    <Field label="Until" hint="UTC"><Choice label="End" value={end} placeholder="Choose a time" data={HALF_HOURS} onChange={setEnd} /></Field>
    <Actions>
      <Button variant="default" type="button" disabled={busy || !start || !end || start === end} onClick={() => void act({ action: 'quiet', hours: [start, end] })}>Save quiet hours</Button>
      {board.policy.quiet && <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'quiet', hours: null })}>Clear quiet hours</Button>}
    </Actions>
    <Field label="Desktop notifications"><Toggle label="Desktop notifications" checked={board.policy.desktop_alerts} disabled={busy} onChange={(on) => void act({ action: 'desktop_alerts', enabled: on })} /></Field>
  </section>;
}

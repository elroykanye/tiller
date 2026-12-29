'use client';
// Operations, in plain words (sweep c5363ff S4, S5, S15): stop everything (a red button, confirmed), pause new work for a
// while, quiet hours entered as UTC times, and desktop
// notifications as a switch on its row.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Danger, Field, Num, Sub, Text, Toggle, when } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Policy = { halted: boolean; desktop_alerts: boolean; quiet: [string, string] | null; from: number | null; until: number | null; reason: string };
type Board = { policy: Policy; held: string | null; last_stop: unknown };
type Operation = { pending: boolean; error: string | null };
const idle: Operation = { pending: false, error: null };
let operation = idle;
const listeners = new Set<() => void>();
function setOperation(value: Operation) { operation = value; listeners.forEach((listener) => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function resetWorkspaceOperationForTests() { setOperation(idle); }
export function WorkspaceOperations() {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [reading, setReading] = useState(false);
  const currentOperation = useSyncExternalStore(subscribe, () => operation, () => idle);
  const ownsOperation = useRef(false);
  const sawPending = useRef(currentOperation.pending);
  const busy = reading || currentOperation.pending;
  const [confirm, setConfirm] = useState(false);
  const [draft, setDraft] = useSetupDraft('workspace-operations');
  const minutes = draft.minutes === undefined ? 60 : draft.minutes === '' ? undefined : Number(draft.minutes);
  const reason = draft.reason ?? '';
  const start = draft.start ?? board?.policy.quiet?.[0] ?? '';
  const end = draft.end ?? board?.policy.quiet?.[1] ?? '';
  const setField = (key: string, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const setQuiet = (key: 'start' | 'end', value: string) => setDraft((current) => ({
    ...current, start: current.start ?? start, end: current.end ?? end,
    quietBase: current.quietBase ?? JSON.stringify(board?.policy.quiet ?? null), [key]: value,
  }));
  const read = useCallback(async () => { const value = await boundedSettingsRead<Board>('operations'); setBoard(value); setStale(false); }, []);
  useEffect(() => { if (!operation.pending) void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))); }, [read]);
  useEffect(() => {
    if (sawPending.current && !currentOperation.pending && !ownsOperation.current) {
      setReading(true);
      void read().catch((problem: unknown) => {
        setStale(true);
        setError(`A workspace change finished, but its current state could not be checked: ${problem instanceof Error ? problem.message : String(problem)}.`);
      }).finally(() => setReading(false));
    }
    if (!currentOperation.pending) ownsOperation.current = false;
    sawPending.current = currentOperation.pending;
  }, [currentOperation.pending, read]);
  const act = async (body: object, clearFields: string[] = []) => {
    if (busy || operation.pending) return;
    ownsOperation.current = true;
    setOperation({ pending: true, error: null }); setError(null);
    try {
      await request('operations', body);
      setDraft((current) => clearSubmittedDraft(current, draft, clearFields));
      setConfirm(false);
      try { await read(); }
      catch (problem) {
        setStale(true);
        setError(`Tiller accepted the action, but could not refresh its current state: ${problem instanceof Error ? problem.message : String(problem)}. Check current settings before making another change.`);
      }
    }
    catch (problem) {
      const reason = problem instanceof Error ? problem.message : String(problem);
      setOperation({ pending: true, error: reason });
      // The service may have applied the change before the response was lost.
      try { await read(); }
      catch (refreshError) {
        setStale(true);
        setError(`The action returned an error: ${reason}. Tiller also could not check the current state: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}.`);
      }
    }
    finally { setOperation({ ...operation, pending: false }); }
  };
  const retry = async () => {
    setReading(true);
    try { await read(); setError(null); setOperation(idle); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setReading(false); }
  };
  const shownError = error ?? currentOperation.error;
  if (!board && currentOperation.pending) return <p role="status" className="c-meta">Applying workspace change…</p>;
  if (!board) return <>{error ? <><p role="alert" className="c-meta">{error}</p>{reading && <p role="status" className="c-meta">Checking workspace operations…</p>}<Button variant="default" type="button" disabled={busy} onClick={() => void retry()}>Retry loading workspace operations</Button></> : <p className="c-meta">Reading workspace operations…</p>}</>;
  const okMinutes = minutes !== undefined && minutes >= 1 && minutes <= 10080;
  const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const invalidQuiet = (!!start && !validTime(start)) || (!!end && !validTime(end));
  const quietConflict = draft.quietBase !== undefined && draft.quietBase !== JSON.stringify(board.policy.quiet);
  const quietExpected = draft.quietBase === undefined ? board.policy.quiet : JSON.parse(draft.quietBase) as [string, string] | null;
  return <section className="c-controls" aria-label="Workspace operations">
    {currentOperation.pending && <p role="status" className="c-meta">Applying workspace change…</p>}
    {reading && <p role="status" className="c-meta">Checking workspace operations…</p>}
    {shownError && <><p role="alert" className="c-meta">{shownError}</p>{stale && <p className="c-meta">The displayed state may be out of date; other changes are paused until it can be checked. {busy ? 'Stop all will be available when the current operation finishes.' : 'Stop all remains available.'}</p>}<Button variant="default" type="button" disabled={busy} onClick={() => void retry()}>Check current settings</Button></>}
    <Sub>Stop everything</Sub>
    <Field label="New work" hint={stale ? 'Check current settings to see whether new work can start.' : board.policy.halted ? 'Nothing new starts until you resume.' : 'Stop all ends every running turn and starts nothing new.'}>
      <span className="c-sstatus">{stale ? 'Unknown until checked' : board.held ?? (board.policy.halted ? 'Stopped' : 'Can start')}</span>
    </Field>
    <Actions>{board.policy.halted && !stale
      ? <Button variant="filled" type="button" disabled={busy || stale} onClick={() => void act({ action: 'resume' })}>Resume dispatch</Button>
      : <Danger disabled={busy} onClick={() => setConfirm(true)}>Stop all</Danger>}</Actions>
    {confirm && <div role="dialog" aria-modal="true" aria-label="Stop all" className="c-sconfirm"><p>Stop all active work and start nothing new until you resume?</p>
      <Actions><Button variant="default" type="button" onClick={() => setConfirm(false)}>Cancel</Button>
      <Danger disabled={busy} onClick={() => void act({ action: 'stop_all' })}>Confirm stop all</Danger></Actions></div>}
    {board.last_stop != null && <details><summary>What the last stop did</summary><pre className="c-diff-text">{JSON.stringify(board.last_stop, null, 2)}</pre></details>}
    <Sub>Pause new work for a while</Sub>
    {board.policy.until && <p className="c-meta">Paused until {when(board.policy.until)} · {board.policy.reason}</p>}
    <Field label="For" hint="Enter 1 to 10,080 minutes (up to 7 days)."><Num label="Minutes" value={minutes} min={1} max={10080} unit="min" disabled={busy} onChange={(value) => setField('minutes', value === undefined ? '' : String(value))} /></Field>
    <Field label="Reason" hint="Required; shown to teams while work is paused."><Text label="Reason" value={reason} maxLength={500} disabled={busy} onChange={(value) => setField('reason', value)} placeholder="Shown to the teams while paused" /></Field>
    <Actions>
      <Button variant="default" type="button" disabled={busy || stale || !reason.trim() || !okMinutes} onClick={() => void act({ action: 'freeze', minutes, reason, start_ms: null }, ['minutes', 'reason'])}>Pause now</Button>
      {board.policy.until && <Button variant="default" type="button" disabled={busy || stale} onClick={() => void act({ action: 'lift' })}>End the pause</Button>}
    </Actions>
    <Sub>Quiet hours</Sub>
    <p className="c-meta">During quiet hours, new work cannot start and notifications are suppressed. Work already running continues. Times are UTC.</p>
    <Field label="From" hint="UTC, 24-hour time"><Text label="Start" value={start} placeholder="HH:MM" maxLength={5} disabled={busy} onChange={(value) => setQuiet('start', value)} /></Field>
    <Field label="Until" hint="UTC, 24-hour time"><Text label="End" value={end} placeholder="HH:MM" maxLength={5} disabled={busy} onChange={(value) => setQuiet('end', value)} /></Field>
    {invalidQuiet && <p role="alert" className="c-meta">Enter times in 24-hour HH:MM format, such as 22:15.</p>}
    {validTime(start) && start === end && <p role="alert" className="c-meta">Start and end must be different.{board.policy.quiet ? ' To turn quiet hours off, use Clear quiet hours.' : ''}</p>}
    {(draft.start !== undefined || draft.end !== undefined) && <p className="c-meta">Quiet hours have unsaved changes.</p>}
    {quietConflict && <p role="alert" className="c-meta">Quiet hours changed elsewhere. Current hours: {board.policy.quiet ? board.policy.quiet.join('–') + ' UTC' : 'none'}. Your draft is still here.</p>}
    <Actions>
      <Button variant="default" type="button" disabled={busy || stale || quietConflict || !validTime(start) || !validTime(end) || start === end} onClick={() => void act({ action: 'quiet', hours: [start, end], expected: { hours: quietExpected } }, ['start', 'end', 'quietBase'])}>Save quiet hours</Button>
      {board.policy.quiet && <Button variant="default" type="button" disabled={busy || stale || quietConflict} onClick={() => void act({ action: 'quiet', hours: null, expected: { hours: quietExpected } }, ['start', 'end', 'quietBase'])}>Clear quiet hours</Button>}
      {quietConflict && <Button variant="default" type="button" disabled={busy || stale} onClick={() => setDraft((current) => ({ ...current, quietBase: JSON.stringify(board.policy.quiet) }))}>Use my times with current settings</Button>}
      {(draft.start !== undefined || draft.end !== undefined) && <Button variant="default" type="button" disabled={busy} onClick={() => setDraft((current) => { const next = { ...current }; delete next.start; delete next.end; delete next.quietBase; return next; })}>Discard quiet hours changes</Button>}
    </Actions>
    <Field label="Desktop notifications"><Toggle label="Desktop notifications" checked={board.policy.desktop_alerts} disabled={busy || stale} onChange={(on) => void act({ action: 'desktop_alerts', enabled: on })} /></Field>
  </section>;
}

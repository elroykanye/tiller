'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

type Operation = { pending: boolean; outcome: 'saved' | 'error' | null; error?: string; subject?: string; keys?: string[] };
const idle: Operation = { pending: false, outcome: null };
const operations = new Map<string, Operation>();
const listeners = new Set<() => void>();
function update(key: string, operation: Operation) { operations.set(key, operation); listeners.forEach((listener) => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function resetTrackedSettingsSavesForTests() { operations.clear(); listeners.forEach((listener) => listener()); }
export function trackedSettingsSavePending(key: string) { return !!operations.get(key)?.pending; }

/** Keep one setting save visible and locked while its page is unmounted. */
export function useTrackedSettingsSave(key: string, onExternalSettled: (operation: Operation) => void) {
  const snapshot = useCallback(() => operations.get(key) ?? idle, [key]);
  const operation = useSyncExternalStore(subscribe, snapshot, () => idle);
  const sawPending = useRef(operation.pending);
  const owns = useRef(false);
  const refresh = useRef(onExternalSettled);
  refresh.current = onExternalSettled;
  useEffect(() => {
    if (sawPending.current && !operation.pending && !owns.current) refresh.current(operation);
    if (!operation.pending) owns.current = false;
    sawPending.current = operation.pending;
  }, [operation.pending]);
  const clear = () => { if (!operations.get(key)?.pending) update(key, idle); };
  const run = async (save: () => Promise<void>, details?: { subject: string; keys: string[] }) => {
    if (operations.get(key)?.pending) return;
    owns.current = true;
    update(key, { pending: true, outcome: null, ...details });
    try { await save(); update(key, { pending: false, outcome: 'saved', ...details }); }
    catch (error) { update(key, { pending: false, outcome: 'error', error: error instanceof Error ? error.message : String(error), ...details }); }
  };
  return { operation, clear, run };
}

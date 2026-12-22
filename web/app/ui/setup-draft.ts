'use client';

import { useCallback, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';

// Drafts are memory-only: connector credentials must never enter browser storage.
const drafts = new Map<string, Record<string, string>>();
const listeners = new Map<string, Set<() => void>>();
const empty: Record<string, string> = {};
export function resetSetupDraftsForTests() { drafts.clear(); listeners.forEach((group) => group.forEach((listener) => listener())); }

// Clear a submitted group only if none of its fields changed during the request.
export function clearSubmittedDraft(current: Record<string, string>, submitted: Record<string, string>, fields: string[]) {
  if (fields.some((field) => current[field] !== submitted[field])) return current;
  const next = { ...current };
  fields.forEach((field) => delete next[field]);
  return next;
}

export function useSetupDraft(key: string): [Record<string, string>, Dispatch<SetStateAction<Record<string, string>>>] {
  const subscribe = useCallback((listener: () => void) => {
    const group = listeners.get(key) ?? new Set<() => void>();
    group.add(listener); listeners.set(key, group);
    return () => { group.delete(listener); if (!group.size) listeners.delete(key); };
  }, [key]);
  const snapshot = useCallback(() => drafts.get(key) ?? empty, [key]);
  const value = useSyncExternalStore(subscribe, snapshot, () => empty);
  const setValue = useCallback<Dispatch<SetStateAction<Record<string, string>>>>((change) => {
    const current = drafts.get(key) ?? empty;
    const next = typeof change === 'function' ? change(current) : change;
    if (next === current) return;
    if (Object.keys(next).length) drafts.set(key, next);
    else drafts.delete(key);
    listeners.get(key)?.forEach((listener) => listener());
  }, [key]);
  return [value, setValue];
}

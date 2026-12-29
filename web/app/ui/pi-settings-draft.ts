'use client';

import { useCallback, useState } from 'react';
import { request } from '../../lib/runner';

type ObjectValue = Record<string, unknown>;
type Draft = { base: ObjectValue; changes: ObjectValue };
type State = { remote: ObjectValue; draft?: Draft };
// A window keeps edits while Settings is closed. Nothing is stored on disk.
const drafts = new Map<string, Draft>();
const object = (value: unknown): value is ObjectValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function at(value: unknown, path: string[]): unknown {
  return path.reduce<unknown>((v, key) => object(v) ? v[key] : undefined, value);
}
function put(value: ObjectValue, path: string[], next: unknown): void {
  const [key, ...rest] = path;
  if (!rest.length) { value[key] = next; return; }
  if (!object(value[key])) value[key] = {};
  put(value[key] as ObjectValue, rest, next);
}
function remove(value: ObjectValue, path: string[]): void {
  const [key, ...rest] = path;
  if (!rest.length) { delete value[key]; return; }
  if (object(value[key])) {
    remove(value[key] as ObjectValue, rest);
    if (!Object.keys(value[key] as ObjectValue).length) delete value[key];
  }
}
function merge(value: ObjectValue, changes: ObjectValue): ObjectValue {
  const result = structuredClone(value);
  for (const [key, next] of Object.entries(changes)) {
    result[key] = object(next) && object(result[key]) ? merge(result[key] as ObjectValue, next) : next;
  }
  return result;
}
function conflicts(base: ObjectValue, remote: ObjectValue, changes: ObjectValue, path: string[] = []): string[] {
  return Object.entries(changes).flatMap(([key, next]) => {
    const b = base[key], r = remote[key], name = [...path, key];
    if (object(next) && object(b) && object(r)) return conflicts(b, r, next, name);
    const preview = typeof r === 'string' && r.length > 120 ? `${JSON.stringify(r.slice(0, 120))}…` : JSON.stringify(r);
    return !same(b, r) && !same(next, r) ? [`${name.join('.')} (current: ${preview})`] : [];
  });
}

/** Edits only named fields; the server atomically compares and merges them. */
export function usePiSettingsDraft(key: string, endpoint = 'settings/pi/patch') {
  const [state, setState] = useState<State | null>(null);
  const load = useCallback((remote: ObjectValue) => setState({ remote, draft: drafts.get(key) }), [key]);
  const change = (path: string[], next: unknown) => setState((current) => {
    if (!current) return current;
    const base = structuredClone(current.draft?.base ?? current.remote);
    const changes = structuredClone(current.draft?.changes ?? {});
    // A newly edited field is based on the value actually shown now, even if
    // another field has an older draft from before an external update.
    if (at(changes, path) === undefined || !same(at(base, path), at(current.remote, path))) put(base, path, at(current.remote, path));
    if (same(at(base, path), next)) remove(changes, path); else put(changes, path, next);
    const draft = Object.keys(changes).length ? { base, changes } : undefined;
    if (draft) drafts.set(key, draft); else drafts.delete(key);
    return { ...current, draft };
  });
  const discard = () => { drafts.delete(key); setState((s) => s && { ...s, draft: undefined }); };
  const rebase = () => setState((current) => {
    if (!current?.draft) return current;
    const draft = { base: current.remote, changes: current.draft.changes };
    drafts.set(key, draft);
    return { ...current, draft };
  });
  const save = async () => {
    if (!state?.draft) return;
    const saving = state.draft;
    const result = await request<{ settings: ObjectValue }>(endpoint, saving);
    if (drafts.get(key) === saving) drafts.delete(key);
    setState((current) => current && { remote: result.settings, draft: drafts.get(key) });
  };
  return {
    value: state && (state.draft ? merge(state.remote, state.draft.changes) : state.remote),
    dirty: !!state?.draft,
    conflicts: state?.draft ? conflicts(state.draft.base, state.remote, state.draft.changes) : [],
    load, change, discard, rebase, save,
  };
}

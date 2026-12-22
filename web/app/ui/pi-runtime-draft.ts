'use client';

import { useCallback, useState } from 'react';
import { request } from '../../lib/runner';

type Obj = Record<string, unknown>;
type Change = { path: string[]; value: unknown };
type Draft = { base: Obj; changes: Change[] };
type State = { remote: Obj; draft?: Draft };
const drafts = new Map<string, Draft>();
const object = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x);
const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const at = (v: unknown, path: string[]) => path.reduce<unknown>((x, k) => object(x) ? x[k] : undefined, v);
const prefix = (a: string[], b: string[]) => a.length <= b.length && a.every((part, i) => part === b[i]);
function write(obj: Obj, path: string[], value: unknown) {
  const [key, ...rest] = path;
  if (!rest.length) { if (value == null) delete obj[key]; else obj[key] = structuredClone(value); return; }
  if (!object(obj[key])) { if (value == null) return; obj[key] = {}; }
  write(obj[key] as Obj, rest, value);
}
function apply(remote: Obj, changes: Change[]): Obj {
  const out = structuredClone(remote);
  for (const change of changes) write(out, change.path, change.value);
  return out;
}

export function usePiRuntimeDraft() {
  const key = 'runtime';
  const [state, setState] = useState<State | null>(null);
  const load = useCallback((remote: Obj) => setState({ remote, draft: drafts.get(key) }), []);
  const change = (path: string[], next: unknown) => setState((current) => {
    if (!current) return current;
    const base = structuredClone(current.draft?.base ?? current.remote);
    let changes = structuredClone(current.draft?.changes ?? []);
    const ancestor = changes.find((c) => c.path.length < path.length && prefix(c.path, path));
    if (ancestor && object(ancestor.value)) {
      write(ancestor.value, path.slice(ancestor.path.length), next);
      if (equal(at(base, ancestor.path), ancestor.value)) changes = changes.filter((c) => c !== ancestor);
    } else {
      const exact = changes.some((c) => c.path.length === path.length && prefix(c.path, path));
      if (exact && !equal(at(base, path), at(current.remote, path))) write(base, path, at(current.remote, path));
      const prior = changes.some((c) => prefix(path, c.path) || prefix(c.path, path));
      if (!prior) write(base, path, at(current.remote, path));
      changes = changes.filter((c) => !prefix(path, c.path) && !prefix(c.path, path));
      if (!equal(at(base, path), next)) changes.push({ path, value: next ?? null });
    }
    const draft = changes.length ? { base, changes } : undefined;
    if (draft) drafts.set(key, draft); else drafts.delete(key);
    return { ...current, draft };
  });
  const discard = () => { drafts.delete(key); setState((s) => s && { ...s, draft: undefined }); };
  const rebase = () => setState((s) => {
    if (!s?.draft) return s;
    const draft = { base: s.remote, changes: s.draft.changes }; drafts.set(key, draft);
    return { ...s, draft };
  });
  const save = async () => {
    if (!state?.draft) return;
    const saving = state.draft;
    const result = await request<{ overrides: Obj }>('settings/pi/runtime/patch', saving);
    if (drafts.get(key) === saving) drafts.delete(key);
    setState((s) => s && { remote: result.overrides, draft: drafts.get(key) });
  };
  const conflicts = state?.draft?.changes.flatMap(({ path, value }) => {
    const before = at(state.draft!.base, path), now = at(state.remote, path);
    return !equal(before, now) && !equal(value, now) ? [`${path.join('.')} (current: ${now === undefined ? 'Pi default' : JSON.stringify(now)})`] : [];
  }) ?? [];
  return { value: state && (state.draft ? apply(state.remote, state.draft.changes) : state.remote), dirty: !!state?.draft, conflicts, load, change, discard, rebase, save };
}

'use client';
// API keys for the model providers Pi knows besides your subscriptions: GET /api/providers lists them from Pi's own
// registry ({id,name,acceptsKey,models,available,keyed}); PUT and DELETE /api/providers/{id}/key store or remove a key
// in the system keyring (crates/server/src/provider_keys.rs). Write-only: no stored key is ever read back or shown.
// Pi does not test a key when it is saved, so a saved key is called saved, never working.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';
import { message, send } from './connectors';
import { MODELS_CHANGED } from './run-model';
import { Sub, Text } from './settings-parts';
import { counted } from './words';

export type ProviderRow = { id: string; name: string; acceptsKey: boolean; models: number; available: number; keyed: boolean };

function state(p: ProviderRow): string {
  if (p.keyed) return p.available ? `Key saved · ${counted(p.available, 'model')}` : 'Key saved, but Pi offers no models with it. This provider may need more than a key.';
  if (p.available) return `Already set up in Pi · ${counted(p.available, 'model')}`;
  return counted(p.models, 'model');
}

export function ProviderKeys() {
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => request<{ providers: ProviderRow[]; problem: string | null }>('providers')
    .then((r) => { setRows(r.providers.filter((p) => p.acceptsKey)); setProblem(r.problem); }, (e: unknown) => setProblem(message(e))), []);
  useEffect(() => { void read(); }, [read]);
  const edit = (id: string | null) => { setEditing(id); setValue(''); };
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    try { await run(); edit(null); await read(); window.dispatchEvent(new Event(MODELS_CHANGED)); }
    catch (err) { setProblem(message(err)); } finally { setBusy(false); }
  };
  const path = (id: string) => `providers/${encodeURIComponent(id)}/key`;
  const save = (e: FormEvent, id: string) => { e.preventDefault(); void act(() => send('PUT', path(id), { value: value.trim() })); };

  const query = search.trim().toLowerCase();
  const rank = (p: ProviderRow) => (p.keyed ? 0 : p.available ? 1 : 2);
  const shown = (rows ?? []).filter((p) => `${p.name} ${p.id}`.toLowerCase().includes(query))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return (
    <section aria-labelledby="c-provider-keys-h">
      <Sub id="c-provider-keys-h">Other providers</Sub>
      <p className="c-meta">Add an API key to use a provider’s models. The key is kept in your system keyring and given only to Pi. Tiller never shows a stored key.</p>
      <p className="c-meta">Use these models in chats, PA and team lanes. Routing, subagent profiles and the reviewer of a solo run use only ChatGPT or Claude.</p>
      {problem && <p className="c-meta" role="alert">{problem}</p>}
      {!rows && !problem && <p className="c-meta">Reading Pi’s providers…</p>}
      {rows && <Text label="Find a provider" value={search} onChange={setSearch} placeholder="Find a provider" />}
      {rows && shown.length === 0 && <p className="c-meta">No provider matches “{search.trim()}”.</p>}
      {shown.length > 0 && (
        <ul className="c-conn-list" aria-label="Providers">
          {shown.map((p) => (
            <li key={p.id} className="c-palette-item c-provider-row">
              <span className="c-conn-item-text"><b>{p.name}</b><span className="c-meta">{state(p)}</span></span>
              {editing === p.id ? (
                <form className="c-provider-form" onSubmit={(e) => save(e, p.id)}>
                  <Text label={`${p.name} API key`} type="password" value={value} onChange={setValue} placeholder="Paste the API key" autoFocus />
                  <Button variant="filled" size="compact-sm" type="submit" disabled={busy || !value.trim()}>Save</Button>
                  <Button variant="default" size="compact-sm" type="button" disabled={busy} onClick={() => edit(null)}>Cancel</Button>
                </form>
              ) : (
                <span className="c-provider-form">
                  <Button variant="default" size="compact-sm" type="button" aria-label={`${p.keyed ? 'Replace' : 'Add'} ${p.name} key`} onClick={() => edit(p.id)}>{p.keyed ? 'Replace' : 'Add key'}</Button>
                  {p.keyed && <Button variant="default" size="compact-sm" type="button" disabled={busy} aria-label={`Remove ${p.name} key`} onClick={() => void act(() => send('DELETE', path(p.id)))}>Remove</Button>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

'use client';
// API keys for the model providers Pi knows besides your subscriptions: GET /api/providers lists them from Pi's own
// registry ({id,name,acceptsKey,models,available,keyed,locked}); PUT and DELETE /api/providers/{id}/key store or remove a key
// in the system keyring (crates/server/src/provider_keys.rs). Write-only: no stored key is ever read back or shown.
// Pi does not test a key when it is saved, so a saved key is called saved, never working.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Button } from '@mantine/core';
import { message, send } from './connectors';
import { MODELS_CHANGED, WELL_KNOWN, familiarName } from './run-model';
import { Actions, Sub, Text } from './settings-parts';
import { counted } from './words';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

export type ProviderRow = { id: string; name: string; acceptsKey: boolean; models: number; available: number; keyed: boolean; locked?: boolean };
type KeyOperation = { pending: boolean; message: string | null; error: string | null };
const idleOperation: KeyOperation = { pending: false, message: null, error: null };
let keyOperation = idleOperation;
const operationListeners = new Set<() => void>();
function setKeyOperation(next: KeyOperation) { keyOperation = next; operationListeners.forEach((listener) => listener()); }
function subscribeOperation(listener: () => void) { operationListeners.add(listener); return () => { operationListeners.delete(listener); }; }
export function resetProviderKeyOperationForTests() { setKeyOperation(idleOperation); }

function state(p: ProviderRow): string {
  if (p.locked) return 'Keyring locked. Unlock it, then reopen this page.';
  if (p.id === 'opencode-go' && p.keyed) return p.available
    ? `Key saved · ${counted(p.available, 'model')} in Pi. The key has not been verified.`
    : 'Key saved, but Pi offers no Go models. Check your Pi model catalog and refresh.';
  if (p.id === 'opencode-go' && p.available) return `${counted(p.available, 'model')} available in Pi. Existing credentials have not been verified.`;
  if (p.keyed) return p.available ? `Key saved · ${counted(p.available, 'model')}` : 'Key saved, but Pi offers no models with it. This provider may need more than a key.';
  if (p.available) return `Already set up in Pi · ${counted(p.available, 'model')}`;
  return counted(p.models, 'model');
}

/** `short` is the Models page's version: the set-up and well-known providers, with the rest one click away. */
export function ProviderKeys({ short }: { short?: boolean } = {}) {
  const [all, setAll] = useState(!short);
  const [rows, setRows] = useState<ProviderRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [drafts, setDrafts] = useSetupDraft('provider-key-drafts');
  const value = editing ? drafts[editing] ?? '' : '';
  const currentOperation = useSyncExternalStore(subscribeOperation, () => keyOperation, () => idleOperation);
  const [refreshing, setRefreshing] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const busy = currentOperation.pending || refreshing || manualRefreshing;
  const sawPending = useRef(currentOperation.pending);
  const ownsOperation = useRef(false);
  const readSequence = useRef(0);
  const [stale, setStale] = useState(false);
  const read = useCallback(async () => {
    const sequence = ++readSequence.current;
    try {
      const r = await boundedSettingsRead<{ providers: ProviderRow[]; problem: string | null }>('providers');
      if (sequence !== readSequence.current) return true;
      setRows(r.providers.filter((p) => p.acceptsKey).map((p) => ({ ...p, name: familiarName(p.id, p.name) })));
      setProblem(r.problem === 'Unlock the system keyring and try again.' && r.providers.some((p) => p.locked) ? null : r.problem);
      setStale(false);
      if (!keyOperation.pending && keyOperation.message?.includes(' The provider list is out of date; refresh it below.'))
        setKeyOperation({ ...keyOperation, message: keyOperation.message.replace(' The provider list is out of date; refresh it below.', '') });
      window.dispatchEvent(new Event(MODELS_CHANGED)); // this read also picks up the keys of a keyring unlocked since
      return true;
    } catch (e) {
      if (sequence !== readSequence.current) return true;
      setProblem(`Could not refresh providers: ${message(e)}`);
      setStale(true);
      return false;
    }
  }, []);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (sawPending.current && !currentOperation.pending && !ownsOperation.current) {
      setRefreshing(true); void read().finally(() => setRefreshing(false));
    }
    if (!currentOperation.pending) ownsOperation.current = false;
    sawPending.current = currentOperation.pending;
  }, [currentOperation.pending, read]);
  const edit = (id: string | null) => { setEditing(id); if (!keyOperation.pending) setKeyOperation(idleOperation); };
  const act = async (run: () => Promise<unknown>, success: string, saved?: () => void, refreshed?: () => void) => {
    if (busy || keyOperation.pending) return;
    ownsOperation.current = true;
    setKeyOperation({ pending: true, message: 'Updating provider key…', error: null });
    setProblem(null);
    try {
      await run();
      saved?.();
      const listRefreshed = await read();
      refreshed?.();
      if (listRefreshed) setKeyOperation({ pending: false, message: success, error: null });
      else {
        window.dispatchEvent(new Event(MODELS_CHANGED));
        setKeyOperation({ pending: false, message: `${success} The provider list is out of date; refresh it below.`, error: null });
      }
    }
    catch (err) {
      const reason = message(err);
      const checked = await read();
      setKeyOperation({ pending: false, message: null, error: `Could not confirm the key change: ${reason}. ${checked ? 'Check the provider status before retrying; Pi cannot verify the key here.' : 'Refresh the provider list before retrying.'}` });
    }
  };
  const path = (id: string) => `providers/${encodeURIComponent(id)}/key`;
  const save = (e: FormEvent, id: string) => { e.preventDefault(); const name = rows?.find((p) => p.id === id)?.name ?? id; const submitted = drafts; void act(() => send('PUT', path(id), { value: value.trim() }), `${name} key saved. Pi has not verified the key.`, () => setDrafts((current) => clearSubmittedDraft(current, submitted, [id])), () => setEditing((current) => current === id ? null : current)); };

  const query = search.trim().toLowerCase();
  const known = (p: ProviderRow) => WELL_KNOWN.indexOf(p.id);
  const rank = (p: ProviderRow) => (p.keyed || p.locked ? 0 : p.available ? 1 : short && p.id === 'opencode-go' ? 2 : short && known(p) >= 0 ? 3 + known(p) : 99);
  const shown = (rows ?? []).filter((p) => all || !!query || rank(p) < 99).filter((p) => `${p.name} ${p.id}`.toLowerCase().includes(query))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return (
    <section aria-labelledby="c-provider-keys-h">
      <Sub id="c-provider-keys-h">{short ? 'Other models' : 'Other providers'}</Sub>
      {short && <p className="c-meta">DeepSeek, GLM, Kimi and others. Add the provider’s API key, then pick one of its models from the model menu in a chat.</p>}
      {!short && <p className="c-meta">Add an API key to use a provider’s models. The key is kept in your system keyring and given only to Pi. Tiller never shows a stored key.</p>}
      {!short && <p className="c-meta">Use these models in chats, PA and team lanes. Routing, subagent profiles and the reviewer of a solo run use only ChatGPT or Claude.</p>}
      {Object.values(drafts).some(Boolean) && <p className="c-meta">Unfinished keys stay in memory while Tiller is open. Resume a key to save or discard it.</p>}
      {currentOperation.error && <p className="c-meta" role="alert">{currentOperation.error}</p>}
      {problem && <p className="c-meta" role="alert">{problem}</p>}
      {stale && <Actions><Button variant="default" type="button" disabled={busy} onClick={() => { setManualRefreshing(true); void read().finally(() => setManualRefreshing(false)); }}>Refresh providers</Button></Actions>}
      {manualRefreshing && <p role="status" className="c-meta">Refreshing providers…</p>}
      {!rows && !problem && <p className="c-meta">Reading Pi’s providers…</p>}
      {currentOperation.message && <p className="c-meta" role="status">{currentOperation.message}</p>}
      {rows && <Text label="Find a provider" value={search} onChange={setSearch} placeholder="Find a provider" />}
      {rows && !short && !rows.some((p) => p.id === 'opencode-go') && <p className="c-meta">This Pi installation does not list OpenCode Go as an API-key provider. Check the bundled Pi version before setting it up.</p>}
      {rows && shown.length === 0 && <p className="c-meta">{query ? `No provider matches “${search.trim()}”.` : rows.length ? 'Search or show all providers.' : 'Pi reported no providers that accept an API key.'}</p>}
      {shown.length > 0 && (
        <ul className="c-conn-list" aria-label="Providers">
          {shown.map((p) => (
            <li key={p.id} className="c-palette-item c-provider-row">
              <span className="c-conn-item-text"><b>{p.name}</b><span className="c-meta">{state(p)}</span></span>
              {editing === p.id ? (
                <form className={`c-provider-form${p.id === 'opencode-go' ? ' c-provider-setup' : ''}`} onSubmit={(e) => save(e, p.id)}>
                  {p.id === 'opencode-go' && <div className="c-meta">
                    <p>Pi uses an OpenCode Console API key for Go. Its bundled setup does not offer a browser-only sign-in.</p>
                    <ol>
                      <li><a href="https://opencode.ai/console" target="_blank" rel="noreferrer">Open OpenCode Console</a> and choose a workspace with a Go subscription.</li>
                      <li>In the account menu, open API keys and create a personal key.</li>
                      <li>Paste the key here and save it. Tiller keeps it in your system keyring.</li>
                    </ol>
                    <p>This connects Go models only. Tiller does not import workspace policies, tools or settings. OpenCode pay-as-you-go is a separate provider.</p>
                    {p.available > 0 && !p.keyed && <p>Saving a key here makes Tiller use it for Go instead of any existing Pi credentials for Go.</p>}
                  </div>}
                  <Text label={`${p.name} API key`} type="password" value={value} onChange={(next) => setDrafts((current) => ({ ...current, [p.id]: next }))} placeholder="Paste the API key" autoFocus />
                  <Button variant="filled" size="compact-sm" type="submit" disabled={busy || stale || !value.trim()}>{busy ? 'Saving…' : 'Save'}</Button>
                  <Button variant="default" size="compact-sm" type="button" disabled={busy} onClick={() => { setDrafts((current) => { const next = { ...current }; delete next[p.id]; return next; }); edit(null); }}>Cancel</Button>
                </form>
              ) : (
                <span className="c-provider-form">
                  <Button variant="default" size="compact-sm" type="button" disabled={busy || stale} aria-label={`${drafts[p.id] ? 'Resume' : p.keyed || p.locked ? 'Replace' : p.id === 'opencode-go' ? 'Connect' : 'Add'} ${p.name}${p.id === 'opencode-go' && !drafts[p.id] && !p.keyed && !p.locked ? '' : ' key'}`} onClick={() => edit(p.id)}>{drafts[p.id] ? 'Resume key' : p.keyed || p.locked ? 'Replace' : p.id === 'opencode-go' ? 'Connect' : 'Add key'}</Button>
                  {(p.keyed || p.locked) && <Button variant="default" size="compact-sm" type="button" disabled={busy || stale} aria-label={`Remove ${p.name} key`} onClick={() => setRemoving(p.id)}>Remove</Button>}
                </span>
              )}
              {removing === p.id && <div role="dialog" aria-modal="true" aria-label={`Remove ${p.name} key`}><p>Remove the saved {p.name} API key?</p><Actions>
                <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving(null)}>Cancel</Button>
                <Button variant="default" data-tone="danger" type="button" disabled={busy || stale} onClick={() => { setRemoving(null); void act(() => send('DELETE', path(p.id)), `${p.name} key removed.`); }}>Remove key</Button>
              </Actions></div>}
            </li>
          ))}
        </ul>
      )}
      {rows && !all && !query && rows.length > shown.length && <Actions><Button variant="default" type="button" onClick={() => setAll(true)}>{`Show all ${rows.length} providers`}</Button></Actions>}
    </section>
  );
}

'use client';
// Ready connectors (Elroy, 15 Dec: "we are currently using atlassian.py ... it is cheaper and faster than mcp. i want
// this to be implemented in Tiller as a connector"). Each is a script that ships with Tiller (crates/connectors/assets)
// and runs as a script connector: lanes and chats call it as a tool, a run asks you first, and it gets only its own keys.
// Keys go to the system keyring through PUT /api/keys/{name} and are never read back; a key shows only Saved or Not saved.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@mantine/core';
import { boundedSettingsRead } from './settings-read';
import { Actions, Field, Sub, Text } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { useTrackedSettingsSave } from './tracked-settings-save';

type Need = { name: string; label: string; secret: boolean; placeholder?: string; hint?: string };
type Installed = { name: string; unavailable?: string };
type Ready = { script: string; label: string; about: string; keys: Need[] };

/** The script name is the one the engine registers the bundled script under. */
export const READY: Ready[] = [{
  script: 'atlassian',
  label: 'Jira and Confluence',
  about: 'Issues, JQL searches, comments, transitions, pages and sprints, answered in a few short lines instead of whole pages. Cheaper and faster than the Atlassian MCP server.',
  keys: [
    { name: 'ATLASSIAN_SITE', label: 'Site address', secret: false, placeholder: 'https://your-site.atlassian.net' },
    { name: 'ATLASSIAN_EMAIL', label: 'Account email', secret: false, placeholder: 'you@example.com' },
    { name: 'ATLASSIAN_API_TOKEN', label: 'API token', secret: true, hint: 'Create one at id.atlassian.com, under Security, API tokens.' },
  ],
}];

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function storeKey(name: string, value: string) {
  const response = await fetch('/api/keys/' + encodeURIComponent(name), { method: 'PUT', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Local runner returned HTTP ${response.status}.`);
}

export function KeyField({ need, saved, onSaved, disabled = false, checking = false }: { need: Need; saved: boolean | null; onSaved: () => void; disabled?: boolean; checking?: boolean }) {
  // In-memory only, shared by fields for the same key; never persist unfinished secrets.
  const [draft, setDraft] = useSetupDraft('ready-key-fields');
  const value = draft[need.name] ?? '';
  const tracked = useTrackedSettingsSave('ready-credentials', (operation) => { if (operation.keys?.includes(need.name)) onSaved(); });
  const busy = tracked.operation.pending;
  const own = tracked.operation.subject === `key:${need.name}`;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (disabled || busy || !value.trim()) return;
    await tracked.run(async () => {
      try { await storeKey(need.name, value); setDraft((current) => clearSubmittedDraft(current, draft, [need.name])); onSaved(); }
      catch (error) { onSaved(); throw new Error(`Could not confirm the key change: ${message(error)}. Check saved status before retrying.`); }
    }, { subject: `key:${need.name}`, keys: [need.name] });
  };
  return <form onSubmit={(e) => void save(e)}>
    <Field label={need.label} hint={<><span>{saved === null ? checking ? 'Checking saved status; you can keep editing.' : 'Saved status unavailable; retry the key check to save.' : saved ? 'Saved' : 'Not saved'}</span>{need.hint ? <> · {need.hint}</> : null}</>}>
      <Text label={need.label} type={need.secret ? 'password' : 'text'} value={value} onChange={(next) => { if (own) tracked.clear(); setDraft((current) => ({ ...current, [need.name]: next })); }} placeholder={saved ? 'Saved; type to replace' : need.placeholder} />
    </Field>
    <Actions><Button variant="default" type="submit" aria-label={`Save ${need.label}`} disabled={disabled || busy || !value.trim()}>{saved ? 'Replace' : 'Save'}</Button></Actions>
    {busy && own && <p className="c-meta" role="status">Saving {need.label}…</p>}
    {busy && !own && value.trim() && <p className="c-meta">Waiting for another key save…</p>}
    {own && tracked.operation.error && <p className="c-meta" role="alert">{tracked.operation.error}</p>}
  </form>;
}

function ReadySetup({ ready, saved, available, onSaved }: { ready: Ready; saved: string[]; available: boolean; onSaved: () => Promise<void> }) {
  const [values, setValues] = useSetupDraft(`ready:${ready.script}`);
  const tracked = useTrackedSettingsSave('ready-credentials', () => {});
  const busy = tracked.operation.pending;
  const own = tracked.operation.subject === `connector:${ready.script}`;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const entered = ready.keys.filter((need) => values[need.name]?.trim());
    if (!entered.length || busy || !available) return;
    await tracked.run(async () => {
      const savedLabels: string[] = [];
      try {
        for (const need of entered) {
          await storeKey(need.name, values[need.name]);
          savedLabels.push(need.label);
          setValues((current) => clearSubmittedDraft(current, values, [need.name]));
        }
      } catch (error) {
        throw new Error(`${savedLabels.length ? `Saved ${savedLabels.join(', ')}. ` : ''}Could not confirm the remaining details: ${message(error)}. Check saved status before retrying.`);
      } finally { await onSaved(); }
    }, { subject: `connector:${ready.script}`, keys: entered.map((need) => need.name) });
  };
  return <form onSubmit={(event) => void save(event)} aria-label={`Set up ${ready.label}`}>
    {ready.keys.map((need) => <Field key={need.name} label={need.label} hint={<>{!available ? 'Saved status unavailable; check it before saving.' : saved.includes(need.name) ? 'Saved; enter a value only to replace it.' : 'Not saved'}{need.hint ? ` · ${need.hint}` : ''}</>}>
      <Text label={need.label} type={need.secret ? 'password' : 'text'} value={values[need.name] ?? ''} onChange={(value) => { if (own) tracked.clear(); setValues((current) => ({ ...current, [need.name]: value })); }} placeholder={available && saved.includes(need.name) ? 'Saved' : need.placeholder} disabled={busy} />
    </Field>)}
    <Actions><Button variant="filled" type="submit" disabled={busy || !available || !ready.keys.some((need) => values[need.name]?.trim())}>{busy ? 'Saving…' : 'Save details'}</Button></Actions>
    {busy && <p role="status" className="c-meta">{own ? 'Saving details…' : 'Waiting for another key save…'}</p>}
    {!busy && own && tracked.operation.outcome === 'saved' && <p role="status" className="c-meta">Details saved.</p>}
    {own && tracked.operation.error && <p role="alert" className="c-meta">{tracked.operation.error}</p>}
  </form>;
}

export function ReadyConnectors({ compact = false, onChanged }: { compact?: boolean; onChanged?: () => void } = {}) {
  const [stored, setStored] = useState<string[] | null>(null);
  const [installed, setInstalled] = useState<Installed[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const readSequence = useRef(0);
  const read = useCallback(async () => {
    const sequence = ++readSequence.current;
    setLoading(true);
    try {
      const [k, s] = await Promise.all([boundedSettingsRead<{ keys: { name: string }[] }>('keys'), boundedSettingsRead<{ scripts: Installed[] }>('connectors/scripts')]);
      if (sequence !== readSequence.current) return;
      setStored(k.keys.map((x) => x.name)); setInstalled(s.scripts); setProblem(null);
    } catch (e) { if (sequence === readSequence.current) setProblem(message(e)); }
    finally { if (sequence === readSequence.current) setLoading(false); }
  }, []);
  // Watch even before the first read has rendered a form. A save can settle
  // while that read is in flight, making its result older than the save.
  useTrackedSettingsSave('ready-credentials', (operation) => {
    if (operation.keys?.some((key) => READY.some((ready) => ready.keys.some((need) => need.name === key)))) void read();
  });
  useEffect(() => { void read(); }, [read]);
  return <section aria-labelledby="c-conn-ready-h">
    <Sub id="c-conn-ready-h">Ready connectors</Sub>
    <p className="c-meta">Connectors that come with Tiller. Save their keys once; lanes and chats call them as tools, and each run asks you first.</p>
    {loading && <p role="status" className="c-meta">Checking ready connectors…</p>}
    {problem && <div role="alert"><p className="c-meta">Could not check ready connectors: {problem}</p><Button variant="default" disabled={loading} onClick={() => void read()}>Retry ready connectors</Button></div>}
    {stored && installed && READY.map((r) => {
      const script = installed.find((x) => x.name === r.script);
      const missing = r.keys.filter((k) => !stored.includes(k.name));
      return <div key={r.script} role="group" aria-label={r.label} className="c-sgroup">
        <b>{r.label}</b>
        <p className="c-meta">{r.about}</p>
        <p className="c-meta">{problem || loading ? 'Connector and saved-key status is being checked or is unavailable.' : !script ? 'This Tiller build does not include the connector yet. Keys you save now are used once it does.'
          : script.unavailable ? script.unavailable
          : missing.length ? `Save the ${missing.map((k) => k.label === 'API token' ? k.label : k.label.toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1')} to use it.` : 'Details saved. Connection has not been checked.'}</p>
        {compact ? <ReadySetup ready={r} saved={stored} available={!problem && !loading} onSaved={async () => { await read(); onChanged?.(); }} /> : r.keys.map((k) => <KeyField key={k.name} need={k} saved={problem || loading ? null : stored.includes(k.name)} disabled={!!problem || loading} checking={loading} onSaved={() => { void read(); onChanged?.(); }} />)}
      </div>;
    })}
  </section>;
}

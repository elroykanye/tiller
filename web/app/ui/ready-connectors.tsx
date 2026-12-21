'use client';
// Ready connectors (Elroy, 15 Dec: "we are currently using atlassian.py ... it is cheaper and faster than mcp. i want
// this to be implemented in Tiller as a connector"). Each is a script that ships with Tiller (crates/connectors/assets)
// and runs as a script connector: lanes and chats call it as a tool, a run asks you first, and it gets only its own keys.
// Keys go to the system keyring through PUT /api/keys/{name} and are never read back; a key shows only Saved or Not saved.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';
import { Actions, Field, Sub, Text } from './settings-parts';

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

export function KeyField({ need, saved, onSaved }: { need: Need; saved: boolean; onSaved: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setProblem(null);
    try { await storeKey(need.name, value); setValue(''); onSaved(); } catch (err) { setProblem(message(err)); } finally { setBusy(false); }
  };
  return <form onSubmit={(e) => void save(e)}>
    <Field label={need.label} hint={<><span>{saved ? 'Saved' : 'Not saved'}</span>{need.hint ? <> · {need.hint}</> : null}</>}>
      <Text label={need.label} type={need.secret ? 'password' : 'text'} value={value} onChange={setValue} placeholder={saved ? 'Saved; type to replace' : need.placeholder} />
    </Field>
    <Actions><Button variant="default" type="submit" aria-label={`Save ${need.label}`} disabled={busy || !value.trim()}>{saved ? 'Replace' : 'Save'}</Button></Actions>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
  </form>;
}

function ReadySetup({ ready, saved, onSaved }: { ready: Ready; saved: string[]; onSaved: () => Promise<void> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const entered = ready.keys.filter((need) => values[need.name]?.trim());
    if (!entered.length || busy) return;
    setBusy(true); setProblem(null); setStatus(null);
    const savedLabels: string[] = [];
    try {
      for (const need of entered) {
        await storeKey(need.name, values[need.name]);
        savedLabels.push(need.label);
        setValues((current) => ({ ...current, [need.name]: '' }));
      }
      setStatus('Details saved.');
    } catch (error) {
      setProblem(`${savedLabels.length ? `Saved ${savedLabels.join(', ')}. ` : ''}Could not save the remaining details: ${message(error)}`);
    } finally { await onSaved(); setBusy(false); }
  };
  return <form onSubmit={(event) => void save(event)} aria-label={`Set up ${ready.label}`}>
    {ready.keys.map((need) => <Field key={need.name} label={need.label} hint={<>{saved.includes(need.name) ? 'Saved; enter a value only to replace it.' : 'Not saved'}{need.hint ? ` · ${need.hint}` : ''}</>}>
      <Text label={need.label} type={need.secret ? 'password' : 'text'} value={values[need.name] ?? ''} onChange={(value) => setValues((current) => ({ ...current, [need.name]: value }))} placeholder={saved.includes(need.name) ? 'Saved' : need.placeholder} disabled={busy} />
    </Field>)}
    <Actions><Button variant="filled" type="submit" disabled={busy || !ready.keys.some((need) => values[need.name]?.trim())}>{busy ? 'Saving…' : 'Save details'}</Button></Actions>
    {status && <p role="status" className="c-meta">{status}</p>}{problem && <p role="alert" className="c-meta">{problem}</p>}
  </form>;
}

export function ReadyConnectors({ compact = false, onChanged }: { compact?: boolean; onChanged?: () => void } = {}) {
  const [stored, setStored] = useState<string[] | null>(null);
  const [installed, setInstalled] = useState<Installed[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useCallback(async () => {
    try {
      const [k, s] = await Promise.all([request<{ keys: { name: string }[] }>('keys'), request<{ scripts: Installed[] }>('connectors/scripts')]);
      setStored(k.keys.map((x) => x.name)); setInstalled(s.scripts); setProblem(null);
    } catch (e) { setProblem(message(e)); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  return <section aria-labelledby="c-conn-ready-h">
    <Sub id="c-conn-ready-h">Ready connectors</Sub>
    <p className="c-meta">Connectors that come with Tiller. Save their keys once; lanes and chats call them as tools, and each run asks you first.</p>
    {problem && <p className="c-meta" role="alert">{problem}</p>}
    {stored && installed && READY.map((r) => {
      const script = installed.find((x) => x.name === r.script);
      const missing = r.keys.filter((k) => !stored.includes(k.name));
      return <div key={r.script} role="group" aria-label={r.label} className="c-sgroup">
        <b>{r.label}</b>
        <p className="c-meta">{r.about}</p>
        <p className="c-meta">{!script ? 'This Tiller build does not include the connector yet. Keys you save now are used once it does.'
          : script.unavailable ? script.unavailable
          : missing.length ? `Save the ${missing.map((k) => k.label === 'API token' ? k.label : k.label.toLowerCase()).join(', ').replace(/, ([^,]*)$/, ' and $1')} to use it.` : 'Details saved. Connection has not been checked.'}</p>
        {compact ? <ReadySetup ready={r} saved={stored} onSaved={async () => { await read(); onChanged?.(); }} /> : r.keys.map((k) => <KeyField key={k.name} need={k} saved={stored.includes(k.name)} onSaved={() => { void read(); onChanged?.(); }} />)}
      </div>;
    })}
  </section>;
}

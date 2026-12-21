'use client';
// Connectors (TILLER-SPEC-0.1.0 section 6, row 6). Shown in Settings, in place of the old four-account Integrations list.
// - Accounts: every account the engine connects (GET /api/integrations, in the engine's own order), with Connect,
//   Cancel and Disconnect; the engine keeps each token in the system keyring.
// - Your script connectors: GET/POST /api/connectors/scripts {name,command,keys} and DELETE …/{name}
//   (crates/server/src/script_connectors.rs:13-38). Each key is injected only into its script's process.
// - Keys: GET /api/keys lists names and the scripts that use them; PUT /api/keys/{name} {value} stores a value in the
//   system keyring and DELETE removes it (script_connectors.rs:39-81). Write-only: the value field is cleared once the
//   engine has it, and no stored value is ever read back or shown.
// - Ticket board: GET /api/integrations/jira/board?jql=&next= (lib.rs:237-240), grouped by Jira's status category and
//   paged with the engine's next cursor. Without a Jira connection the board is an empty state that says so.
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@mantine/core';
import { Actions, Field, Sub, Text } from './settings-parts';
import { request } from '../../lib/runner';
import { ReadyConnectors } from './ready-connectors';

type Status = { available: boolean; connected: boolean; pending: boolean; restoring?: boolean; url?: string | null; error?: string | null; storage_warning?: string | null };
type Statuses = Record<string, Status>;
/** The engine's Tool::ALL order, with the names a person knows them by. */
const NAMES: [string, string][] = [
  ['github', 'GitHub'], ['slack', 'Slack'], ['jira', 'Jira'], ['gmail', 'Gmail'], ['calendar', 'Google Calendar'],
  ['linear', 'Linear'], ['figma', 'Figma'], ['confluence', 'Confluence'], ['bitbucket', 'Bitbucket'],
];
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Script = { name: string; command: string; keys: string[]; builtin?: boolean };
/** A connector that ships with Tiller has its own card under Ready connectors and cannot be removed. */
const own = (scripts: Script[]) => scripts.filter((x) => !x.builtin);
type StoredKey = { name: string; usedBy: string[] };
type Issue = { key: string; title: string | null; status: string | null; statusCategory: string | null; priority: string | null; assignee: string | null; url: string };
/** A route that is not a plain GET or POST (DELETE, PUT), with the engine's own error on a refusal. */
export async function send<T>(method: 'PUT' | 'DELETE', path: string, body?: object): Promise<T> {
  const response = await fetch('/api/' + path, { method, cache: 'no-store', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Local runner returned HTTP ${response.status}.`);
  return result as T;
}
/** Jira's status categories (statusCategory.key) in board order, with the names Jira shows; any other key keeps its own. */
const CATEGORIES: [string, string][] = [['new', 'To do'], ['indeterminate', 'In progress'], ['done', 'Done']];
const DEFAULT_JQL = 'sprint in openSprints() AND assignee = currentUser()';

function SetupSection({ compact, title, open, children }: { compact: boolean; title: string; open?: boolean; children: ReactNode }) {
  return compact ? <details className="c-tools-section" open={open || undefined}><summary>{title}</summary>{children}</details> : <>{children}</>;
}

export function ConnectorsSection({ compact = false, section = 'services', onChanged }: { compact?: boolean; section?: 'services' | 'ready' | 'scripts'; onChanged?: () => void }) {
  const [status, setStatus] = useState<Statuses | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useCallback(() => request<Statuses>('integrations')
    .then((s) => { setStatus(s); setProblem(null); })
    .catch((e: unknown) => setProblem(message(e))), []);
  useEffect(() => { void read(); }, [read]);
  const waiting = !!status && Object.values(status).some((s) => s.pending || s.restoring);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void read(), 1500);
    return () => clearInterval(timer);
  }, [waiting, read]);
  const act = async (tool: string, action: 'start' | 'disconnect' | 'cancel') => {
    try {
      const { status: next } = await request<{ status: Status }>(`integrations/${tool}`, { action });
      setStatus((s) => ({ ...s, [tool]: next }));
      onChanged?.();
      if (action === 'start' && next.url && window.location.protocol === 'tiller:') {
        await request('desktop/open-sign-in', { url: next.url }, { 'x-tiller-desktop': 'open-sign-in' });
      }
    } catch (e) { setProblem(message(e)); }
  };
  // Known accounts first in the engine's order, then any the engine adds later under its own key.
  const tools = status ? [...NAMES.filter(([t]) => t in status), ...Object.keys(status).filter((t) => !NAMES.some(([k]) => k === t)).map((t) => [t, t] as [string, string])] : [];
  const jira = status?.jira;
  const [scriptsAt, setScriptsAt] = useState(0);
  // Jira and Confluence come as a ready connector further down this page, so they are not missing (walk, 17 Dec).
  const unbuilt = tools.filter(([tool]) => !status![tool].available && tool !== 'jira' && tool !== 'confluence').map(([, name]) => name);

  return (
    <div className="c-connectors">
      <SetupSection compact={compact} title="Service sign-ins" open={section === 'services'}><section aria-labelledby="c-conn-acc-h">
        {/* "Services", not "Accounts": the Accounts section holds the ChatGPT and Claude subscriptions (sweep c5363ff S9). */}
        <Sub id="c-conn-acc-h">Services</Sub>
        <p className="c-meta">Tiller keeps each service&apos;s sign-in in your system keyring. Lanes use them through the engine.</p>
        {!status && !problem && <p className="c-meta">Reading the services…</p>}
        {status && (
          <ul className="c-conn-list" aria-label="Services">
            {tools.filter(([tool]) => status[tool].available).map(([tool, name]) => {
              const s = status[tool];
              return (
                <li key={tool} aria-label={name} className="c-palette-item">
                  <span><b>{name}</b>{s.error && <span className="c-meta"> · {s.error}</span>}{s.storage_warning && <span className="c-meta"> · {s.storage_warning}</span>}</span>
                  {s.restoring ? <span className="c-meta">Restoring the sign-in…</span>
                    : s.connected ? <span className="c-crow">Connected <Button variant="default" type="button" onClick={() => void act(tool, 'disconnect')}>Disconnect {name}</Button></span>
                      : s.pending ? <Button variant="default" type="button" onClick={() => void act(tool, 'cancel')}>Cancel</Button>
                        : <Button variant="default" type="button" onClick={() => void act(tool, 'start')}>Connect {name}</Button>}
                </li>
              );
            })}
          </ul>
        )}
        {/* The services this build cannot connect share one line instead of a row each saying the same thing. */}
        {unbuilt.length > 0 && (
          <p className="c-meta" aria-label="Not available in this build">Not built in yet: {unbuilt.join(', ')}. Use them through MCP servers.</p>
        )}
        {tools.map(([tool, name]) => status?.[tool]?.pending && status[tool].url && (
          <p key={tool} className="c-meta"><a href={status[tool].url!} target="_blank" rel="noreferrer">Continue connecting {name} in your browser</a></p>
        ))}
        {problem && <p className="c-meta" role="alert">{problem}</p>}
      </section></SetupSection>

      <SetupSection compact={compact} title="Jira and Confluence connector" open={section === 'ready'}><ReadyConnectors compact={compact} onChanged={onChanged} /></SetupSection>
      <SetupSection compact={compact} title="Your script connectors" open={section === 'scripts'}><ScriptConnectors onChange={() => { setScriptsAt((n) => n + 1); onChanged?.(); }} /></SetupSection>
      <SetupSection compact={compact} title="Manage keys"><Keys scriptsAt={scriptsAt} onChanged={onChanged} /></SetupSection>
      <SetupSection compact={compact} title="Ticket board"><TicketBoard connected={!!jira?.connected} unbuilt={jira?.available === false} /></SetupSection>
    </div>
  );
}

function ScriptConnectors({ onChange }: { onChange: () => void }) {
  const [scripts, setScripts] = useState<Script[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: '', command: '', keys: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { request<{ scripts: Script[] }>('connectors/scripts').then((r) => setScripts(own(r.scripts)), (e: unknown) => setProblem(message(e))); }, []);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const keys = draft.keys.split(/[\s,]+/).filter(Boolean);
      const r = await request<{ scripts: Script[] }>('connectors/scripts', { name: draft.name.trim(), command: draft.command.trim(), keys });
      setScripts(own(r.scripts)); setDraft({ name: '', command: '', keys: '' }); setProblem(null); onChange();
    } catch (err) { setProblem(message(err)); } finally { setBusy(false); }
  };
  const remove = async (name: string) => {
    try { await send('DELETE', `connectors/scripts/${encodeURIComponent(name)}`); setScripts((l) => (l ?? []).filter((x) => x.name !== name)); setProblem(null); onChange(); }
    catch (err) { setProblem(message(err)); }
  };
  return (
    <section aria-labelledby="c-conn-scripts-h">
      <Sub id="c-conn-scripts-h">Your script connectors</Sub>
      <p className="c-meta">Your own scripts for Jira, Bitbucket, Slack and others, given to lanes as tools. Each gets only the keys it names, and a run asks you first in Needs you. Tiller checks that a script has not changed, but not what it downloads or starts by itself.</p>
      {scripts && scripts.length > 0 && (
        <ul className="c-conn-list" aria-label="Script connectors">
          {scripts.map((x) => (
            <li key={x.name} className="c-palette-item">
              <span className="c-conn-item-text"><b>{x.name}</b><code className="c-meta">{x.command}</code><span className="c-meta">{x.keys.length > 0 ? `Keys: ${x.keys.join(', ')}` : 'No keys'}</span></span>
              <Button variant="default" size="compact-sm" type="button" aria-label={`Remove ${x.name}`} onClick={() => void remove(x.name)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      {scripts && scripts.length === 0 && <p className="c-meta">No script connectors yet.</p>}
      <form onSubmit={(e) => void add(e)}>
        <Field label="Name"><Text label="Name" value={draft.name} onChange={(v) => setDraft({ ...draft, name: v })} placeholder="jira" /></Field>
        <Field label="Command"><Text label="Command" value={draft.command} onChange={(v) => setDraft({ ...draft, command: v })} placeholder="/usr/local/bin/jira-tool" /></Field>
        <Field label="Keys it needs"><Text label="Keys it needs" value={draft.keys} onChange={(v) => setDraft({ ...draft, keys: v })} placeholder="JIRA_TOKEN" /></Field>
        <Actions><Button variant="default" type="submit" disabled={busy || !draft.name.trim() || !draft.command.trim()}>Add connector</Button></Actions>
      </form>
      {problem && <p className="c-meta" role="alert">{problem}</p>}
    </section>
  );
}

/** `scriptsAt` changes when a script is added or removed, so "Used by" is read again (walk, 17 Dec). */
function Keys({ scriptsAt, onChanged }: { scriptsAt: number; onChanged?: () => void }) {
  const [keys, setKeys] = useState<StoredKey[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => request<{ keys: StoredKey[] }>('keys').then((r) => { setKeys(r.keys); }, (e: unknown) => setProblem(message(e))), []);
  useEffect(() => { void read(); }, [read, scriptsAt]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await send('PUT', `keys/${encodeURIComponent(name.trim())}`, { value }); setValue(''); setName(''); setProblem(null); await read(); onChanged?.(); }
    catch (err) { setProblem(message(err)); } finally { setBusy(false); }
  };
  const remove = async (key: string) => {
    try { await send('DELETE', `keys/${encodeURIComponent(key)}`); setProblem(null); await read(); onChanged?.(); }
    catch (err) { setProblem(message(err)); }
  };
  return (
    <section aria-labelledby="c-conn-keys-h">
      <Sub id="c-conn-keys-h">Keys</Sub>
      <p className="c-meta">A key is kept in your system keyring and given only to the script or server that needs it, never to a chat. Tiller never shows a stored value.</p>
      {keys && keys.length > 0 && (
        <ul className="c-conn-list" aria-label="Stored keys">
          {keys.map((k) => (
            <li key={k.name} className="c-palette-item">
              <span className="c-conn-item-text"><b>{k.name}</b><span className="c-meta">{k.usedBy.length ? `Used by ${k.usedBy.join(', ')}` : 'Not used by a script or server'}</span></span>
              <Button variant="default" size="compact-sm" type="button" aria-label={`Remove ${k.name}`} onClick={() => void remove(k.name)}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void save(e)}>
        <Field label="Key name"><Text label="Key name" value={name} onChange={setName} placeholder="JIRA_TOKEN" /></Field>
        <Field label="Key value"><Text label="Key value" type="password" value={value} onChange={setValue} /></Field>
        <Actions><Button variant="default" type="submit" disabled={busy || !name.trim() || !value}>Save key</Button></Actions>
      </form>
      {problem && <p className="c-meta" role="alert">{problem}</p>}
    </section>
  );
}

function TicketBoard({ connected, unbuilt }: { connected: boolean; unbuilt: boolean }) {
  const [jql, setJql] = useState(DEFAULT_JQL);
  const [board, setBoard] = useState<{ query: string; issues: Issue[]; next: string | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (query: string, next: string | null) => {
    setBusy(true);
    try {
      const page = await request<{ issues: Issue[]; next: string | null }>(`integrations/jira/board?jql=${encodeURIComponent(query)}${next ? `&next=${encodeURIComponent(next)}` : ''}`);
      setBoard((b) => ({ query, issues: [...(next && b?.query === query ? b.issues : []), ...page.issues], next: page.next }));
      setProblem(null);
    } catch (err) { setProblem(message(err)); } finally { setBusy(false); }
  };
  if (!connected) return (
    <section aria-labelledby="c-conn-board-h">
      <Sub id="c-conn-board-h">Ticket board</Sub>
      <p className="c-meta">{unbuilt ? 'This build cannot show a Jira board yet. Chats and lanes can still read and change Jira tickets through Jira and Confluence above.' : 'Jira is not connected, so there is no board to show. Connect Jira above to see your sprint or ticket board here.'}</p>
    </section>
  );
  const groups = board ? [...CATEGORIES, ...[...new Set(board.issues.map((i) => i.statusCategory ?? 'none'))].filter((k) => !CATEGORIES.some(([c]) => c === k)).map((k) => [k, k === 'none' ? 'No status category' : k] as [string, string])]
    .map(([key, label]) => ({ label, issues: board.issues.filter((i) => (i.statusCategory ?? 'none') === key) })).filter((g) => g.issues.length > 0) : [];
  return (
    <section aria-labelledby="c-conn-board-h">
      <Sub id="c-conn-board-h">Ticket board</Sub>
      <form onSubmit={(e) => { e.preventDefault(); void load(jql, null); }}>
        <Field label="Board query (JQL)"><Text label="Board query (JQL)" value={jql} onChange={setJql} /></Field>
        <Actions><Button variant="default" type="submit" disabled={busy || !jql.trim()}>Show board</Button></Actions>
      </form>
      {board && board.issues.length === 0 && <p className="c-meta">No tickets match this query.</p>}
      {groups.map((g) => (
        <div key={g.label} className="c-conn-board-col">
          <h4 className="c-home-h">{g.label}</h4>
          <ul className="c-conn-list" aria-label={g.label}>
            {g.issues.map((i) => (
              <li key={i.key} className="c-palette-item">
                <a href={i.url} target="_blank" rel="noreferrer"><b>{i.key}</b> {i.title ?? ''}</a>
                <span className="c-meta">{[i.status, i.priority, i.assignee].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {board?.next && <Button variant="default" type="button" disabled={busy} onClick={() => void load(board.query, board.next)}>More tickets</Button>}
      {problem && <p className="c-meta" role="alert">{problem}</p>}
    </section>
  );
}

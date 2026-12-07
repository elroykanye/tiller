'use client';
// Connectors (TILLER-SPEC-0.1.0 section 6, row 6). Shown in Settings, in place of the old four-account Integrations list.
// - Accounts: every account the engine connects (GET /api/integrations, in the engine's own order), with Connect,
//   Cancel and Disconnect; the engine keeps each token in the system keyring.
// - Your script connectors and Keys: connectors built from your own scripts, each with keys injected only into the
//   script's process. The engine has no connector runner and no keyring write route yet, so both forms are shown disabled
//   with that reason: Tiller never takes a script it cannot run or a key it cannot keep.
// - Ticket board: the sprint or ticket board of a connected Jira. The engine reads Jira only to plan a team so far, so the
//   board's query is shown disabled with that reason until a read route exists.
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';

type Status = { available: boolean; connected: boolean; pending: boolean; restoring?: boolean; url?: string | null; error?: string | null; storage_warning?: string | null };
type Statuses = Record<string, Status>;
/** The engine's Tool::ALL order, with the names a person knows them by. */
const NAMES: [string, string][] = [
  ['github', 'GitHub'], ['slack', 'Slack'], ['jira', 'Jira'], ['gmail', 'Gmail'], ['calendar', 'Google Calendar'],
  ['linear', 'Linear'], ['figma', 'Figma'], ['confluence', 'Confluence'], ['bitbucket', 'Bitbucket'],
];
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ConnectorsSection() {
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
      if (action === 'start' && next.url && window.location.protocol === 'tiller:') {
        await request('desktop/open-sign-in', { url: next.url }, { 'x-tiller-desktop': 'open-sign-in' });
      }
    } catch (e) { setProblem(message(e)); }
  };
  // Known accounts first in the engine's order, then any the engine adds later under its own key.
  const tools = status ? [...NAMES.filter(([t]) => t in status), ...Object.keys(status).filter((t) => !NAMES.some(([k]) => k === t)).map((t) => [t, t] as [string, string])] : [];
  const jira = status?.jira;

  return (
    <div className="c-connectors">
      <section aria-labelledby="c-conn-acc-h">
        <h3 id="c-conn-acc-h" className="c-home-h">Accounts</h3>
        <p className="c-meta">Tiller keeps each account&apos;s sign-in in your system keyring. Lanes use them through the engine.</p>
        {!status && !problem && <p className="c-meta">Reading the accounts…</p>}
        {status && (
          <ul className="c-conn-list" aria-label="Accounts">
            {tools.map(([tool, name]) => {
              const s = status[tool];
              return (
                <li key={tool} aria-label={name} className="c-palette-item">
                  <span><b>{name}</b>{s.error && <span className="c-meta"> · {s.error}</span>}{s.storage_warning && <span className="c-meta"> · {s.storage_warning}</span>}</span>
                  {!s.available ? <span className="c-meta">Not available in this build</span>
                    : s.restoring ? <span className="c-meta">Restoring the sign-in…</span>
                      : s.connected ? <span className="c-crow">Connected <Button variant="default" type="button" onClick={() => void act(tool, 'disconnect')}>Disconnect {name}</Button></span>
                        : s.pending ? <Button variant="default" type="button" onClick={() => void act(tool, 'cancel')}>Cancel</Button>
                          : <Button variant="default" type="button" onClick={() => void act(tool, 'start')}>Connect {name}</Button>}
                </li>
              );
            })}
          </ul>
        )}
        {tools.map(([tool, name]) => status?.[tool]?.pending && status[tool].url && (
          <p key={tool} className="c-meta"><a href={status[tool].url!} target="_blank" rel="noreferrer">Continue connecting {name} in your browser</a></p>
        ))}
        {problem && <p className="c-meta" role="alert">{problem}</p>}
      </section>

      <section aria-labelledby="c-conn-scripts-h">
        <h3 id="c-conn-scripts-h" className="c-home-h">Your script connectors</h3>
        <p id="c-conn-scripts-why" className="c-meta">Your own scripts for Jira, Bitbucket, Slack and others, given to lanes as tools. The engine cannot run your own connector scripts yet, so a connector cannot be added here.</p>
        <div className="c-field-row"><label htmlFor="c-conn-name">Name</label>
          <input id="c-conn-name" className="c-field" type="text" disabled aria-describedby="c-conn-scripts-why" placeholder="jira" /></div>
        <div className="c-field-row"><label htmlFor="c-conn-cmd">Command</label>
          <input id="c-conn-cmd" className="c-field" type="text" disabled aria-describedby="c-conn-scripts-why" placeholder="python3 tools/jira.py" /></div>
        <div className="c-field-row"><label htmlFor="c-conn-keys">Keys it needs</label>
          <input id="c-conn-keys" className="c-field" type="text" disabled aria-describedby="c-conn-scripts-why" placeholder="JIRA_TOKEN" /></div>
        <Button variant="default" type="button" disabled aria-describedby="c-conn-scripts-why">Add connector</Button>
      </section>

      <section aria-labelledby="c-conn-keys-h">
        <h3 id="c-conn-keys-h" className="c-home-h">Keys</h3>
        <p id="c-conn-keys-why" className="c-meta">A key is kept in your system keyring and given only to the script that needs it, never to a chat. The engine cannot store a custom key in the system keyring yet, so nothing typed here could be kept.</p>
        <div className="c-field-row"><label htmlFor="c-key-name">Key name</label>
          <input id="c-key-name" className="c-field" type="text" disabled aria-describedby="c-conn-keys-why" placeholder="JIRA_TOKEN" /></div>
        <div className="c-field-row"><label htmlFor="c-key-value">Key value</label>
          <input id="c-key-value" className="c-field" type="password" autoComplete="off" disabled aria-describedby="c-conn-keys-why" /></div>
        <Button variant="default" type="button" disabled aria-describedby="c-conn-keys-why">Save key</Button>
      </section>

      <section aria-labelledby="c-conn-board-h">
        <h3 id="c-conn-board-h" className="c-home-h">Ticket board</h3>
        {!jira?.connected ? <p className="c-meta">Connect Jira above to see your sprint or ticket board here.</p> : (<>
          <p id="c-conn-board-why" className="c-meta">The engine reads Jira only to plan a team so far, so the board cannot be shown yet.</p>
          <div className="c-field-row"><label htmlFor="c-conn-jql">Board query (JQL)</label>
            <input id="c-conn-jql" className="c-field" type="text" disabled aria-describedby="c-conn-board-why" placeholder="sprint in openSprints() AND assignee = currentUser()" /></div>
        </>)}
      </section>
    </div>
  );
}

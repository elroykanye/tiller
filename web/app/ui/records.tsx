'use client';
// Records (TILLER-SPEC-0.1.0 section 5, row 5). What the engine recorded, shown and never rebuilt here:
// - Activity: the engine's content-free activity ledger for this project (GET /api/activity, newest first, paged back
//   with its `before` cursor), plus the decisions it reports pending;
// - Decisions: the decisions you answered, from each team's own inbox, so nothing is asked twice;
// - Handovers: the notes lanes wrote when a chat ran long or restarted (lane.handover in the team snapshot);
// - Rules: your standing rules, carried into every team. The engine stores no rules file yet, so the editor is shown
//   disabled with that reason rather than taking text it could not keep.
import { useEffect, useState } from 'react';
import { Button } from '@mantine/core';
import { request } from '../../lib/runner';
import type { Team } from '../../lib/teams-api';
import { Segmented } from './frame-parts';
import { letterAuthor } from './team-model';

type LedgerEntry = { at?: number; entity?: string; id?: string | null; action?: string; project?: string | null; chat?: string | null; offset?: number };
type LedgerPage = { entries: LedgerEntry[]; before: number | null; pending?: { chat: string; title: string; at?: number; question?: string | null }[] };
const readEngine = (path: string) => request<unknown>(path);
type Tab = 'activity' | 'decisions' | 'handovers' | 'rules';

const when = (ms: number | string | undefined) => {
  if (ms === undefined) return '';
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export function RecordsPanel({ project, projectName, teams, titles = {}, read = readEngine }: {
  project: string;
  /** The open project's name, for the line that says whose activity is listed. */
  projectName?: string;
  /** Task titles by the engine's chat id, so a ledger line names the task it is about rather than a raw id. */
  titles?: Record<string, string>;
  /** The open project's teams, as the engine's snapshot reports them. */
  teams: Team[];
  /** The engine read (GET /api/<path>); injectable for tests. */
  read?: (path: string) => Promise<unknown>;
}) {
  const [tab, setTab] = useState<Tab>('activity');
  const [ledger, setLedger] = useState<{ entries: LedgerEntry[]; before: number | null; pending: NonNullable<LedgerPage['pending']> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const base = `activity?project=${encodeURIComponent(project)}`;
  useEffect(() => {
    let alive = true;
    setLedger(null); setError(null);
    (read(base) as Promise<LedgerPage>).then(
      (p) => { if (alive) setLedger({ entries: p.entries ?? [], before: p.before ?? null, pending: p.pending ?? [] }); },
      (e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [base, read]);
  const older = async () => {
    if (!ledger?.before) return;
    setLoading(true);
    try {
      const p = await read(`${base}&before=${ledger.before}`) as LedgerPage;
      setLedger((l) => (l ? { ...l, entries: [...l.entries, ...(p.entries ?? [])], before: p.before ?? null } : l));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setLoading(false); }
  };

  // The task a ledger line is about: its chat, or the entry itself when the entry is a chat. Unknown ids are left out,
  // never shown raw.
  const taskOf = (e: LedgerEntry) => (e.chat && titles[e.chat]) || (e.id && titles[String(e.id)]) || null;
  const answered = teams.flatMap((t) => t.inbox.filter((i) => i.status !== 'pending').map((item) => ({ item, team: t })))
    .sort((a, b) => (b.item.at ?? '').localeCompare(a.item.at ?? ''));
  const notes = teams.flatMap((t) => t.lanes.filter((l) => l.handover?.trim()).map((lane) => ({ lane, team: t })));

  return (
    <section className="c-records" aria-label="Records">
      <Segmented label="Records" value={tab} onChange={setTab} options={[
        { value: 'activity', label: 'Activity' }, { value: 'decisions', label: 'Decisions' },
        { value: 'handovers', label: 'Handovers' }, { value: 'rules', label: 'Rules' },
      ]} />
      {tab === 'activity' && (<>
        <p className="c-meta c-records-scope">Activity in {projectName ?? 'this project'}. Chats with no folder are not listed here.</p>
        {error && <p className="c-meta" role="alert">The activity ledger could not be read: {error}</p>}
        {!error && !ledger && <p className="c-meta">Reading the ledger…</p>}
        {ledger && ledger.pending.length > 0 && (
          <ul className="c-records-list" aria-label="Waiting on you">
            {ledger.pending.map((p) => <li key={`${p.chat}:${p.at}`}><b>Waiting on you</b> · {p.title}{p.question ? `: ${p.question}` : ''}</li>)}
          </ul>
        )}
        {ledger && (ledger.entries.length === 0 ? <p className="c-meta">Nothing recorded yet.</p> : (
          <ul className="c-records-list" aria-label="Activity">
            {ledger.entries.map((e, i) => (
              <li key={e.offset ?? i}>
                <span>{[e.entity, e.action].filter(Boolean).join(' ')}</span>
                <span className="c-records-row-meta c-meta"><time>{when(e.at)}</time>{taskOf(e) && <> · {taskOf(e)}</>}</span>
              </li>
            ))}
          </ul>
        ))}
        {ledger?.before != null && <Button variant="default" size="compact-sm" type="button" disabled={loading} onClick={() => void older()}>{loading ? 'Reading…' : 'Older activity'}</Button>}
      </>)}
      {tab === 'decisions' && (answered.length === 0 ? <p className="c-meta">No decisions answered yet.</p> : (
        <ul className="c-records-list" aria-label="Decisions">
          {answered.map(({ item, team }) => (
            <li key={`${team.id}:${item.id}`}>
              <b>{item.title}</b>
              <div className="c-meta">{item.status === 'expired' ? `Expired${item.expiredReason ? `: ${item.expiredReason}` : ''}` : `You answered: ${item.answer ?? 'not recorded'}`} · {team.name}{item.laneId ? ` · ${letterAuthor(team, item.laneId)}` : ''}{item.at ? ` · ${when(item.at)}` : ''}</div>
            </li>
          ))}
        </ul>
      ))}
      {tab === 'handovers' && (notes.length === 0 ? <p className="c-meta">No handover notes yet. A lane writes one when its chat runs long or restarts.</p> : (
        <ul className="c-records-list" aria-label="Handover notes">
          {notes.map(({ lane, team }) => (
            <li key={`${team.id}:${lane.id}`}><b>{lane.name} · {team.name}</b><p className="c-records-note">{lane.handover}</p></li>
          ))}
        </ul>
      ))}
      {tab === 'rules' && (<>
        <textarea className="c-field c-records-rules" aria-label="Your standing rules" rows={6} disabled aria-describedby="c-records-rules-why"
          placeholder="Rules every team follows, such as: never merge on Fridays." />
        <p id="c-records-rules-why" className="c-meta">The engine does not store a rules file yet, so nothing typed here could be kept. Each team&apos;s own rules are in its Team settings.</p>
      </>)}
    </section>
  );
}

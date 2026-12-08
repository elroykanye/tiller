'use client';
// "Manager, plan the sprint" (TILLER-SPEC amendment (b), 8 Dec): the Manager's lane mapping card in the team channel. Lanes
// are rows with what each covers, its repo and model, and its tickets under it; tickets it could not place are a group apart
// with the reason. Nothing is created until you click Create; Change the plan sends your words back to the Manager.
import { useState } from 'react';
import { Button } from '@mantine/core';
import type { Letter, ProposedLane } from '../../lib/teams-api';
import { request } from '../../lib/runner';

type Field = 'name' | 'summary' | 'repo' | 'model';
const FIELDS: { key: Field; label: string }[] = [
  { key: 'name', label: 'Name' }, { key: 'summary', label: 'What it covers' }, { key: 'repo', label: 'Repo' }, { key: 'model', label: 'Model' },
];

export function LaneProposalCard({ teamId, letter }: { teamId: string; letter: Letter }) {
  const [lanes, setLanes] = useState<ProposedLane[]>(() => structuredClone(letter.lanes ?? []));
  const [editing, setEditing] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = (letter.status ?? 'pending') === 'pending';
  // POST /api/teams/{id}/lane-proposals/{pid}: the engine creates the lanes, or hands the text back to the Manager.
  const act = async (body: { action: 'create'; lanes: ProposedLane[] } | { action: 'change'; text: string }) => {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await request(`teams/${encodeURIComponent(teamId)}/lane-proposals/${encodeURIComponent(letter.id)}`, body);
      if (body.action === 'change') { setChanging(false); setText(''); }
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const edit = (key: string, field: Field, value: string) => setLanes((all) => all.map((l) => l.key === key ? { ...l, [field]: value } : l));

  return (
    <article className="c-plan c-lanes" aria-label="Proposed lanes">
      <b>{pending ? 'Create these lanes?' : 'Proposed lanes'}</b>
      {lanes.map((l) => (
        <section key={l.key} className="c-lanes-row" role="group" aria-label={`Lane ${l.name}`}>
          {editing === l.key ? (
            <div className="c-lanes-edit">
              {FIELDS.map((f) => (
                <label key={f.key}><span>{f.label}</span>
                  <input className="c-field" aria-label={f.label} value={l[f.key]} onChange={(e) => edit(l.key, f.key, e.target.value)} /></label>
              ))}
              <Button size="compact-sm" variant="default" type="button" aria-label={`Done editing ${l.name}`} onClick={() => setEditing(null)}>Done</Button>
            </div>
          ) : (
            <div className="c-lanes-head">
              <b>{l.name}</b><span className="c-lanes-sum">{l.summary}</span>
              <code>{l.repo}</code><span className="c-meta">{l.model}</span>
              {pending && <span className="c-lanes-acts">
                <button type="button" className="c-ghl" aria-label={`Edit ${l.name}`} onClick={() => setEditing(l.key)}>Edit</button>
                <button type="button" className="c-ghl" aria-label={`Remove ${l.name}`} onClick={() => { setLanes((all) => all.filter((x) => x.key !== l.key)); if (editing === l.key) setEditing(null); }}>Remove</button>
              </span>}
            </div>
          )}
          <ul className="c-lanes-tickets">{l.tickets.map((t) => <li key={t.key}><code>{t.key}</code>{t.title}</li>)}</ul>
        </section>
      ))}
      {!!letter.unplaced?.length && (
        <section className="c-lanes-row c-lanes-apart" role="group" aria-label="Not placed">
          <div className="c-lanes-head"><b>Not placed</b></div>
          <ul className="c-lanes-tickets">{letter.unplaced.map((t) => <li key={t.key}><code>{t.key}</code>{t.title}<span className="c-meta"> · {t.reason}</span></li>)}</ul>
        </section>
      )}
      {letter.status === 'created' && <p className="c-meta">Lanes created.</p>}
      {letter.status === 'changed' && <p className="c-meta">Sent back to the Manager.</p>}
      {pending && changing && (
        <div className="c-lanes-change">
          <textarea className="c-field" aria-label="What should change?" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
          <Button size="compact-sm" variant="filled" type="button" disabled={!text.trim() || busy} onClick={() => void act({ action: 'change', text: text.trim() })}>Send to the Manager</Button>
          <Button size="compact-sm" variant="default" type="button" onClick={() => { setChanging(false); setText(''); }}>Cancel</Button>
        </div>
      )}
      {pending && !changing && (
        <div className="c-plan-acts">
          <Button variant="filled" type="button" disabled={!lanes.length || busy} onClick={() => void act({ action: 'create', lanes })}>Create these lanes</Button>
          <Button variant="default" type="button" onClick={() => { setChanging(true); setError(null); }}>Change the plan</Button>
        </div>
      )}
      {error && <p className="c-chan-err" role="alert">{error}</p>}
    </article>
  );
}

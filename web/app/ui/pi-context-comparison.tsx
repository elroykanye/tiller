'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { PiContextInspector } from './pi-context-inspector';
import { Button } from '@mantine/core';

type Capture = { requests: { model: string | null; provider: string | null; observations?: { rule_paths: string[]; advertised_skills: string[]; read_skills: string[]; active_tools: string[]; called_tools?: string[] } | null }[] };
type Difference = { label: string; added: string[]; removed: string[] };
const fields = [ ['rule_paths', 'Rules'], ['advertised_skills', 'Advertised skills'], ['read_skills', 'Skills read'], ['active_tools', 'Active tools'], ['called_tools', 'Tools called'] ] as const;
export function PiContextComparison({ first, second, project }: { first: string; second: string; project?: string }) {
  const generation = useRef(0);
  useEffect(() => { generation.current += 1; setBusy(false); setDifferences(null); setModel(null); setError(null); return () => { generation.current += 1; }; }, [first, second]);
  const [differences, setDifferences] = useState<Difference[] | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const compare = async () => {
    const currentGeneration = generation.current;
    setBusy(true); setError(null); setDifferences(null);
    try {
      const [left, right] = await Promise.all([
        request<Capture>(`pi-context/${encodeURIComponent(first)}`, {}),
        request<Capture>(`pi-context/${encodeURIComponent(second)}`, {}),
      ]);
      if (generation.current !== currentGeneration) return;
      const before = left.requests.at(-1);
      const after = right.requests.at(-1);
      if (!before || !after) throw new Error('One capture has no requests to compare.');
      setModel(`${before.provider ?? 'Unknown'} / ${before.model ?? 'Unknown'} → ${after.provider ?? 'Unknown'} / ${after.model ?? 'Unknown'}`);
      setDifferences(fields.flatMap(([key, label]) => {
        const oldValues = before.observations?.[key];
        const newValues = after.observations?.[key];
        if (!oldValues || !newValues) return [{ label, added: [], removed: [] }];
        return [{ label, added: newValues.filter((value) => !oldValues.includes(value)), removed: oldValues.filter((value) => !newValues.includes(value)) }];
      }));
    } catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setBusy(false); }
  };
  return <section aria-label="Compare captured contexts">
    <h2>Compare turns</h2><p className="c-meta">The summary compares the last request in each capture.</p><Button variant="default" type="button" disabled={busy} onClick={() => void compare()}>Compare reported resources</Button>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {differences && <section aria-label="Context changes"><p>{model}</p>{differences.map((item) => <div key={item.label}><b>{item.label}</b>
      {item.added.length > 0 && <p>Added: {item.added.join(', ')}</p>}{item.removed.length > 0 && <p>Removed: {item.removed.join(', ')}</p>}
      {!item.added.length && !item.removed.length && <p className="c-meta">No reported difference or one capture lacks this data.</p>}</div>)}</section>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16, alignItems: 'start' }}>
      <section aria-label="First turn"><h3>First turn</h3><PiContextInspector captureId={first} project={project} /></section>
      <section aria-label="Second turn"><h3>Second turn</h3><PiContextInspector captureId={second} project={project} /></section>
    </div>
  </section>;
}

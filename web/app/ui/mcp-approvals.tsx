'use client';

import { useCallback, useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Approval = { id: string; project: string; owner: string; kind: string; request: { nonce: string; tool: string; input: unknown } };
export function McpApprovals() {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const read = useCallback(async () => { const result = await request<{ approvals: Approval[] }>('connectors/approvals'); setApprovals(result.approvals); }, []);
  useEffect(() => {
    void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem)));
    const timer = setInterval(() => { void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))); }, 5000);
    return () => clearInterval(timer);
  }, [read]);
  const decide = async (approval: Approval, allow: boolean) => {
    setBusy(approval.id); setError(null);
    try { await request(`connectors/approvals/${encodeURIComponent(approval.id)}`, { nonce: approval.request.nonce, allow }); await read(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(null); }
  };
  return <section aria-label="MCP approvals">
    <h3 className="c-group-label">Waiting for approval</h3>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!approvals && !error && <p className="c-meta">Reading requests…</p>}
    {approvals?.length === 0 && <p className="c-meta">No MCP calls are waiting for approval.</p>}
    {approvals?.map((approval) => <section key={approval.id} aria-label={`Request ${approval.request.tool}`}>
      <p><b>{approval.request.tool}</b> · Project {approval.project} · {approval.kind} {approval.owner}</p>
      <pre className="c-diff-text">{JSON.stringify(approval.request.input, null, 2)}</pre>
      <Button variant="default" type="button" disabled={busy !== null} onClick={() => void decide(approval, false)}>Deny</Button>
      <Button variant="default" type="button" disabled={busy !== null} onClick={() => void decide(approval, true)}>Allow once</Button>
    </section>)}
  </section>;
}

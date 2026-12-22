'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { connectorTool } from './steps';
import { useTrackedSettingsSave } from './tracked-settings-save';

type Approval = { id: string; project: string; owner: string; kind: string; request: { nonce: string; tool: string; input: unknown } };
export function McpApprovals({ projects = [], chats = [] }: { projects?: { id: string; name?: string }[]; chats?: { id: string; title?: string }[] } = {}) {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const sequence = useRef(0);
  const read = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const result = await request<{ approvals: Approval[] }>('connectors/approvals');
      if (current === sequence.current) { setApprovals(result.approvals); setError(null); setStale(false); }
    } catch (problem) {
      if (current === sequence.current) { setStale(true); throw problem; }
    }
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  const decision = useTrackedSettingsSave('mcp-approval-decision', () => {
    setRefreshing(true);
    void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))).finally(() => setRefreshing(false));
  });
  const locked = busy !== null || decision.operation.pending || refreshing;
  useEffect(() => {
    void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem)));
    const timer = setInterval(() => { void read().catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))); }, 5000);
    return () => { sequence.current++; clearInterval(timer); };
  }, [read]);
  const decide = async (approval: Approval, allow: boolean) => {
    if (locked || stale) return;
    setBusy(approval.id); setError(null);
    try { await decision.run(async () => { try {
      await request(`connectors/approvals/${encodeURIComponent(approval.id)}`, { nonce: approval.request.nonce, allow });
      window.dispatchEvent(new Event('tiller:connector-approval-changed'));
      try { await read(); }
      catch (problem) { setError(`The decision was accepted, but the request list could not refresh: ${problem instanceof Error ? problem.message : String(problem)}. Refresh before deciding again.`); }
    }
    catch (problem) {
      const reason = problem instanceof Error ? problem.message : String(problem);
      try { await read(); setError(`${reason} — Check the request list before trying again.`); }
      catch { setError(`${reason} — Could not refresh the request list; refresh before deciding again.`); }
      throw new Error(`${reason} — Check the request list before trying again.`);
    }
    }, { subject: approval.request.tool, keys: [allow ? 'allow' : 'deny', approval.id] }); }
    finally { setBusy(null); }
  };
  return <section aria-label="MCP approvals">
    <h3 className="c-group-label">Waiting for approval</h3>
    <p className="c-meta">Each request expires after 10 minutes. If it expires, ask the chat to try again.</p>
    {decision.operation.pending && <p role="status" className="c-meta">Sending decision for {connectorTool(decision.operation.subject ?? '') ?? decision.operation.subject}…</p>}
    {(error || decision.operation.error) && <p role="alert" className="c-meta">{error ?? decision.operation.error}</p>}
    {(error || decision.operation.error) && !stale && !locked && <Button variant="default" type="button" onClick={() => { decision.clear(); setError(null); }}>Dismiss approval error</Button>}
    {stale && <Button variant="default" type="button" disabled={locked} onClick={() => { void read().then(() => decision.clear()).catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))); }}>Refresh approval requests</Button>}
    {!approvals && !error && <p className="c-meta">Reading requests…</p>}
    {approvals?.length === 0 && <p className="c-meta">No MCP calls are waiting for approval.</p>}
    {approvals?.map((approval) => <section key={approval.id} aria-label={`Request ${approval.request.tool}`}>
      <p><b>{connectorTool(approval.request.tool) ?? approval.request.tool}</b> · {projects.find((item) => item.id === approval.project)?.name ?? 'Unknown project'} · {chats.find((item) => item.id === approval.owner)?.title ?? (approval.kind === 'chat' ? 'A chat' : 'A task')}</p>
      <pre className="c-diff-text">{JSON.stringify(approval.request.input, null, 2)}</pre>
      <Button variant="default" type="button" disabled={locked || stale} onClick={() => void decide(approval, false)}>Deny</Button>
      <Button variant="default" type="button" disabled={locked || stale} onClick={() => void decide(approval, true)}>Allow once</Button>
    </section>)}
  </section>;
}
